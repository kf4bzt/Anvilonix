# Host access in the Dashboard

**Host access** in the sidebar connects the Dashboard to
[Anvilonix Hosts](../../anvilonix-hosts/README.md), an optional runner that reaches
Incus hosts over SSH with its own key. It scans hosts for updates and runs rolling
OS updates (see the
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

## Rolling OS updates

**Update OS…** on a connection opens a review. It shows each member's status, pending
packages, whether a reboot is expected and how many running instances move. The review
blocks the start when:
- a member is not set up, not online, not scanned in the last day, or its last scan failed,
- the failure-readiness check finds instances that would not fit on the other members,
- Ceph is in use and not `HEALTH_OK`, or its health cannot be read,
- another host run is in progress.

**Stops while updated** names, per member, the running instances that evacuation cannot
move (for example instances on local storage, or with devices only that host has): they
stop until their member is restored. Check this before starting.

**The member that runs Anvilonix is skipped.** The review finds the instance Anvilonix
Hosts runs in, by `HOSTS_INSTANCE` on Anvilonix Hosts or else by the instance whose
address is `HOSTS_SOURCE_ADDRESS`, and leaves its member out ("Not updated in this
run"). Evacuating it would stop the runner, and usually the Dashboard and Control, partway
through. To update that member, move the instance to an updated member and run the
update again, or update it by hand. If Anvilonix runs on a standalone server, the review
refuses to start. When it cannot tell where Anvilonix runs, the review says so; set
`HOSTS_INSTANCE` to be sure. On a standalone server, the review lists the running
instances that restart if a reboot is needed.

Type the connection name and click **Start update**. The run panel at the top of the
page shows each host (Waiting, Updating, Rebooting, Done, Failed) and the live log,
updated every 3 seconds. You can leave the page; it picks the run up again when you
come back. **Stop after this host** finishes the current host and ends the run.

What each outcome means:
- **Finished:** every host was updated.
- **Stopped:** stopped as requested; hosts it did not reach are unchanged.
- **Failed:** the run stopped at the first failure. A member that failed stays
  evacuated. Check it, then restore it from Infrastructure.

Incus itself is held at its current version during the run, so every member stays on
the same Incus version. Each start is recorded in the Dashboard's operation history.
**Recent runs** lists the last scans and updates; **View** opens an update's log.

## Incus upgrades

**Upgrade Incus…** opens a review of a cluster-wide Incus upgrade: each member's
status, installed version and offered version, and the one target version. It blocks
the start when:
- any member Control lists is not set up or not online (all members must change
  version together),
- the hosts offer different versions, or Incus is already at the offered version,
- a member holds an Incus package (`apt-mark unhold` it first),
- a scan is missing, failed or more than a day old, or another host run is active.

The run checks every member before installing anything, then upgrades all of them at
once. Instances keep running; Control and this Dashboard may show errors for a minute
while Incus restarts. The run panel shows each member and the log. It cannot be stopped
between hosts. If it fails after installing, check `incus cluster list` and finish any
member left behind by hand.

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
