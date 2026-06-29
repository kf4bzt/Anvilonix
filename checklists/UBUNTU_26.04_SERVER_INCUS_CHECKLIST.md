# Ubuntu 26.04 LTS Server + Incus Setup Checklist

This checklist is a complete, step-by-step guide for building a fresh Ubuntu 26.04 LTS
server from installation media through to a working, up-to-date host with a privileged
admin account (`kf4bzt`), a standard tooling baseline, and the **latest** Incus server
release installed from the upstream Zabbly repository.

It is written so that any administrator can follow it start-to-finish with no prior
context. Every action includes a **Verification** step — do not tick a box until the
verification passes.

**Scope (exactly what this checklist delivers):**
1. Ubuntu 26.04 LTS Server installed (interactive ISO installer).
2. System fully updated/patched.
3. Admin user `kf4bzt` present with passwordless-prompt `sudo` (i.e. member of the `sudo` group).
4. Packages installed: `curl`, `wget`, `git`, `net-tools`, `vim`, `nano`, `tmux`.
5. A Layer-2 bridge interface **`br0`** configured via Netplan, with the physical NIC enslaved.
6. Latest Incus release installed from the Zabbly **stable** repo and connected to `br0`.

**Out of scope (see companion docs if you need them):**
- SSH hardening (key-only auth, disabling root) → see `INCUS_SETUP_CHECKLIST.md` Section 3.

**Assumptions & environment-specific values you must supply:**
- `<HOSTNAME>` — the hostname for this server (e.g. `srv-incus-01`).
- `<SERVER_IP>` — the server's IP address, used when testing SSH from another machine.
- `<NIC_NAME>` — the physical network interface to enslave to the bridge (find via `ip link`, e.g. `enp1s0`, `eth0`).
- `<BRIDGE_IP>` — static IP in CIDR notation for `br0` (e.g. `192.168.1.50/24`) **if** using a static address.
- `<GATEWAY_IP>` — default gateway IP (e.g. `192.168.1.1`), static config only.
- `<DNS_IP>` — DNS resolver IP (e.g. `1.1.1.1`, `8.8.8.8`), static config only.
- The admin username is fixed by this request as **`kf4bzt`**.

---

## Phase 1: Initial OS Installation (Interactive ISO)

The goal of this phase is a booting, minimal Ubuntu 26.04 server reachable over SSH.

- [ ] Download the **Ubuntu Server 26.04 LTS** ISO (the *Server* image, not Desktop) from
      <https://ubuntu.com/download/server> and verify its SHA256 checksum against the
      published value:
  ```bash
  # On your workstation, after download:
  sha256sum ubuntu-26.04-live-server-amd64.iso
  # Compare the output to the SHA256SUMS file from the same download page.
  ```
- [ ] Write the ISO to a USB stick (e.g. with `dd`, Rufus, or balenaEtcher) or attach it as
      virtual media (iLO/iDRAC/IPMI/Proxmox/etc.).
- [ ] Boot the target machine from the installation media.
- [ ] Step through the guided installer: select **Language**, **Keyboard layout**, and the
      **"Ubuntu Server"** (not minimized, unless you specifically want minimized) install type.
- [ ] **Networking:** accept **DHCP** for now to complete the install (static/bridge config,
      if needed, is handled later in the companion networking checklist).
- [ ] **Storage:** accept the default guided layout (entire disk). Enable **LVM** only if you
      want host-OS-level snapshot/resize — it is *not* required for Incus, which manages its
      own storage pool.
- [ ] **Profile setup:** create the primary user as **`kf4bzt`**.
      *(Creating `kf4bzt` here means the installer adds it to the `sudo` group automatically —
      Phase 3 then only has to verify it.)*
  - [ ] Set the server name to `<HOSTNAME>`.
  - [ ] Set a strong password for `kf4bzt`.
- [ ] **[CRITICAL]** On the software/features screen, tick **"Install OpenSSH server"** so the
      box is reachable remotely after first boot.
- [ ] Leave optional snaps unselected unless you have a specific need.
- [ ] Let the installation complete, then **remove the installation media** and reboot.
- [ ] Log in at the local console first (before relying on SSH) to confirm the system booted.
- [ ] **Verification:**
  ```bash
  hostname            # should print <HOSTNAME>
  uname -a            # confirms architecture and kernel
  systemctl is-active ssh   # should print: active
  ip -brief a         # note the IP address -> this is <SERVER_IP>
  ```

---

## Phase 2: System Update & Patching

The goal is a fully patched system with no pending security updates.

- [ ] Refresh the package repository metadata:
  ```bash
  sudo apt update
  ```
- [ ] Apply all available upgrades, including those that add/remove dependencies
      (`full-upgrade` handles kernel and base-package transitions that `upgrade` would hold back):
  ```bash
  sudo apt full-upgrade -y
  ```
- [ ] Remove now-unneeded dependency packages and clean the local cache:
  ```bash
  sudo apt autoremove -y
  sudo apt clean
  ```
- [ ] **[CRITICAL]** If a new kernel was installed, reboot so the running kernel matches the
      installed one:
  ```bash
  sudo reboot
  ```
- [ ] **Verification:** after the system comes back up, confirm there are no outstanding
      upgrades and the system is healthy:
  ```bash
  uname -r                       # running kernel
  sudo apt update                # then check the next command's count
  apt list --upgradable 2>/dev/null   # should list nothing but the header line
  systemctl is-system-running    # "running" (or "degraded" -> investigate failed units)
  ```

---

## Phase 3: Admin User `kf4bzt` with sudo

The goal is to guarantee `kf4bzt` exists and has full `sudo` privileges, regardless of
whether it was created during installation.

- [ ] Check whether `kf4bzt` already exists (it will if created in Phase 1):
  ```bash
  id kf4bzt
  ```
  - [ ] **If the user does NOT exist** (e.g. a different primary user was created), create it:
    ```bash
    sudo adduser kf4bzt          # set a strong password when prompted
    ```
- [ ] Ensure `kf4bzt` is a member of the `sudo` group (this is what grants admin rights on
      Ubuntu; harmless to run even if already a member):
  ```bash
  sudo usermod -aG sudo kf4bzt
  ```
- [ ] **[CRITICAL]** If you just added the group membership, `kf4bzt` must log out and back in
      (or start a fresh login shell) before the new group takes effect.
- [ ] **Verification:** confirm group membership and that `sudo` actually works **as `kf4bzt`**:
  ```bash
  groups kf4bzt                  # output must include: sudo
  # While logged in AS kf4bzt (not via another admin):
  sudo whoami                    # expected output: root
  ```
- [ ] **Verification (remote, recommended):** from another machine, confirm you can reach the
      box as `kf4bzt` and escalate:
  ```bash
  ssh kf4bzt@<SERVER_IP>
  sudo whoami                    # expected output: root
  ```

---

## Phase 4: Base Package Installation

The goal is the requested administration/diagnostic toolset installed and on `PATH`.

- [ ] Install the exact requested package set:
  ```bash
  sudo apt install -y curl wget git net-tools vim nano tmux
  ```
- [ ] **Verification:** confirm every package is installed (each line should report `ii`):
  ```bash
  dpkg -l curl wget git net-tools vim nano tmux | grep -E '^ii'
  ```
- [ ] **Verification:** confirm the key binaries resolve on `PATH`:
  ```bash
  for b in curl wget git ifconfig vim nano tmux; do
    command -v "$b" || echo "MISSING: $b"
  done
  # Note: net-tools provides 'ifconfig' (and 'netstat', 'route').
  ```

---

## Phase 5: Bridge Network (`br0`)

The goal is a Linux bridge named `br0` that owns the host's IP, with the physical NIC
enslaved to it and holding no IP of its own. Incus will later attach containers/VMs to
`br0` so they appear directly on your LAN (real DHCP/static addresses, no double-NAT).

> **[CRITICAL] Lockout warning:** If you are connected over SSH through `<NIC_NAME>`,
> applying a bridge config moves the IP from the NIC to `br0` and **can drop your SSH
> session**. Have local console / out-of-band (IPMI/iDRAC/iLO) access available as a
> fallback before applying.

- [ ] Identify the physical interface name:
  ```bash
  ip link
  ```
- [ ] Identify the active Netplan file (usually `00-installer-config.yaml` or `50-cloud-init.yaml`):
  ```bash
  ls -l /etc/netplan/
  ```
- [ ] Back up the existing Netplan file before editing:
  ```bash
  sudo cp /etc/netplan/<file>.yaml /etc/netplan/<file>.yaml.bak
  ```
- [ ] Edit the Netplan file so the physical NIC carries **no** IP and `br0` owns the
      address. Pick **one** of the two templates below (2-space indent, **no tabs**):
  ```bash
  sudo nano /etc/netplan/<file>.yaml
  ```

  **Option A — DHCP (bridge gets its address from your router):**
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

  **Option B — Static IP:**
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
- [ ] Tighten file permissions (Netplan warns on world-readable files containing config):
  ```bash
  sudo chmod 600 /etc/netplan/<file>.yaml
  ```
- [ ] **[CRITICAL]** Test the config with an auto-rollback safety net — if you lose
      connectivity and do not confirm, it reverts after the timeout:
  ```bash
  sudo netplan try --timeout 120
  ```
- [ ] If the test succeeds, apply it permanently:
  ```bash
  sudo netplan apply
  ```
- [ ] **Verification:** confirm `br0` exists with the expected IP, the NIC is enslaved with
      no IP of its own, and routing/DNS work:
  ```bash
  ip -brief a show br0          # br0 should be UP with the host IP
  ip -brief a show <NIC_NAME>   # NIC should be UP with NO IP address
  bridge link                  # <NIC_NAME> should be listed as a member of br0
  ping -c 3 <GATEWAY_IP>       # gateway reachable
  ping -c 3 1.1.1.1            # internet reachable
  ```
- [ ] **Verification (remote):** open a **fresh** SSH session to `<SERVER_IP>` and confirm
      remote access survives the bridge change before continuing.

---

## Phase 6: Install Latest Incus (Zabbly Stable Repo)

The goal is the **latest** Incus release — newer than Ubuntu's own packaged version —
installed from the official upstream Zabbly repository, running, and initialized.

> **Why Zabbly?** The `incus` package in Ubuntu's archive lags behind upstream. The Zabbly
> `stable` repo is maintained by the Incus project and always carries the latest stable
> release. This is the source that satisfies "latest incus server release."

- [ ] Install the prerequisites needed to add and trust a third-party APT repository:
  ```bash
  sudo apt install -y curl gpg apt-transport-https
  ```
- [ ] Create the keyrings directory and import the Zabbly signing key:
  ```bash
  sudo mkdir -p /etc/apt/keyrings
  curl -fsSL https://pkgs.zabbly.com/key.asc | sudo gpg --dearmor -o /etc/apt/keyrings/zabbly.gpg
  ```
- [ ] **Verification:** confirm the keyring file was written and is non-empty:
  ```bash
  ls -l /etc/apt/keyrings/zabbly.gpg
  ```
- [ ] Add the Zabbly Incus **stable** repository. This writes a deb822-format source file and
      auto-detects the correct distro codename and CPU architecture, so it stays correct on
      26.04 without hardcoding:
  ```bash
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
  > **Note:** If Ubuntu 26.04 is brand-new and Zabbly has not yet published a suite for its
  > codename, `sudo apt update` (next step) will 404 on the Incus repo. In that case check
  > <https://github.com/zabbly/incus> for the currently supported suites and pin the closest
  > one in the `Suites:` line manually.
- [ ] Refresh metadata and **confirm the install candidate resolves to the Zabbly repo**, not
      Ubuntu's archive:
  ```bash
  sudo apt update
  apt policy incus
  ```
  - [ ] In the `apt policy incus` output, verify the highest-priority candidate URL is
        `https://pkgs.zabbly.com/incus/stable` — this proves you'll get the upstream latest.
- [ ] Install the Incus server:
  ```bash
  sudo apt install -y incus
  ```
- [ ] Allow `kf4bzt` to administer Incus without `sudo` by adding it to the `incus-admin` group,
      then refresh the session so the group applies:
  ```bash
  sudo usermod -aG incus-admin kf4bzt
  # Log out/in, or for the current shell:  newgrp incus-admin
  ```
- [ ] **Verification:** confirm the installed version and that the daemon is running:
  ```bash
  incus --version                 # prints the installed Incus version
  systemctl status incusd         # should be: active (running)
  systemctl is-enabled incusd     # should be: enabled  (starts on boot)
  ```
- [ ] Initialize Incus and **connect it to the `br0` bridge** built in Phase 5. Run the
      interactive wizard and answer the networking prompts as shown:
  ```bash
  incus admin init
  ```
  - [ ] **Storage pool:** accept the default (`dir`), or choose `zfs`/`btrfs` if you have a
        dedicated pool/disk available and want snapshots.
  - [ ] *"Would you like to create a new local network bridge?"* → answer **no**
        (you do NOT want Incus's NAT'd `incusbr0`; you want your LAN-level `br0`).
  - [ ] *"Would you like to use an existing bridge or host interface?"* → answer **yes**.
  - [ ] *"Name of the existing bridge or host interface:"* → enter **`br0`**.
  - [ ] Accept the remaining defaults unless you have a specific requirement.
- [ ] **Verification:** confirm the default profile's `eth0` NIC is now parented to `br0`:
  ```bash
  incus profile device show default     # eth0 -> nictype: bridged, parent: br0
  ```
- [ ] **(Alternative) Connect to `br0` after a non-interactive init.** If you ran
      `incus admin init --minimal` or otherwise didn't attach the bridge during the wizard,
      wire `br0` into the default profile manually — either override the existing `eth0`
      device, or add one if absent:
  ```bash
  # If an eth0 device already exists in the default profile, point it at br0:
  incus profile device set default eth0 nictype=bridged parent=br0
  # If no NIC device exists yet, add one instead:
  incus profile device add default eth0 nic nictype=bridged parent=br0
  ```
- [ ] **Verification (end-to-end smoke test):** launch a throwaway container, confirm it runs
      and gets networking, then remove it:
  ```bash
  incus launch images:ubuntu/24.04 test-container
  incus list                                  # test-container should be RUNNING
  incus exec test-container -- ip -brief a    # confirm it received an IP
  incus delete test-container --force
  ```
  - [ ] Because the container is bridged onto `br0`, its address should be a **real LAN IP**
        in the same subnet as the host (e.g. `192.168.1.x`), **not** a NAT'd `10.x` address.

---

## Phase 7: Final Verification & Closure

A single pass to confirm everything persists across a reboot.

- [ ] **[CRITICAL]** Reboot to prove all services come up cleanly on their own:
  ```bash
  sudo reboot
  ```
- [ ] **Verification checklist after reboot:**
  - [ ] SSH in as `kf4bzt`: `ssh kf4bzt@<SERVER_IP>`
  - [ ] `sudo whoami` returns `root`.
  - [ ] `apt list --upgradable 2>/dev/null` shows no pending updates.
  - [ ] `for b in curl wget git ifconfig vim nano tmux; do command -v "$b" || echo MISSING:$b; done` reports no MISSING entries.
  - [ ] `ip -brief a show br0` shows `br0` UP with the host IP, and `<NIC_NAME>` has no IP of its own.
  - [ ] `incus --version` prints the latest version and `systemctl is-active incusd` returns `active`.
  - [ ] `incus list` runs without error (empty list is fine).
- [ ] **Closure:** record `<HOSTNAME>`, `<SERVER_IP>`, `<NIC_NAME>`, `<BRIDGE_IP>`, the
      `kf4bzt` credentials, and the installed Incus version in your secure credentials vault /
      documentation.

---

### Quick reference — full command sequence (post-install, run as `kf4bzt`)

```bash
# Phase 2 — update
sudo apt update && sudo apt full-upgrade -y && sudo apt autoremove -y
# (reboot if kernel updated)

# Phase 3 — ensure admin
sudo usermod -aG sudo kf4bzt

# Phase 4 — packages
sudo apt install -y curl wget git net-tools vim nano tmux

# Phase 5 — br0 bridge: edit /etc/netplan/<file>.yaml per the template (NIC enslaved, br0 owns IP)
#   then:  sudo netplan try --timeout 120  &&  sudo netplan apply
#   verify: ip -brief a show br0 ; ip -brief a show <NIC_NAME> ; bridge link

# Phase 6 — latest Incus from Zabbly
sudo apt install -y curl gpg apt-transport-https
sudo mkdir -p /etc/apt/keyrings
curl -fsSL https://pkgs.zabbly.com/key.asc | sudo gpg --dearmor -o /etc/apt/keyrings/zabbly.gpg
sudo sh -c 'cat <<EOF > /etc/apt/sources.list.d/zabbly-incus-stable.sources
Enabled: yes
Types: deb
URIs: https://pkgs.zabbly.com/incus/stable
Suites: $(. /etc/os-release && echo ${VERSION_CODENAME})
Components: main
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/zabbly.gpg
EOF'
sudo apt update
apt policy incus            # confirm candidate is pkgs.zabbly.com
sudo apt install -y incus
sudo usermod -aG incus-admin kf4bzt
newgrp incus-admin
incus admin init     # bridge prompts: new bridge? no -> use existing? yes -> name: br0
# Non-interactive alternative to attach br0 to the default profile:
#   incus profile device set default eth0 nictype=bridged parent=br0
```
