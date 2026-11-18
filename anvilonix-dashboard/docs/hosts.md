# Host access in the Dashboard

**Host access** in the sidebar connects the Dashboard to
[Anvilonix Hosts](../../anvilonix-hosts/README.md), an optional runner that reaches
Incus hosts over SSH with its own key. Today it scans hosts for updates; updating
them from the Dashboard comes next (see the
[design](../../docs/superpowers/specs/2026-11-18-anvilonix-host-updates-design.md)).

## Turning it on

Install Anvilonix Hosts, then set in the Dashboard's `.env` and restart:

```bash
HOSTS_URL=http://anvilonix-hosts:8086
HOSTS_TOKEN=<same value as in anvilonix-hosts/.env>
```

Without these, Host access explains how to install it and the Updates panel shows
"Not set up".

## The page

- **Runner key:** the runner key's fingerprint and a setup script to run once on each
  host. **Copy setup script** copies it.
- **One section per Incus connection**, listing the members Incus Control reports (or
  "This server" for a standalone server):
  - **Fetch host key** asks the runner to scan the address you enter. Compare the
    fingerprint with the host (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`),
    choose it and click **Trust this key**. ed25519 is selected by default.
  - **Scan** and **Scan all** run the read-only scan. **Remove** asks first. It
    does not revoke the key on the host.
  - **Latest scan** shows pending packages (security in orange), reboot required,
    an available Incus version, and a warning when the Zabbly repository is
    missing or the host reports a different server name than the member it is
    mapped to.
  - A failed scan shows a plain reason, for example "The host key changed since it
    was pinned" or "SSH refused the runner key. Run the setup script on this host."
- Typed addresses survive the 30-second background refresh.

## Updates panel

Infrastructure → **Updates** has a **Hosts** column per server: pending packages
(and security updates), hosts needing a reboot, available Incus versions, failed
scans and how many hosts were checked. **Scan hosts** scans every set-up host.
Missing data means "not checked", never "up to date".

## Access and safety

- Administrators only. Viewers and operators see neither the page nor the column.
- The Dashboard only lets you map a member that Incus Control lists for that
  connection. A standalone server takes one entry.
- The runner's private key and the pinned host keys are never sent to the browser.
  Only fingerprints are shown.
- The runner records who pinned each host key and who started each scan.
