# Ubuntu 26.04 Incus Host Build Checklist

**Assumptions/environment-specific values you must supply:**
- `<NIC_NAME>` — physical interface name to bridge (find via `ip link` after install, e.g. `enp1s0`, `eth0`)
- `<HOSTNAME>` — hostname for this box
- `<ADMIN_USER>` — admin username to create
- `<BRIDGE_IP>` — static IP/CIDR for `br0` (or DHCP) and `<GATEWAY_IP>` / `<DNS_IP>` if static

---

## 1. Install Ubuntu 26.04 Server

- [ ] Boot the standard Ubuntu Server 26.04 ISO (not Desktop).
- [ ] Default disk layout (guided, entire disk). **[switch to LVM only if you want host-OS-level snapshot/resize — not needed for Incus, which manages its own storage pool]**
- [ ] Skip any desktop/GUI package group — minimal/server profile.
- [ ] Leave optional snaps unchecked on the software selection screen unless needed.
- [ ] Enable **"Install OpenSSH server"** during install. **[CRITICAL]**
- [ ] Import your SSH key from GitHub/Launchpad, or plan to add it manually post-install (Section 3).
- [ ] Set `<HOSTNAME>` during install.
- [ ] Complete install, remove media, reboot.
- [ ] Confirm local console login before relying on SSH.

## 2. Full System Update

- [ ] ```
  sudo apt update && sudo apt full-upgrade -y
  ```
- [ ] Check for a new kernel: `dpkg -l | grep linux-image` / `uname -r`
- [ ] Reboot if a kernel update applied: `sudo reboot`
- [ ] Re-verify `uname -r` post-reboot.
- [ ] `sudo apt autoremove -y`

## 3. Create Admin User + SSH Hardening

- [ ] `sudo adduser <ADMIN_USER>`
- [ ] `sudo usermod -aG sudo <ADMIN_USER>`
- [ ] ```
  sudo mkdir -p /home/<ADMIN_USER>/.ssh
  sudo nano /home/<ADMIN_USER>/.ssh/authorized_keys   # paste your public key
  sudo chmod 700 /home/<ADMIN_USER>/.ssh
  sudo chmod 600 /home/<ADMIN_USER>/.ssh/authorized_keys
  sudo chown -R <ADMIN_USER>:<ADMIN_USER> /home/<ADMIN_USER>/.ssh
  ```
- [ ] **[CRITICAL]** From a separate session (keep your current one open), open a new SSH connection as `<ADMIN_USER>` and confirm key-based login works without a password.
- [ ] Confirm `sudo` works: `sudo whoami` → `root`.
- [ ] Only once key access is confirmed, edit `/etc/ssh/sshd_config`:
  ```
  PermitRootLogin no
  PasswordAuthentication no
  ```
- [ ] `sudo systemctl restart ssh`
- [ ] **[CRITICAL]** Don't close your fallback session until a brand-new SSH login as `<ADMIN_USER>` post-hardening is confirmed working.

## 4. Bridge Interface for Incus Networking (br0)

- [ ] Identify the NIC: `ip link`
- [ ] Identify the netplan file: `ls /etc/netplan/` (typically `00-installer-config.yaml` or `50-cloud-init.yaml`)
- [ ] Back it up: `sudo cp /etc/netplan/<file>.yaml /etc/netplan/<file>.yaml.bak`
- [ ] Edit netplan — physical NIC gets no IP, `br0` owns the IP. Pick one:

  **DHCP:**
  ```yaml
  network:
    version: 2
    ethernets:
      <NIC_NAME>:
        dhcp4: false
    bridges:
      br0:
        interfaces: [<NIC_NAME>]
        dhcp4: true
        parameters:
          stp: false
          forward-delay: 0
  ```

  **Static:**
  ```yaml
  network:
    version: 2
    ethernets:
      <NIC_NAME>:
        dhcp4: false
    bridges:
      br0:
        interfaces: [<NIC_NAME>]
        dhcp4: false
        addresses: [<BRIDGE_IP>/24]
        routes:
          - to: default
            via: <GATEWAY_IP>
        nameservers:
          addresses: [<DNS_IP>]
        parameters:
          stp: false
          forward-delay: 0
  ```
- [ ] Validate YAML indentation (2-space, no tabs).
- [ ] **[CRITICAL]** If connected via `<NIC_NAME>` over SSH, `netplan apply` can drop the connection — have console access ready as fallback.
- [ ] `sudo netplan apply`
- [ ] Verify: `ip a show br0`
- [ ] Verify NIC is enslaved with no IP of its own: `ip a show <NIC_NAME>`, `bridge link`
- [ ] `ping -c 3 <GATEWAY_IP>` and `ping -c 3 1.1.1.1`
- [ ] Reconnect a fresh SSH session to confirm remote access survives.

## 5. Base Packages

- [ ] `sudo apt install -y curl git wget vim nano net-tools`

## 6. Install Incus (Zabbly Repo) + Bootstrap

- [ ] `sudo apt install -y curl gpg apt-transport-https debian-keyring debian-archive-keyring`
- [ ] ```
  sudo mkdir -p /etc/apt/keyrings
  curl -fsSL https://pkgs.zabbly.com/key.asc | sudo gpg --dearmor -o /etc/apt/keyrings/zabbly.gpg
  ```
- [ ] ```
  sudo sh -c 'cat <<EOF > /etc/apt/sources.list.d/zabbly-incus-stable.sources
  Enabled: yes
  Types: deb
  URIs: https://pkgs.zabbly.com/incus/stable
  Suites: $(. /etc/os-release && echo ${VERSION_CODENAME})
  Components: main
  Architectures: $(dpkg --print-architecture)
  Signed-By: /etc/apt/keyrings/zabbly.gpg
  EOF'
  ```
  **Note:** if Ubuntu 26.04's codename isn't yet recognized by Zabbly at install time (very new release), check https://github.com/zabbly/incus for the current supported suite list and pin manually if needed.
- [ ] ```
  sudo apt update
  apt policy incus
  ```
  (confirm it resolves to the Zabbly repo, not Ubuntu's archive)
- [ ] `sudo apt install -y incus`
- [ ] `sudo usermod -aG incus-admin <ADMIN_USER>`
- [ ] Log out/in (or `newgrp incus-admin`).
- [ ] `systemctl status incusd`
- [ ] `incus admin init` —
  - [ ] Storage pool: configure per what's available (`dir`/`zfs`/`btrfs`).
  - [ ] **[CRITICAL]** Networking: answer **no** to creating a new bridge; point Incus at the existing **`br0`** instead — avoids double-bridging/NAT'd container IPs.
  - [ ] Accept remaining defaults as desired.
- [ ] Test:
  ```
  incus launch images:ubuntu/24.04 test-container
  incus list
  incus exec test-container -- ip a
  ```
  Confirm it gets a real LAN address, not NAT'd 10.x.
- [ ] `incus delete test-container --force`

## Closure

- [ ] Document `<HOSTNAME>`, `<NIC_NAME>`, `<BRIDGE_IP>`, `<ADMIN_USER>` somewhere durable.
- [ ] Confirm SSH: key-only, root login disabled, password auth disabled.
- [ ] Reboot, confirm `br0` and SSH access survive.
- [ ] Confirm Incus starts on boot and `incus list` works post-reboot.
