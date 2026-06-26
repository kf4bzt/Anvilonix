# Fedora Ansible Control Node Installation & Configuration Checklist

This checklist provides a production-grade, step-by-step guide for deploying and configuring Ansible on a Fedora Server to control and orchestrate Incus and Proxmox containers and virtual machines.

**Assumptions & Environment-Specific Variables:**
- `<ADMIN_USER>` — The local admin user on the Fedora control node (e.g., `ansadmin`).
- `<PROXMOX_HOST>` — The IP address or FQDN of the Proxmox VE host.
- `<PROXMOX_USER>` — The API user for Proxmox (e.g., `root@pam` or a dedicated API token user).
- `<PROXMOX_TOKEN_ID>` — Proxmox API Token ID (if using token authentication, e.g., `ansible@pve!ansible_token`).
- `<PROXMOX_TOKEN_SECRET>` — Proxmox API Token Secret.
- `<INCUS_HOST>` — The IP address or FQDN of the Incus host (if remote; not needed if local).

---

## Phase 1: Pre-requisites & System Preparation

- [ ] Log in to the Fedora Server destined to be the Ansible Control Node.
- [ ] Perform a full system update:
  ```bash
  sudo dnf upgrade --refresh -y
  ```
- [ ] Install Python 3, pip, and required system tools if not already present:
  ```bash
  sudo dnf install -y python3 python3-pip python3-cryptography wget curl git tmux
  ```
- [ ] **Verification**: Confirm python3 and pip are installed and verify version numbers:
  ```bash
  python3 --version
  pip3 --version
  ```

---

## Phase 2: Ansible Installation

- [ ] Install Ansible using the official Fedora repositories:
  ```bash
  sudo dnf install -y ansible
  ```
- [ ] **Verification**: Verify the installed Ansible version and configuration pathways:
  ```bash
  ansible --version
  ```

---

## Phase 3: Python Dependency Installation for Proxmox and Incus

Ansible's Proxmox modules require the `proxmoxer` Python library on the control node to talk to the Proxmox API.

- [ ] Install `proxmoxer` and `requests` libraries via DNF (system-wide packages are preferred on Fedora for stability):
  ```bash
  sudo dnf install -y python3-proxmoxer python3-requests
  ```
  *Note: If local pip-based environments are preferred, you can run: `pip3 install --user proxmoxer requests`*
- [ ] **Verification**: Confirm python can import the required modules without error:
  ```bash
  python3 -c "import proxmoxer; import requests; print('Libraries imported successfully!')"
  ```

---

## Phase 4: Ansible Collection Installation

The modules for managing Incus and Proxmox are part of the `community.general` collection.

- [ ] Install the `community.general` collection via Ansible Galaxy:
  ```bash
  ansible-galaxy collection install community.general
  ```
- [ ] **Verification**: Verify that `community.general` is listed in the installed collections:
  ```bash
  ansible-galaxy collection list | grep community.general
  ```

---

## Phase 5: Authentication & Inventory Setup

- [ ] Create the Ansible configuration directory structure in your user's home folder:
  ```bash
  mkdir -p ~/ansible/group_vars ~/ansible/host_vars
  cd ~/ansible
  ```
- [ ] **[CRITICAL]** Configure SSH key-based authentication between the Fedora Control Node and the remote Incus/Proxmox hypervisors and VMs. **Do not use password authentication in production.**
  ```bash
  ssh-keygen -t ed25519 -C "ansible-control"
  # Copy key to target machines/hypervisors
  ssh-copy-id -i ~/.ssh/id_ed25519.pub root@<PROXMOX_HOST>
  ssh-copy-id -i ~/.ssh/id_ed25519.pub root@<INCUS_HOST>
  ```
- [ ] Create a basic `hosts` inventory file (`~/ansible/hosts`):
  ```ini
  [proxmox]
  pve-node-01 ansible_host=<PROXMOX_HOST> ansible_user=root

  [incus_hosts]
  incus-node-01 ansible_host=<INCUS_HOST> ansible_user=root
  ```
- [ ] Create a `group_vars/proxmox.yml` file to store Proxmox API variables securely (use Ansible Vault for secrets in production):
  ```yaml
  ansible_api_host: "<PROXMOX_HOST>"
  ansible_api_user: "<PROXMOX_USER>"
  # Pick one auth method:
  # Method A: API Token
  ansible_api_token_id: "<PROXMOX_TOKEN_ID>"
  ansible_api_token_secret: "<PROXMOX_TOKEN_SECRET>"
  # Method B: Password (Alternative)
  # ansible_api_password: "<PROXMOX_PASSWORD>"
  ```
- [ ] **Verification**: Ping the hypervisors via Ansible ping module to verify SSH connectivity:
  ```bash
  ansible all -i hosts -m ping
  ```

---

## Phase 6: Playbook Verification & Closure

- [ ] Create a test playbook (`~/ansible/test_infrastructure.yml`) to verify Proxmox and Incus integrations.
  ```yaml
  ---
  - name: Test Hypervisor Connectivity
    hosts: localhost
    connection: local
    tasks:
      - name: Gather facts from Proxmox Node
        community.general.proxmox_node_info:
          api_host: "{{ groups['proxmox'][0] }}"
          api_user: "{{ hostvars[groups['proxmox'][0]]['ansible_api_user'] | default('root@pam') }}"
          api_token_id: "{{ hostvars[groups['proxmox'][0]]['ansible_api_token_id'] | default(omit) }}"
          api_token_secret: "{{ hostvars[groups['proxmox'][0]]['ansible_api_token_secret'] | default(omit) }}"
          validate_certs: false
        register: pve_info

      - name: Print Proxmox cluster info
        ansible.builtin.debug:
          var: pve_info
  ```
- [ ] Run the test playbook to confirm integration works end-to-end:
  ```bash
  ansible-playbook -i hosts test_infrastructure.yml
  ```
- [ ] **Verification**: Verify that the playbook executes with `ok=2` and `failed=0`.
- [ ] **[CRITICAL]** Secure your secrets using Ansible Vault:
  ```bash
  ansible-vault encrypt group_vars/proxmox.yml
  ```
- [ ] **Closure**: Document the control node hostname and secure vault credentials in your password manager.
