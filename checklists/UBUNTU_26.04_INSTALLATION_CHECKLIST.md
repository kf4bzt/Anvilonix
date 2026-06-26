# Ubuntu 26.04 LTS Installation & Configuration Checklist

This checklist provides a production-grade, step-by-step guide for deploying and configuring Ubuntu 26.04 LTS. It ensures the host is fully updated, secured with a strong admin account, configured with bridge networking, and equipped with standard system administration tools.

**Assumptions & Environment-Specific Variables:**
- `<NIC_NAME>` — Name of the physical network interface (e.g., `enp1s0`, `eth0`, find via `ip link`).
- `<HOSTNAME>` — Hostname for this system (e.g., `srv-ubuntu-01`).
- `<ADMIN_USER>` — Local admin username to create (e.g., `sysadmin`).
- `<BRIDGE_IP>` — Static IP/CIDR to assign to `br0` (e.g., `192.168.1.50/24`).
- `<GATEWAY_IP>` — Gateway IP address (e.g., `192.168.1.1`).
- `<DNS_IP>` — Primary DNS server address (e.g., `1.1.1.1`, `8.8.8.8`).

---

## Phase 1: Initial OS Installation

- [ ] Boot the Ubuntu Server 26.04 LTS installation media.
- [ ] Follow the guided installation process (Language, Keyboard, etc.).
- [ ] Configure networking: Set to DHCP temporarily to complete installation.
- [ ] Disk Partitioning: Select default disk layout (entire disk). Enable LVM if host-level logical volume snapshotting/resizing is needed.
- [ ] **[CRITICAL]** During installation, ensure **"Install OpenSSH Server"** is selected.
- [ ] Enter the desired `<HOSTNAME>` during the setup wizard.
- [ ] Complete the installation and reboot the system.
- [ ] **Verification**: Log in locally to verify:
  ```bash
  hostname
  uname -a
  ```

---

## Phase 2: System Update & Upgrade

- [ ] Log in to the system.
- [ ] Update local package repository metadata:
  ```bash
  sudo apt update
  ```
- [ ] Perform a full system upgrade to ensure all security patches are applied:
  ```bash
  sudo apt full-upgrade -y
  ```
- [ ] Remove unnecessary dependency packages:
  ```bash
  sudo apt autoremove -y
  ```
- [ ] **[CRITICAL]** If the kernel was updated, reboot the system to apply changes:
  ```bash
  sudo reboot
  ```
- [ ] **Verification**: After reboot, verify system status and kernel version:
  ```bash
  uname -r
  systemctl is-system-running
  ```

---

## Phase 3: Local Admin User & Password Security

- [ ] **[CRITICAL]** Generate a high-entropy, strong password for the new admin user.
  *(Suggestion: Generate a 16+ character password using `openssl rand -base64 16` or a secure password manager)*.
- [ ] Create the new local administrative user:
  ```bash
  sudo adduser <ADMIN_USER>
  ```
- [ ] Grant the user administrative privileges by adding them to the `sudo` group:
  ```bash
  sudo usermod -aG sudo <ADMIN_USER>
  ```
- [ ] **[CRITICAL]** Ensure `<ADMIN_USER>` password is secure, and set up SSH key-based authentication for `<ADMIN_USER>` to minimize password reliance.
- [ ] **Verification**:
  ```bash
  # From a remote machine, test logging in
  ssh <ADMIN_USER>@<host-ip>
  sudo whoami
  # Expected output: root
  ```

---

## Phase 4: Bridge Interface Configuration (`br0`)

- [ ] Identify the physical interface name:
  ```bash
  ip link
  ```
- [ ] Backup the existing Netplan configuration:
  ```bash
  sudo cp /etc/netplan/*.yaml /etc/netplan/backup_config.yaml.bak
  ```
- [ ] Edit the Netplan configuration file (e.g., `/etc/netplan/00-installer-config.yaml`):
  ```bash
  sudo nano /etc/netplan/00-installer-config.yaml
  ```
- [ ] Apply a bridge configuration template. Ensure `<NIC_NAME>` is set to `dhcp4: false`.
  ```yaml
  network:
    version: 2
    ethernets:
      <NIC_NAME>:
        dhcp4: false
    bridges:
      br0:
        interfaces: [<NIC_NAME>]
        addresses: [<BRIDGE_IP>]
        routes:
          - to: default
            via: <GATEWAY_IP>
        nameservers:
          addresses: [<DNS_IP>]
        parameters:
          stp: false
          forward-delay: 0
  ```
- [ ] **[CRITICAL]** Test the configuration before applying to prevent lockout:
  ```bash
  sudo netplan try --timeout 120
  ```
- [ ] If successful, finalize the application:
  ```bash
  sudo netplan apply
  ```
- [ ] **Verification**:
  ```bash
  ip a show br0
  ping -c 3 <GATEWAY_IP>
  ```

---

## Phase 5: Base Package Installation

- [ ] Install the specified set of system administration and diagnostic tools:
  ```bash
  sudo apt install -y wget git curl nano vim tmux btop htop net-tools qemu-guest-agent
  ```
- [ ] **[CRITICAL]** Ensure the `qemu-guest-agent` is enabled and running (essential for VM management):
  ```bash
  sudo systemctl enable --now qemu-guest-agent
  ```
- [ ] **Verification**:
  ```bash
  # Check if all packages are installed
  dpkg -l | grep -E 'wget|git|curl|nano|vim|tmux|btop|htop|net-tools|qemu-guest-agent'
  # Check service status
  systemctl status qemu-guest-agent
  ```

---

## Phase 6: Final System Verification & Closure

- [ ] **[CRITICAL]** Perform a final reboot to ensure the bridge configuration and all services persist:
  ```bash
  sudo reboot
  ```
- [ ] **Verification**:
  - [ ] Can you SSH into the machine using `<ADMIN_USER>`?
  - [ ] Does the `br0` interface have the correct `<BRIDGE_IP>`?
  - [ ] Are all base packages available in the PATH?
  - [ ] Is the `qemu-guest-agent` service running?
- [ ] **Closure**: Document the `<HOSTNAME>`, `<ADMIN_USER>`, and `<BRIDGE_IP>` in your secure credentials vault.
