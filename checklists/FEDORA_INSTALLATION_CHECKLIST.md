# Fedora Server Installation & Configuration Checklist

This checklist provides a production-grade, step-by-step guide for deploying and configuring the latest Fedora Server release. It ensures the host is fully updated, secured with a strong admin account, configured with bridge networking via NetworkManager, and equipped with standard system administration tools.

**Assumptions & Environment-Specific Variables:**
- `<NIC_NAME>` — Name of the physical network interface (e.g., `enp3s0`, `eth0`, find via `ip link`).
- `<HOSTNAME>` — Hostname for this system (e.g., `fedora-srv-01`).
- `<ADMIN_USER>` — Local admin username to create (e.g., `fedoraadmin`).
- `<BRIDGE_IP>` — Static IP/CIDR to assign to `br0` (e.g., `192.168.1.60/24`).
- `<GATEWAY_IP>` — Gateway IP address (e.g., `192.168.1.1`).
- `<DNS_IP>` — Primary DNS server address (e.g., `1.1.1.1`, `8.8.8.8`).

---

## Phase 1: Initial OS Installation

- [ ] Boot the Fedora Server Netinstall or DVD installation media.
- [ ] Follow the Anaconda installer configuration (Language, Timezone, Keyboard).
- [ ] Networking: Ensure temporary DHCP networking is active to download updates/packages.
- [ ] Disk Partitioning: Select default layout (typically LVM or Btrfs depending on preferences). Enable encryption if required.
- [ ] **[CRITICAL]** Under "Software Selection", ensure **"Standard System Utilities"** and **"Headless Management"** (which includes OpenSSH) are selected.
- [ ] Set `<HOSTNAME>` in the Network & Hostname settings.
- [ ] Complete the installation and reboot the system.
- [ ] **Verification**: Log in locally to verify:
  ```bash
  hostname
  uname -a
  ```

---

## Phase 2: System Update & Upgrade

- [ ] Log in to the system.
- [ ] Perform a full system upgrade using DNF to ensure all packages and security patches are up to date:
  ```bash
  sudo dnf upgrade --refresh -y
  ```
- [ ] Remove unused packages and clean cache:
  ```bash
  sudo dnf autoremove -y
  ```
- [ ] **[CRITICAL]** If the kernel or system libraries were updated, reboot the system to apply changes:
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
  sudo useradd -m <ADMIN_USER>
  ```
- [ ] Set the strong password for the user:
  ```bash
  sudo passwd <ADMIN_USER>
  ```
- [ ] Grant the user administrative privileges by adding them to the `wheel` group:
  ```bash
  sudo usermod -aG wheel <ADMIN_USER>
  ```
- [ ] **[CRITICAL]** Ensure `<ADMIN_USER>` password is secure, and set up SSH key-based authentication for `<ADMIN_USER>` to minimize password reliance.
- [ ] **Verification**:
  ```bash
  # From a remote machine, test logging in
  ssh <ADMIN_USER>@<host-ip>
  sudo whoami
  # Expected output: root (via wheel group sudo privilege)
  ```

---

## Phase 4: Bridge Interface Configuration (`br0`)

Fedora manages network interfaces via NetworkManager. We will configure a bridge using `nmcli`.

- [ ] Identify the physical interface name:
  ```bash
  ip link
  ```
- [ ] **[CRITICAL]** Note your active connection name (e.g., `Wired connection 1`). We will modify/deactivate this to prevent conflicts with the bridge interface.
- [ ] Create the bridge interface:
  ```bash
  sudo nmcli connection add type bridge con-name br0 ifname br0
  ```
- [ ] Disable Spanning Tree Protocol (STP) on the bridge if not needed to speed up link initialization:
  ```bash
  sudo nmcli connection modify br0 bridge.stp no
  ```
- [ ] Configure IP parameters on the bridge (Static IP, Gateway, and DNS):
  ```bash
  sudo nmcli connection modify br0 ipv4.addresses <BRIDGE_IP> ipv4.gateway <GATEWAY_IP> ipv4.dns <DNS_IP> ipv4.method manual
  ```
- [ ] Bind the physical network interface to the bridge:
  ```bash
  sudo nmcli connection add type bridge-slave con-name br0-slave ifname <NIC_NAME> master br0
  ```
- [ ] **[CRITICAL]** Applying these changes via `nmcli` over SSH can drop your connection. Ensure you have out-of-band console access (IPMI, Proxmox Console, physical screen) before executing.
- [ ] Bring up the bridge interface and its slave port:
  ```bash
  sudo nmcli connection up br0
  sudo nmcli connection up br0-slave
  ```
- [ ] **Verification**:
  ```bash
  ip a show br0
  nmcli device status
  ping -c 3 <GATEWAY_IP>
  ```

---

## Phase 5: Base Package Installation

- [ ] Install the specified set of system administration and diagnostic tools via DNF:
  ```bash
  sudo dnf install -y wget git curl nano vim tmux btop htop net-tools qemu-guest-agent
  ```
- [ ] **[CRITICAL]** Ensure the `qemu-guest-agent` is enabled and running (essential for VM management):
  ```bash
  sudo systemctl enable --now qemu-guest-agent
  ```
- [ ] **Verification**:
  ```bash
  # Check if all packages are installed
  rpm -q wget git curl nano vim tmux btop htop net-tools qemu-guest-agent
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
