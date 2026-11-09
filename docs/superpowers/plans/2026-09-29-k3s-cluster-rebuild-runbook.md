# K3s Cluster Rebuild

> **Superseded (2026-11-06).** Every app moved to Docker Compose on `docker-host`, and the K3s cluster is retired; see [the migration plan](2026-10-30-docker-and-bare-metal-migration.md). Kept as a record of how the cluster was built. The `k8s/`, `argocd/` and `talos/` paths it mentions were removed from the repo and are in git history.

Standing Kubernetes back up on the 4-node Incus cluster (`incus-lab01`-`04`) after the Talos/Omni cluster was decommissioned -- **K3s + Rancher + Longhorn + Cilium on Rocky Linux 9**, chosen over rebuilding Ceph to avoid its mon/OSD operational overhead on hardware this size.

## Why this exists

The prior Talos + Omni Kubernetes cluster (see the earlier *Incus Cluster Migration* runbook) was decommissioned on 2026-09-21 after an unrecoverable etcd quorum loss. `anvilonix-backups` ran as a plain Docker Compose deployment on a docker-host as a result -- functional, but back to single-host, no orchestration. *(Update 2026-10-07: it has since moved onto this cluster -- see the S5 update.)* This runbook covers standing Kubernetes back up, this time on a lighter-weight, more operationally-familiar stack, still on top of the same 4-node bare-metal Incus cluster.

## Decision log

- **Distro:** Talos + Omni (decommissioned, etcd quorum loss)->K3s on Rocky Linux 9 VMs -- trades Talos's immutability for ordinary Linux node management (SSH, systemd, manual patching), in exchange for far less specialized tooling (no Omni, no siderolink, no custom image factory). Rocky over Ubuntu for RHEL-family familiarity/support lifecycle -- means accounting for SELinux and firewalld being on by default, both off/absent on the Talos and Ubuntu builds this replaces.
- **Storage:** Ceph (considered, rejected)->Longhorn -- Ceph's mon/OSD overhead judged not worth it for this hardware; Longhorn returns, but see the carried-over lessons section -- the exact failure mode that caused data loss last time must be designed around, not repeated
- **CNI:** Cilium -- same choice as before (proven, no new learning curve), but this time its L2 announcement policy must not hardcode a node's current NIC name (root cause of a prior cluster-wide LoadBalancer outage)
- **Management UI:** Rancher -- adds its own resource footprint and upgrade cadence; confirm this is wanted for multi-cluster/UI convenience rather than defaulting to it out of habit
- **GitOps:** ArgoCD (decommissioned with Talos)->ArgoCD again -- same tool, redeployed fresh; the decommissioning was the Talos/etcd cluster underneath it, not ArgoCD itself, so no reason to switch
- **Networking:** Reuse the 10Gig network (`10.10.10.0/24`) for cluster-internal traffic (K3s API, etcd, Cilium) -- same split as before: `br0`/1Gig for LAN-facing service IPs, the 10Gig NIC for node-to-node cluster chatter. See S1 for per-node addresses.
- **Topology:** 6 VMs across the 4 Incus hosts->3 servers, 3 agents -- mirrors the old Talos cluster's shape (3 for HA/quorum on K3s's embedded etcd), and maps cleanly onto Longhorn's 3-replica default. See S0's table for exact node-to-host placement.

## Carried-over lessons from the Talos/Longhorn/Cilium incident

> **WARNING: must design around this time, not rediscover mid-incident**
> **Longhorn data loss:** retiring a node via `kubectl cordon`/`drain` evicts *pods* only -- it does not evacuate Longhorn *replicas* off that node. Wiping/reprovisioning a node before Longhorn has rebuilt its replicas elsewhere destroys data at the physical layer, unrecoverable regardless of Kubernetes-level retries.
> **This time:** before any node is touched, confirm via Longhorn's own UI/CRDs that every replica has a healthy copy elsewhere (or explicitly evict replicas first) -- never rely on `drain` alone as the safety signal.

> **WARNING: Cilium L2 announcement outage**
> The `CiliumL2AnnouncementPolicy` hardcoded `interfaces: [ens18]` -- the old nodes' NIC name. Replacing every node with different hardware/interface naming silently killed ARP announcement for *every* LoadBalancer IP in the pool at once, since Cilium could no longer match the policy to any interface.
> **This time:** either use a regex/wildcard interface selector that matches by pattern rather than one literal name, or confirm the real interface name per node explicitly at setup and keep it documented here for the next node replacement.

> **also worth carrying forward**
> `create-default-disk-labeled-nodes` requires a label on every node before Longhorn will provision a default disk -- easy to forget on a freshly-joined node and silently blocks all volume scheduling on it. Label every new node as part of its join procedure, not as an afterthought once something's already stuck.

### S0: Plan & inventory

*Confirm current state before provisioning anything. No infrastructure changes in this stage.*

- [ ] Disk inventory confirmed on all 4 Incus hosts and recorded in the table below -- don't assume the old Talos migration's disk reservations still hold
- [x] Node topology decided -- 3 servers, 3 agents, see table below
- [x] Networking decided -- reuse the 10Gig network for cluster-internal traffic, see S1 for addresses
- [x] Rancher confirmed wanted -- proceed with S4 as planned
- [x] GitOps decided -- ArgoCD again, redeployed fresh in S5

| Node | Role | Incus host |
| --- | --- | --- |
| k3s-server-1 | server (control-plane, first/init) | incus-lab01 |
| k3s-server-2 | server (control-plane) | incus-lab02 |
| k3s-server-3 | server (control-plane) | incus-lab03 |
| k3s-agent-1 | agent (worker) | incus-lab02 |
| k3s-agent-2 | agent (worker) | incus-lab03 |
| k3s-agent-3 | agent (worker) | incus-lab04 |

`incus-lab01` carries only a server (no agent) since it also hosts the non-Kubernetes production instances (`gitlab`, `omni-server` if it still exists, etc.) -- keeping scheduling weight off it. `incus-lab04` gets an agent but no server, balancing the remaining VM out there.

```bash
# run on each of the 4 Incus hosts -- don't trust the old migration runbook's
# disk reservations, a lot has happened since (Talos came and went entirely)
lsblk
zpool list
incus storage volume list local
```

| Host | Existing pools | Free/spare disks available |
| --- | --- | --- |
| incus-lab01 | -- TBD, confirm on host -- | -- TBD -- |
| incus-lab02 | -- TBD -- | -- TBD -- |
| incus-lab03 | -- TBD -- | -- TBD -- |
| incus-lab04 | -- TBD -- | -- TBD -- |

Each VM in S1 needs enough free pool capacity for its own root disk (40GiB) plus, for the 3 agent hosts specifically, a further 100GiB Longhorn volume -- confirm each host's `local` pool (or wherever S1's `incus storage volume create` targets) actually has that headroom before provisioning, rather than discovering a shortfall mid-S1.

> **WARNING: live-tested: check what actually backs each host's "local" pool, not just its free space**
> This exact gap caused a real production near-miss in S4 (full incident writeup there): `incus-lab04`'s `local` pool turned out to be a fixed 30GiB loopback file (`/var/lib/incus/disks/local.img`), not real disk like the other 3 hosts -- capacity checks alone wouldn't have caught this, since a loopback file reports totally normal `zpool list` output right up until it fills. Run this on every host, not just a free-space check:
>
> ```bash
> zpool status local
> # NAME should show a real block device (e.g. /dev/sda or an ata-... id), never a
> # path ending in .img -- if it does, migrate that host's pool to real disk BEFORE
> # provisioning anything against it (see S4's incident writeup for the full procedure)
> ```

> **GATE:** met on decisions (topology, Rancher, GitOps) -- disk inventory confirmed on-host across all 4 hosts, including the loopback-pool check above

### S1: Provision nodes

*Create the VMs and get K3s itself running, no CNI/storage add-ons yet.*

| Role | CPU | Memory | Root disk | Extra disk |
| --- | --- | --- | --- | --- |
| Server | 4 vCPU | 8GiB | 40GiB | -- |
| Agent | 4 vCPU | 8GiB | 40GiB | 100GiB (Longhorn) |

8GiB rather than the bare K3s minimum gives Rancher's components, Cilium's agent, and Longhorn's manager real headroom -- an under-provisioned container limit caused a real OOM-kill incident earlier in this migration's history, so err generous on VM sizing too.

| Node | Target Incus host | LAN (br0) |
| --- | --- | --- |
| k3s-server-1 | incus-lab01 | DHCP via br0 |
| k3s-server-2 | incus-lab02 | DHCP via br0 |
| k3s-server-3 | incus-lab03 | DHCP via br0 |
| k3s-agent-1 | incus-lab04 | DHCP via br0 |
| k3s-agent-2 | incus-lab01 | DHCP via br0 |
| k3s-agent-3 | incus-lab02 | DHCP via br0 |

`incus-lab01`-`04` form a single Incus cluster (confirmed live: `incus-lab03` is DB leader, the other three are members), so a published image is available cluster-wide and placement is controlled with `--target <host>` rather than building/copying the template per host. All 6 nodes get a single NIC on `br0` (LAN, DHCP) only -- the cluster's 10Gig link (`ens1f0`) is reserved for Incus's own storage replication and cluster-database traffic between hosts, not guest workloads, so K3s control-plane and Cilium pod-to-pod traffic both ride the LAN instead of contending with that.

> **live-tested: 3 real gotchas building this template**
> **1. Wrong image:** the plain `images:rockylinux/9` image's `incus-agent-setup` never brings the agent up -- the guest only probes virtiofs and a fallback CD-ROM, never the 9p share Incus actually provides, so it hangs indefinitely regardless of host config. Use the `images:rockylinux/9/cloud` variant instead.
> **2. Missing device:** even the cloud variant requires an explicit `agent:config` disk device before `incus start`, or the launch fails outright with "requires an agent:config disk be added" -- not automatic on this Incus version (7.4).
> **3. Device name matters:** naming that device `config` or `agent-config` adds successfully but silently never works; it must be named `agent`.

**build a base template once, instead of repeating common config 6 times**

```bash
# 1. launch ONE throwaway VM to become the template -- not one of the real 6 nodes.
# The default profile already provides eth0 (bridged on br0) and a root disk on the
# "local" pool, so only the root size needs overriding, not re-added from scratch.
# Use the /cloud image variant, not the plain rockylinux/9 one -- see the lesson above.
incus launch images:rockylinux/9/cloud rocky9-k3s-template --vm -c limits.cpu=4 -c limits.memory=8GiB
incus config device override rocky9-k3s-template root size=40GiB

# required on every VM launched this way, or `incus start` fails with "requires an
# agent:config disk be added" -- the device MUST be named "agent" specifically,
# not "config"/"agent-config" (those add successfully but never actually work)
incus config device add rocky9-k3s-template agent disk source=agent:config
incus start rocky9-k3s-template

# 2. apply everything that's IDENTICAL across all 6 nodes -- not hostname, not
# the Longhorn disk (agent-only); just the shared baseline:
#   - firewalld disabled/configured (below)
#   - SELinux set permissive (below)
#   - iscsi-initiator-utils + nfs-utils installed, iscsid enabled (S3)
#   - dnf-automatic disabled (patching policy, below)
# run all of those against rocky9-k3s-template, then:
# 3. clean the machine-specific identity bits that must NOT be cloned --
# otherwise every node launched from this image starts with an identical
# machine-id and duplicate D-Bus/systemd registration, a real and often
# confusing source of node-identity bugs down the line
incus exec rocky9-k3s-template -- truncate -s 0 /etc/machine-id
incus exec rocky9-k3s-template -- rm -f /var/lib/dbus/machine-id
incus stop rocky9-k3s-template

# 4. publish it as a reusable image -- available to every cluster member, not just
# the host it was built on
incus publish rocky9-k3s-template --alias rocky9-k3s-base
incus delete rocky9-k3s-template
```

From here, every `incus launch` below uses `rocky9-k3s-base` instead of `images:rockylinux/9/cloud` -- the firewalld/SELinux/iscsi/patching steps then only need running once, on the template, rather than six times with the drift risk that implies. Published images inherit the same "requires an agent:config disk" behavior, so the `agent` device still needs adding per-node below, same as the template build above. Re-publish the template (bump the alias, e.g. `rocky9-k3s-base-v2`) whenever the shared baseline itself changes, rather than hand-patching all 6 live nodes identically.

**server node (e.g. k3s-server-1, target incus-lab01)**

```bash
# from the template built above, not the bare upstream image -- eth0/br0 and the
# root disk come from the default profile already, so only override root's size and
# add the agent disk device, same as the template build above
incus launch rocky9-k3s-base k3s-server-1 --vm -c limits.cpu=4 -c limits.memory=8GiB --target incus-lab01
incus config device override k3s-server-1 root size=40GiB
incus config device add k3s-server-1 agent disk source=agent:config
incus start k3s-server-1
```

**agent node (e.g. k3s-agent-1, target incus-lab04) -- same, plus a dedicated Longhorn disk**

```bash
# create the volume explicitly before attaching it -- a bare `disk ... size=` device
# without a real backing volume fails ("missing source or path property")
incus launch rocky9-k3s-base k3s-agent-1 --vm -c limits.cpu=4 -c limits.memory=8GiB --target incus-lab04
incus config device override k3s-agent-1 root size=40GiB
incus config device add k3s-agent-1 agent disk source=agent:config
incus storage volume create local k3s-agent-1-longhorn size=100GiB --type=block --target incus-lab04
incus config device add k3s-agent-1 longhorn-data disk pool=local source=k3s-agent-1-longhorn
incus start k3s-agent-1

# repeat both patterns for the remaining servers/agents per the S0 topology table and addresses above
```

**hostname & DNS -- on every node, before anything else**

```bash
# set the hostname to match the node name -- K3s uses this for the node's
# identity in `kubectl get nodes`, and Longhorn/Rancher both reference it too
hostnamectl set-hostname k3s-server-1   # adjust per node
# static /etc/hosts entries for all 6 nodes, on all 6 nodes -- cluster-internal
# name resolution should NOT depend on external DNS. That dependency is exactly
# what caused a real outage last time (a Cloudflare-proxied hostname silently
# breaking a connection that should have stayed purely internal)
cat >> /etc/hosts <<'EOF'
10.10.10.11 k3s-server-1
10.10.10.12 k3s-server-2
10.10.10.13 k3s-server-3
10.10.10.14 k3s-agent-1
10.10.10.15 k3s-agent-2
10.10.10.16 k3s-agent-3
EOF
```

Push the same 6-line block to every node identically -- a config-management step worth scripting (even a simple loop over `incus exec`) rather than hand-editing six times and risking drift between them.

**firewalld / SELinux -- run once, against the template above, not per node**

| Port(s) | Protocol | Who needs it | Purpose |
| --- | --- | --- | --- |
| 6443 | TCP | servers, from every node | Kubernetes API |
| 2379-2380 | TCP | servers, between themselves only | Embedded etcd client/peer traffic |
| 10250 | TCP | every node, from every node | Kubelet metrics/exec |
| 4240 | TCP | every node, between themselves | Cilium node-to-node health checks |
| 8472 | UDP | every node, between themselves | Cilium VXLAN overlay (default tunnel mode) |
| 4244 | TCP | from wherever Hubble UI/CLI runs | Hubble relay, only if Hubble's enabled |
| 9500, 9501, 9503 | TCP | every node, between themselves | Longhorn manager/engine/instance-manager traffic |
| 3260 | TCP | every node, between themselves | iSCSI (Longhorn's replica data path) |

K3s's own flannel-specific ports (`8472/udp` flannel VXLAN, `51820`/`51821` flannel Wireguard) don't apply here -- Cilium replaces flannel entirely (`--flannel-backend=none`), so only Cilium's own port needs opening, already listed above.

```bash
# pick ONE of these two approaches, not both
# option A: disable firewalld outright -- simplest, matches a single-purpose
# cluster node with no other services to protect
systemctl disable --now firewalld

# option B: keep firewalld active, open exactly the table above instead
firewall-cmd --permanent --add-port=6443/tcp --add-port=2379-2380/tcp \
  --add-port=10250/tcp --add-port=4240/tcp --add-port=9500/tcp \
  --add-port=9501/tcp --add-port=9503/tcp --add-port=3260/tcp
firewall-cmd --permanent --add-port=8472/udp
firewall-cmd --reload
```

> **WARNING: if you chose option B: verify the iSCSI/Longhorn ports actually reach, don't trust a clean `firewall-cmd` exit code**
> A successful `--reload` only proves the rule was accepted, not that traffic actually gets through -- on Rocky, port `3260` specifically is exactly what Longhorn's replicas need for their iSCSI data path between nodes; a rule that's silently wrong here reproduces the same class of "looks fine, isn't" failure S3's iSCSI checks exist to catch, just at the network layer instead of the package layer.
>
> ```bash
> # 1. confirm the rules actually persisted, not just accepted at the CLI
> firewall-cmd --list-ports
> # expect: 6443/tcp 2379-2380/tcp 10250/tcp 4240/tcp 9500/tcp 9501/tcp 9503/tcp 3260/tcp 8472/udp
> # 2. the real test -- actual reachability between two nodes, not just a local
> # rule listing. Run FROM one agent TO another agent's 10Gig address
> nc -zv k3s-agent-2 3260
> nc -zv k3s-agent-2 9500
> 
> # 3. repeat from every node to every other node, or at minimum agent-to-agent
> # and agent-to-server -- a single working pair doesn't prove the rest
> ```
> If `nc` fails while `--list-ports` shows the port present, suspect a zone mismatch -- `firewall-cmd --get-active-zones` to confirm the ports were added to the zone the 10Gig interface is actually in, not just the default zone if that interface was assigned elsewhere.

> **WARNING: live-tested: the `/cloud` image variant doesn't ship SELinux at all**
> Confirmed live on the actual nodes: `/etc/selinux/config` doesn't exist on this image, so `setenforce 0` and the `sed` below both silently no-op (no error on a missing file) and `getenforce` reports `Disabled`, not `Permissive`. This is fine for this cluster's purposes -- disabled and permissive both mean nothing gets blocked, which was the actual goal -- but check for the file's existence first rather than trusting a clean exit code, since a genuinely SELinux-enabled image (a future non-cloud variant, a different distro) would need this to actually work.

**SELinux & K3s bootstrap**

```bash
# SELinux set to permissive rather than fighting container policy denials node-by-node.
# Skip this entirely if /etc/selinux/config doesn't exist (see callout above) --
# SELinux is simply absent on this image, not something to configure around
test -f /etc/selinux/config && setenforce 0
test -f /etc/selinux/config && sed -i 's/^SELINUX=enforcing/SELINUX=permissive/' /etc/selinux/config
```

**verify -- the two commands above touch different things and can silently disagree**

```bash
# confirms the LIVE, in-memory state -- what setenforce just changed
getenforce
# expect: Permissive on an SELinux-enabled image, or Disabled on the /cloud variant
# (both are fine here -- see callout above); either means nothing is enforced
# confirms the ON-DISK config, IF the file exists -- what actually applies after
# a reboot. the sed above can silently no-op if the file's line didn't match exactly
# (e.g. already had a trailing comment, different casing), leaving the node
# enforcing again the moment it's rebooted -- exactly when you'd least expect it
test -f /etc/selinux/config && grep ^SELINUX= /etc/selinux/config
# expect: SELINUX=permissive, if the file exists at all
```

On an SELinux-enabled image, both must show `permissive`, not just one -- `getenforce` alone only proves the current boot is fine, and the config file alone doesn't prove `setenforce` actually took effect this session. On the `/cloud` variant actually used here, both checks simply confirm SELinux is absent.

```bash
# first server node -- bootstraps the cluster
curl -sfL https://get.k3s.io | INSTALL_K3S_EXEC="--cluster-init --flannel-backend=none --disable-network-policy" sh -
```

> **retrieve & store the join token before touching another node**
> K3s generates this token itself on first bootstrap -- it isn't something you invent. Every other server and every agent needs it to join, so get it once and store it somewhere durable, not just in a terminal scrollback you'll lose.
>
> ```bash
> # on k3s-server-1, once it's up
> cat /var/lib/rancher/k3s/server/node-token
> ```
> Treat this exactly like a credential -- it grants any node full join rights to the cluster. **Never commit it to the homelab git repo** (same rule this repo already follows for Forgejo tokens and inventories, per its own contribution guidelines). Store it in whatever secret-management the rest of this homelab already uses, or at minimum a local, non-committed file readable only by root, referenced by path rather than pasted inline in scripts.

> **WARNING: live-tested: `K3S_URL` forces agent role, no matter what `INSTALL_K3S_EXEC` says**
> Tried the obvious form first -- `K3S_URL=... K3S_TOKEN=... INSTALL_K3S_EXEC="--server ..."` -- for the 2nd/3rd server nodes. It silently installs `k3s-agent.service` every time, regardless of what's in `INSTALL_K3S_EXEC` or whether `server` is also passed as a positional arg to `sh -s -`. `K3S_URL`/`K3S_TOKEN` are agent-only convenience variables in the install script's own logic; their mere presence decides the role before `INSTALL_K3S_EXEC` is even consulted. For additional servers, skip both env vars entirely and put `server --server <url> --token <token>` directly inside `INSTALL_K3S_EXEC` instead, as below.

```bash
# additional server nodes -- do NOT set K3S_URL/K3S_TOKEN here (see callout above);
# --server and --token go inside INSTALL_K3S_EXEC as flags to the k3s binary itself
curl -sfL https://get.k3s.io | INSTALL_K3S_EXEC="server --server https://<first-server-ip>:6443 --token <token> --flannel-backend=none --disable-network-policy" sh -

# agent (worker) nodes -- the ONE place K3S_URL/K3S_TOKEN are actually correct
curl -sfL https://get.k3s.io | K3S_URL=https://<first-server-ip>:6443 K3S_TOKEN=<token> sh -
```

`--flannel-backend=none --disable-network-policy` is required -- Cilium replaces K3s's default CNI entirely rather than running alongside it. SELinux is permissive rather than enforcing here -- simpler to operate, at the cost of SELinux no longer actually blocking anything, just logging what it would have.

> **WARNING: live-tested: DHCP reservations can scramble a guest's hostname after the fact**
> After nodes were already up with hostnames matching their Incus instance names, adding UniFi DHCP reservations for their MACs caused at least one node's in-guest hostname to change on lease renewal (likely UniFi pushing its own hostname back via a DHCP option), desyncing it from both the Incus instance name and what K3s had already registered it as in etcd. Re-verify `hostname` matches the intended node name on every node **after** adding DHCP reservations, before bootstrapping K3s -- not just once right after launch.

- [x] Base template built once (firewalld/SELinux/iscsi/dnf-automatic baked in, machine-id cleared), published as `rocky9-k3s-base`, all 6 nodes launched from it rather than the bare upstream image
- [x] All 6 nodes launched via `--target` per the topology table, UniFi DHCP reservations added for each MAC, hostnames re-verified **after** adding reservations (see callout above)
- [x] Identical `/etc/hosts` block pushed to all 6 nodes -- cluster-internal name resolution doesn't depend on external DNS
- [x] firewalld disabled (option A) per node, before installing K3s
- [x] SELinux permissive confirmed both ways -- `getenforce` AND the on-disk config file, not just one
- [x] Join token retrieved from `k3s-server-1` and stored securely -- never committed to the git repo
- [x] Server node(s) created and K3s bootstrapped -- watch for the `K3S_URL` agent-role trap on 2nd/3rd servers (see callout above)
- [x] Agent node(s) joined
- [x] `kubectl get nodes` shows all 6 nodes (expected `NotReady` until Cilium is installed -- no CNI yet)

> **GATE:** all nodes joined and visible via kubectl, even if NotReady pending CNI

### Ongoing OS patching policy

*Set once, during initial provisioning, so patching has a defined discipline from day one rather than becoming ad hoc the first time a CVE shows up.*

```bash
# disable automatic/unattended updates on every node -- a surprise reboot on
# its own schedule is exactly the kind of uncontrolled node event S6's drills
# exist to rehearse for; patching should always be a deliberate, one-node-at-a-
# time action, never something that happens silently at 3am
dnf install -y dnf-automatic
systemctl disable --now dnf-automatic.timer
# confirm it's actually off, not just that the command exited clean
systemctl is-enabled dnf-automatic.timer   # expect: disabled
```

> **the actual patch procedure -- reuses S6's own eviction discipline, doesn't invent a new one**
> Patch one node at a time, never more than one down. Servers additionally need etcd quorum respected -- never patch a second server until the first has fully rejoined healthy.
>
> ```bash
> # 1. agents: evict Longhorn replicas first, same discipline as S6 drill 1 --
> # NOT a bare cordon/drain, that's the exact gap that caused real data loss
> kubectl -n longhorn-system patch nodes.longhorn.io <node> --type=merge -p '{"spec":{"evictionRequested":true}}'
> # wait until every replica shows healthy on a different node, THEN:
> kubectl cordon <node>
> kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
> 
> # 2. patch and reboot if needed
> dnf update -y
> # kernel/glibc/etc. updated? reboot; otherwise this step can be skipped
> needs-restarting -r || reboot
> 
> # 3. bring it back and confirm healthy BEFORE touching the next node
> kubectl uncordon <node>
> kubectl get nodes
> kubectl -n longhorn-system get nodes.longhorn.io <node>   # disks/scheduling healthy again
> # servers additionally: confirm etcd back to full quorum before moving to the next server
> ```

- [ ] Automatic updates disabled on every node, confirmed via `systemctl is-enabled`
- [ ] Patch procedure documented and understood before it's needed -- one node at a time, Longhorn eviction before drain, verified healthy before the next

> **GATE:** patching is a deliberate, one-node-at-a-time action by policy, not something that can happen silently or to more than one node at once

### S2: Install Cilium

*CNI + LoadBalancer IP announcement. This is where the prior outage's root cause needs a real fix, not a repeat.*

```bash
# confirm the real interface name on every node FIRST -- don't assume
ip -br link
```

| Node | LAN interface |
| --- | --- |
| k3s-server-1 | enp5s0 |
| k3s-server-2 | enp5s0 |
| k3s-server-3 | enp5s0 |
| k3s-agent-1 | enp5s0 |
| k3s-agent-2 | enp5s0 |
| k3s-agent-3 | enp5s0 |

Confirmed live via `ip -br link` on all 6 nodes -- uniformly `enp5s0` (virtio NIC naming, consistent since all 6 launched from the same `rocky9-k3s-base` image). No separate 10Gig interface on these nodes -- that link is reserved for Incus's own storage/cluster traffic, not exposed to guests (see S1). This is what the L2 policy's interface selector below actually needs to match against.

Requires `tar` (Helm's installer needs it to unpack the release archive) on whichever node runs this -- not present on the base template by default; `dnf install -y tar git` first if missing.

```bash
helm repo add cilium https://helm.cilium.io/
helm install cilium cilium/cilium --namespace kube-system \
  --set kubeProxyReplacement=true \
  --set l2announcements.enabled=true \
  --set ipam.mode=kubernetes \
  --set cgroup.autoMount.enabled=false \
  --set cgroup.hostRoot=/sys/fs/cgroup \
  --set k8sServiceHost=<first-server-ip> --set k8sServicePort=6443
```

The `cgroup.*` flags are baked in here from the start (not present during the live run that first built this cluster) -- without them, K3s's own apiserver can't reach ClusterIPs through Cilium's socket-level load balancer, which surfaced later in S3 as Longhorn's admission webhook timing out on every `kubectl` write against its CRDs. See S3's callout for the full explanation; baking it in here avoids hitting it at all.

> **WARNING: live-tested: `ipam.mode=kubernetes` is required, or pod networking breaks cluster-wide**
> Without it, Cilium defaults to its own IPAM pool (`10.0.0.0/8`, carved into per-node `/24`s) instead of the pod CIDR K3s's own node objects already carry (`10.42.0.0/16` by default). Two separate, conflicting pod-IP address spaces broke routing silently -- CoreDNS came up with an IP from the wrong pool (`10.0.2.x`), its own readiness/liveness probes timed out against itself, and `cilium connectivity test` hung waiting for basic service reachability. Symptoms looked like a DNS or firewall problem; the actual cause was IPAM. If this is hit after the fact rather than caught up front: `helm upgrade` with the flag added, `kubectl -n kube-system rollout restart ds/cilium`, then delete the CoreDNS pod(s) to force a re-IP from the correct pool.

**verify before moving on to the L2 policy -- don't assume a clean helm install means a healthy CNI**

```bash
# 1. Cilium's own health view -- every pod/probe should read OK, not just "Running"
cilium status --wait
# (install the CLI first if it isn't already: https://github.com/cilium/cilium-cli/releases)
# 2. every node should now flip Ready, now that a CNI actually exists
kubectl get nodes
# still NotReady after a few minutes? check the agent pod on that specific node:
kubectl -n kube-system get pods -o wide | grep cilium
kubectl -n kube-system logs -l k8s-app=cilium --tail=50

# 3. real pod-to-pod connectivity across nodes, not just node status -- Cilium's
# own official test suite, more thorough than eyeballing `kubectl get pods`
cilium connectivity test

# 4. DNS resolution inside the cluster actually works (CoreDNS depends on the
# CNI being genuinely functional, not just reporting healthy)
kubectl run dns-test --rm -it --image=busybox:1.36 --restart=Never -- nslookup kubernetes.default
```

All four should pass cleanly before touching the L2 policy below -- debugging L2 announcement problems on top of an already-shaky CNI just muddies which layer actually broke.

**CiliumLoadBalancerIPPool -- a fresh range, not a reuse of the decommissioned cluster's**

```bash
apiVersion: cilium.io/v2alpha1
kind: CiliumLoadBalancerIPPool
metadata:
  name: default-pool
spec:
  blocks:
    - start: 192.168.1.170
      stop: 192.168.1.185
```

16 addresses -- covers the 6 known services so far (`argocd-server`, `rancher`, `ingress-nginx`, `registry`, plus `homepage-bookmarks`/`incus-control`/`ansible-incus`/`anvilonix-backups` if any move to their own dedicated IP rather than routing through `ingress-nginx`) with real headroom left over. Deliberately a new range, `.170`-`.185`, not the old cluster's `.150`-`.160` -- avoids any ambiguity with stale ARP caches, bookmarks, or firewall rules still referencing the decommissioned cluster's addresses.

```bash
kubectl apply -f cilium-lb-pool.yaml
# confirm it's actually usable before creating anything against it
kubectl get ciliumloadbalancerippool
# IPS AVAILABLE should show the full range (16), not 0 -- a pool that's already
# fully allocated or disabled would silently block every future LoadBalancer
# Service from ever getting an address
```

> **WARNING: do not hardcode one interface name in the L2 policy -- and don't assume the guest sees the host's bridge**
> Use a pattern that survives a future node replacement, rather than copy-pasting one node's current NIC name into `spec.interfaces`. This is the exact mistake that caused a cluster-wide LoadBalancer outage last time (`interfaces: [ens18]`, valid only for the old Proxmox VMs' NIC naming) -- every node's own interface changed identity across that migration and the policy silently stopped matching anything.
> An earlier draft of this policy matched on `br0`, reasoning that the bridge name has stayed constant across every past migration. That's true on the *Incus host* side, but Cilium's L2 announcement runs inside the **guest**, which only ever sees its own NIC (confirmed live: `enp5s0`, uniformly, on all 6 nodes -- see the interface table above), never the host's bridge. `br0` would have matched nothing here, same silent-failure shape as the original incident, just one layer removed. Match on the guest NIC naming convention instead.
>
> ```bash
> apiVersion: cilium.io/v2alpha1
> kind: CiliumL2AnnouncementPolicy
> metadata:
>   name: default-l2
> spec:
>   interfaces:
>     - ^enp[0-9]+s0$
>   nodeSelector:
>     matchLabels: {}
>   loadBalancerIPs: true
> ```
> A regex (`^enp[0-9]+s0$`) rather than the literal `^enp5s0$` -- virtio NIC enumeration can shift the trailing bus number if a node's device order ever changes (extra disk/NIC added before this one, different `--target` host's PCI layout, etc.), while the `enp<N>s0` shape itself has been consistent across all 6 nodes built from the same template. If a future node genuinely uses different NIC naming (a different image family, bare metal instead of a VM), this is the one line to update -- confirm via `ip -br link` on that node first, same as this table did.
>
> ```bash
> kubectl apply -f cilium-l2-policy.yaml
> # confirm the policy actually matches on every node before relying on it --
> # an applied policy that matches nothing fails exactly as silently as the
> # original outage did
> kubectl get ciliuml2announcementpolicy -o yaml
> # then, after any future node replacement, re-verify before assuming it still applies
> ```

- [x] Interface names confirmed and recorded per node in the table above
- [x] Cilium installed with `ipam.mode=kubernetes` -- `cilium status` clean, all nodes `Ready`, in-cluster DNS resolution passes (via FQDN; short-name lookups can NXDOMAIN in busybox's `nslookup` harmlessly)
- [x] `CiliumLoadBalancerIPPool` applied (`cilium.io/v2`, not the deprecated `v2alpha1`), `IPS AVAILABLE` shows 15/16
- [x] `CiliumL2AnnouncementPolicy` created matching `^enp[0-9]+s0$`, tested live with a throwaway LoadBalancer service -- HTTP 200 and clean `arping` replies from a different host on the LAN

> **GATE:** all nodes Ready; a test LoadBalancer IP answers ARP from another host on the LAN

### S3: Install Longhorn

*Replicated block storage. Every step here exists because of the prior incident -- treat the checklist as load-bearing, not optional.*

| Node | Default-disk label | Backing disk / path |
| --- | --- | --- |
| k3s-server-1 | not labeled | -- servers carry no dedicated Longhorn disk -- |
| k3s-server-2 | not labeled | -- |
| k3s-server-3 | not labeled | -- |
| k3s-agent-1 | `create-default-disk=true` | `k3s-agent-1-longhorn` (100GiB) -> `/var/lib/longhorn` |
| k3s-agent-2 | `create-default-disk=true` | `k3s-agent-2-longhorn` (100GiB) -> `/var/lib/longhorn` |
| k3s-agent-3 | `create-default-disk=true` | `k3s-agent-3-longhorn` (100GiB) -> `/var/lib/longhorn` |

Only the 3 agents carry the dedicated 100GiB volume from S1, so only they get labeled -- servers are left unlabeled on purpose rather than let Longhorn default-provision onto their root disk. Before mounting, format and mount each agent's `longhorn-data` block device at `/var/lib/longhorn` (e.g. `mkfs.ext4 /dev/sdb && mount /dev/sdb /var/lib/longhorn`, plus an `/etc/fstab` entry) -- the label alone doesn't create the filesystem, it only tells Longhorn to look there.

> **WARNING: live-tested: the label alone does NOT stop Longhorn from provisioning onto servers**
> Labeling only the 3 agents looks like it should be sufficient, but Longhorn's global setting `create-default-disk-labeled-nodes` defaults to `false` -- meaning it auto-creates a default disk on **every** node regardless of labels, using `/var/lib/longhorn/` on whatever filesystem is already there. For the 3 servers, that's their 40GiB root disk. Confirmed live: a replica landed on `k3s-server-2`'s root filesystem during the S3 gate test below, exactly the outcome the disk table above says to avoid. Set the global setting explicitly, and if Longhorn's already installed by the time this is caught, remove the disk it auto-created from every server (evicting any replica already on it first):
>
> ```bash
> # set BEFORE installing Longhorn (or immediately after, before anything schedules)
> kubectl -n longhorn-system patch settings.longhorn.io create-default-disk-labeled-nodes --type=merge -p '{"value":"true"}'
> 
> # if a server already has a replica on its auto-created disk: disable scheduling on
> # the disk, request eviction, wait for it to rebuild elsewhere, THEN remove the disk.
> # Doing this out of order (disabling scheduling on too many nodes/disks at once,
> # e.g. during an unrelated eviction test on an agent) can leave nowhere left for the
> # replica to rebuild to -- re-enable scheduling elsewhere first if that happens.
> kubectl -n longhorn-system patch nodes.longhorn.io <server> --type=json \
>   -p '[{"op":"replace","path":"/spec/disks/<disk-name>/allowScheduling","value":false}]'
> kubectl -n longhorn-system patch nodes.longhorn.io <server> --type=json \
>   -p '[{"op":"replace","path":"/spec/disks/<disk-name>/evictionRequested","value":true}]'
> # poll until the replica for that disk is gone, then:
> kubectl -n longhorn-system patch nodes.longhorn.io <server> --type=json \
>   -p '[{"op":"remove","path":"/spec/disks/<disk-name>"}]'
> ```

```bash
# label only the 3 agents, BEFORE installing Longhorn, not after something's stuck
kubectl label node k3s-agent-1 node.longhorn.io/create-default-disk=true
kubectl label node k3s-agent-2 node.longhorn.io/create-default-disk=true
kubectl label node k3s-agent-3 node.longhorn.io/create-default-disk=true

# iscsi-tools equivalent on Rocky -- Talos needed the extension, Ubuntu needs open-iscsi,
# Rocky's package is named differently again: iscsi-initiator-utils + nfs-utils
dnf install -y iscsi-initiator-utils nfs-utils
systemctl enable --now iscsid
```

**verify on every node, before installing Longhorn -- this exact gap crash-looped longhorn-manager last time**

```bash
# 1. the literal command Longhorn's manager runs at startup -- this is the exact
# check that failed with "no such file or directory" on the old cluster
which iscsiadm
iscsiadm --version

# 2. iscsid actually running, not just installed
systemctl is-active iscsid

# 3. the kernel module iscsid depends on is actually loaded
lsmod | grep iscsi_tcp || modprobe iscsi_tcp

# 4. nfs-utils' equivalent check, since Longhorn's manager also expects it present
which mount.nfs4
```

All four should succeed on every one of the 6 nodes, not just the 3 agents -- `longhorn-manager` runs as a DaemonSet across every schedulable node by default, so a server missing this is just as capable of crash-looping as an agent was before.

```bash
helm repo add longhorn https://charts.longhorn.io
helm install longhorn longhorn/longhorn --namespace longhorn-system --create-namespace
```

> **WARNING: live-tested: two `longhorn-manager` pods can get stuck in `CrashLoopBackOff` on first install -- this is a startup race, not the old iSCSI-missing failure mode**
> Longhorn's admission webhook is served by the `longhorn-manager` pods themselves. On a fresh 6-node install, 2 of the 6 can start before any webhook backend exists, fail their own startup ("failed calling webhook... context deadline exceeded"), and then sit on an exponentially growing Kubernetes restart backoff even after every other pod is healthy and the webhook is reachable. Symptom: `kubectl -n longhorn-system get nodes.longhorn.io` is missing exactly the 2 nodes those pods are on. Fix is a one-time manual kick, not a config change:
>
> ```bash
> # find any longhorn-manager pod NOT Running 2/2, then:
> kubectl -n longhorn-system delete pod <stuck-pod-name>
> # re-check `nodes.longhorn.io` after ~30s -- should show all 6
> ```

> **WARNING: live-tested: K3s's own apiserver can't reach Longhorn's admission webhook without a Cilium cgroup fix**
> Distinct from the callout above -- this one persists even once every `longhorn-manager` pod is healthy and the webhook Service has all 6 endpoints. K3s's apiserver runs as a plain process in the **host** network namespace, not a pod, and reaches ClusterIPs through Cilium's socket-level load balancer (part of `kubeProxyReplacement`). K3s mounts/manages cgroups its own way, which conflicts with Cilium's cgroup auto-detection for that mechanism -- so pod-to-pod calls to the webhook succeed (that's regular routing, confirmed working in S2), but the apiserver's own webhook calls on any `kubectl create`/`patch` against a Longhorn CRD time out with the same "context deadline exceeded" error, no matter how many times it's retried. Fix: Cilium's documented K3s-specific flags, applied via `helm upgrade` against the same release from S2:
>
> ```bash
> helm upgrade cilium cilium/cilium --namespace kube-system \
>   --set kubeProxyReplacement=true \
>   --set l2announcements.enabled=true \
>   --set ipam.mode=kubernetes \
>   --set cgroup.autoMount.enabled=false \
>   --set cgroup.hostRoot=/sys/fs/cgroup \
>   --set k8sServiceHost=<first-server-ip> --set k8sServicePort=6443
> kubectl -n kube-system rollout restart ds/cilium
> kubectl -n kube-system rollout status ds/cilium --timeout=120s
> ```
> Since this changes Cilium's own config (S2), bake these two flags into S2's original `helm install` on the next rebuild rather than discovering the gap again here at S3.

> **WARNING: without this, there is no offsite copy of any volume -- only local replicas**
> S6's drills prove replicas survive a single node's loss, but every replica of every volume still lives inside this one cluster. Longhorn's own backup target is what actually gets a copy *out* -- the same Garage instance already proven working for `anvilonix-backups`' S3 target, reused here with its own dedicated bucket so the two don't collide.
>
> ```bash
> # 1. credentials + endpoint, as a Secret -- same rule as every other credential
> # in this runbook: real values come from wherever they're stored outside git
> kubectl create secret generic longhorn-backup-target -n longhorn-system \
>   --from-literal=AWS_ACCESS_KEY_ID=<access-key> \
>   --from-literal=AWS_SECRET_ACCESS_KEY=<secret-key> \
>   --from-literal=AWS_ENDPOINTS=http://192.168.1.222:9000
> 
> # 2. point Longhorn at it -- a dedicated bucket, not anvilonix-backups' own
> # (incus-backups), so the two features never step on each other's objects.
> # Live-tested: this Longhorn version replaced the old global
> # `settings.longhorn.io backup-target` setting with a dedicated BackupTarget
> # CRD (supports multiple targets) -- patch the "default" object instead
> kubectl -n longhorn-system patch backuptargets.longhorn.io default \
>   --type=merge -p '{"spec":{"backupTargetURL":"s3://longhorn-backups@garage/","credentialSecret":"longhorn-backup-target"}}'
> ```
> Create the `longhorn-backups` bucket on Garage first if it doesn't already exist (same process as `incus-backups` was created -- see the original migration's Garage setup notes). `useSSL: false` applies here too; Garage's S3 API is plain HTTP on this instance, same as it is for anvilonix-backups. If the patch itself times out with the same webhook error as above, that's the apiserver/cgroup issue, not a bad URL or credential -- apply the Cilium fix first.

**verify the backup target actually connects, don't trust the patch alone**

```bash
kubectl -n longhorn-system get backuptargets.longhorn.io default -o wide
# AVAILABLE should read "true" -- that's Longhorn actually reaching the
# bucket, not just accepting the config
# or, faster: check the Longhorn UI's own Backup page -- it shows a clear
# error banner immediately if the target is unreachable or misconfigured
```

- [x] Longhorn backup target configured against Garage (dedicated `longhorn-backups` bucket) via the `BackupTarget` CRD, `AVAILABLE: true` confirmed -- not just the patch command exiting clean
- [x] Every agent labeled for default-disk creation, its block device formatted and mounted at `/var/lib/longhorn`, before install
- [x] `iscsiadm --version`, `iscsid` active, `iscsi_tcp` loaded, and `mount.nfs4` present -- verified on **all 6 nodes**, not assumed from a clean package install
- [x] Longhorn installed, all volumes report `healthy`/3 replicas on a test PVC -- confirmed live, one replica per agent, servers correctly excluded
- [x] Node-retirement procedure written down -- already covered by S1's patch procedure and S6 Drill 1, both using the same discipline: request eviction *from Longhorn itself* (`patch nodes.longhorn.io <node> -p '{"spec":{"evictionRequested":true}}'`), confirm healthy elsewhere, only then `drain`. Not duplicated here -- see those sections.

> **GATE MET:** confirmed live: test PVC's 3 replicas properly spread across the 3 agents, eviction-then-rebuild exercised on `k3s-agent-3` and (after catching the disk-labeling gap above) on `k3s-server-2`, volume stayed `healthy` throughout, test file intact after both cycles

### S4: Install Rancher

*Cluster management UI -- confirmed wanted in S0.*

| Component | Replicas | CPU (req/limit) | Memory (req/limit) |
| --- | --- | --- | --- |
| rancher | 3 (matches server count) | 250m / 1000m | 500Mi / 1.5Gi |
| cattle-cluster-agent | 1 | 125m / 500m | 256Mi / 512Mi |
| fleet-agent | 1 | 50m / 200m | 128Mi / 256Mi |
| fleet-controller | 1 | 100m / 300m | 256Mi / 512Mi |

These are modest, single-local-cluster figures (Rancher's own HA docs assume managing several large downstream clusters, which doesn't apply here) -- scaled down accordingly, but still real overhead. Total worst-case across the 3 `rancher` replicas is **~4.5GiB** memory / **~3 vCPU** at limit, spread across the 3 server nodes; each server's 8GiB/4 vCPU budget from S1 was sized with this specifically in mind, so this should confirm rather than strain it -- if actual usage runs meaningfully hotter, that budget is the first thing to revisit.

> **WARNING: live-tested: near-miss production incident -- `incus-lab04`'s "local" pool was a 30GiB loopback file, not real disk**
> Discovered mid-S4 when `k3s-agent-1`'s root filesystem started throwing real hardware-level write I/O errors and its ext4 journal aborted. Root cause: `incus-lab04`'s Incus storage pool `local` was backed by `/var/lib/incus/disks/local.img`, a fixed 30GiB loopback file (unlike the other 3 hosts, which back `local` with real disk) -- a leftover from this host's pre-migration configuration that S0's disk inventory didn't catch. Rancher's image pulls plus S1's 40GiB root disk and S3's 100GiB Longhorn volume pushed it to 96% full, and ZFS write failures under near-full pressure propagated straight into the guest as filesystem corruption.
> **This pool wasn't just backing the K3s node** -- it was also the storage for `docker-host` (running `anvilonix-backups` and 4 other production services) on the same host. Those services were at the identical corruption risk for the entire window the pool was critically full, independent of anything K3s-related.
> Fixed by: creating a new ZFS pool on one of the disks reclaimed during S0's Ceph/Proxmox cleanup, migrating `docker-host`'s dataset across via `zfs send`/`zfs receive`, destroying the old loopback-backed pool, and renaming the new pool to `local` so no Incus config needed to change. `k3s-agent-1` itself was rebuilt fresh rather than repaired (its corruption was on the ephemeral OS disk only; its Longhorn data disk was empty at the time, so nothing of value was lost). Full recovery command sequence:
>
> ```bash
> # on the affected host, once a stale loopback-backed pool is suspected -- check this
> # explicitly for every host during S0's disk inventory next time, not just capacity
> zpool list local
> # if NAME shows a .img path instead of a real device, this pool needs migrating
> # BEFORE any VM/volume is created against it, not after
> # stop everything using the pool, then per-dataset:
> zfs snapshot local/containers/<name>@migrate
> zfs send local/containers/<name>@migrate | zfs receive local2/containers/<name>
> zfs set mountpoint=legacy local2/containers/<name>
> # repeat for every dataset worth keeping; this ZFS version has no `zfs receive -p`,
> # so parent datasets (containers/custom/images/virtual-machines/buckets/deleted/*)
> # must be created manually first, each with mountpoint=legacy to match Incus's convention
> 
> zpool destroy local
> rm -f /var/lib/incus/disks/local.img
> zpool export local2
> zpool import local2 local
> # Incus's pool config only references the zpool by NAME, so re-importing under the
> # same name "local" makes every existing pool=local reference keep working unchanged
> ```
> A stale Incus database record for the cached `rocky9-k3s-base` image on the affected host (left behind when the old pool was destroyed out-of-band, bypassing Incus's own cleanup) also blocked the next `incus launch` with "Storage volume record already exists" -- fixed via `incus admin sql global` to find and delete the orphaned row directly. And rebuilding the VM under its old hostname hit a second stale-state trap: K3s's server-side node-password record for the deleted instance rejected the fresh VM's newly-generated password ("Node password rejected, duplicate hostname") until the old `Node` object and its `<name>.node-password.k3s` secret in `kube-system` were both deleted.

> **hostname & exposure -- LoadBalancer, not Ingress**
> Rancher's chart defaults to creating an `Ingress` resource, which would need `ingress-nginx` already installed -- but `ingress-nginx` isn't scheduled until S5, after Rancher. Rather than reorder S5 just for this, expose Rancher the same way every other service on this cluster already is: a direct Cilium LoadBalancer IP, matching the established convention and sidestepping the dependency entirely.
> Hostname: `rancher.timsseclab.internal` (a `.internal` suffix, not `.timsseclab.com` -- this is an admin surface with no reason to ever go near the Cloudflare Tunnel/public DNS path that caused real outages earlier in this cluster's history). Resolved via a UniFi **Local DNS Record** once the LoadBalancer IP is known, same mechanism already proven for internal-only hostnames.

```bash
helm repo add rancher-stable https://releases.rancher.com/server-charts/stable
kubectl create namespace cattle-system
helm install rancher rancher-stable/rancher --namespace cattle-system \
  --set hostname=rancher.timsseclab.internal \
  --set bootstrapPassword=<temp-password> \
  --set replicas=3 \
  --set ingress.enabled=false \
  --set service.type=LoadBalancer \
  --set tls=external

# find the assigned IP once the Service is up
kubectl get svc rancher -n cattle-system
```

`tls=external` tells the chart to skip its own cert-manager/Ingress-based TLS handling entirely, since there's no Ingress in front of it here -- Rancher's `rancher` pods still terminate TLS themselves on the Service directly, using a self-signed cert by default (expected for an internal-only admin UI; browsers will warn once, same as any other self-signed homelab service).

Once the IP is known, add a UniFi Local DNS Record: `rancher.timsseclab.internal` -> that IP. Then set `CiliumL2AnnouncementPolicy`'s pool (S2) to include it if it isn't already covered by the existing range.

**rotate the admin password -- the bootstrap value is a temporary credential, not the real one**

```bash
# 1. log in with the bootstrap password to get an auth token
TOKEN=$(curl -sk -X POST https://rancher.timsseclab.internal/v3-public/localProviders/local?action=login \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"<temp-password>"}' | jq -r .token)

# 2. use that token to set the real password -- pick something strong, this
# account has full cluster-admin over everything Rancher manages
curl -sk -X POST https://rancher.timsseclab.internal/v3/users?action=changepassword \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"currentPassword":"<temp-password>","newPassword":"<new-strong-password>"}'
```

Store the new password the same way as S1's K3s join token -- treat it as a credential, never commit it to the git repo. The bootstrap password used at install time (`--set bootstrapPassword=...`) becomes worthless the moment this rotation succeeds, so it's fine for that one to have briefly existed in shell history.

> **WARNING: live-tested: no `cattle-cluster-agent` or `fleet-agent` pods exist for the "local" cluster -- that's correct, not a failure**
> The original plan assumed checking these two agents like any imported downstream cluster. Confirmed live: for the `local` cluster specifically (the one Rancher runs on top of, as opposed to one it's managing remotely), there is no separate agent deployment -- Rancher's and Fleet's own controllers manage it in-process. `kubectl -n cattle-system get pods -l app=cattle-cluster-agent` and the `fleet-agent` equivalent both correctly return "No resources found"; that is not a connectivity problem to chase. Verify via the cluster/fleet status objects directly instead.

**verify the cluster import -- don't trust the UI showing green on its own**

```bash
# 1. cross-check node count/status between kubectl's own view and what Rancher
# reports -- a real mismatch here (not just a few seconds of lag) means Rancher
# is showing stale/cached data, not live cluster state
kubectl get nodes
# compare against Cluster Management > local > Nodes in the Rancher UI -- same
# count, same Ready/NotReady status, for all 6 nodes
# 2. the cluster's own management-API status, straight from etcd rather than
# the UI's rendering of it
kubectl get clusters.management.cattle.io local -o jsonpath='{.status.conditions}' | jq .
# look for condition type "Ready" AND "Connected" both status "True" -- anything
# else means Rancher itself considers the import incomplete, regardless of the UI
# 3. confirm fleet's OWN view of this cluster agrees it's ready -- a separate
# system from the cluster object above, easy to miss since the main dashboard
# can show fully healthy while GitOps/Continuous Delivery is silently broken
kubectl -n fleet-local get clusters.fleet.cattle.io local -o jsonpath='{.status.display}' | jq .
# expect readyBundles matching bundles (e.g. "1/1"), and no per-node errors listed
```

Both checks should agree before trusting anything Rancher reports about this cluster's health. Fleet specifically matters here since `anvilonix-backups` is the highest-value app slated to run on this cluster (S5) -- if Fleet-based GitOps is ever chosen over the ArgoCD path already planned there, this is the piece that would actually deliver those manifests.

- [x] Server nodes' actual usage checked post-install against the resource table above -- confirm the S1 budget holds before moving on
- [x] Rancher's LoadBalancer IP assigned (`192.168.1.171`), UniFi Local DNS Record added for `rancher.timsseclab.internal`
- [x] Admin password rotated from the bootstrap value via the API above, new password stored securely (not in git)
- [x] Node count/status matches between `kubectl` and Rancher, cluster's `Ready` and `Connected` conditions both `True` -- confirmed live, no separate agent pods expected for the `local` cluster (see callout above)
- [x] Fleet cluster object's own `readyBundles` matches `bundles` (confirmed live: `1/1`)

> **GATE MET:** Rancher UI reachable via its LoadBalancer IP, all 3 replicas healthy, cluster `Ready`/`Connected` both True, Fleet `readyBundles: 1/1`, node count/status matches `kubectl`'s own view exactly

### S5: Move workloads back

*Install ArgoCD, then decide what actually comes back to Kubernetes vs. stays as Compose.*

> **Update 2026-10-07: the Compose decisions below were superseded.** This stage's notes are kept as a record of what was decided at the time; the current state is:
> - `anvilonix-backups` and `incus-control` **now run on this K3s cluster**, synced by ArgoCD from `k8s/anvilonix-backups` and `k8s/incus-control`. Manifests were committed 2026-10-02 (`e6823ec`, `c7edd9f`), along with their ArgoCD Applications in `argocd/applications.yaml` -- which is now committed, closing the gap the callout below describes. `anvilonix-monitoring` was added as a third app on the cluster the same day (`a70fff1`).
> - So "stays on Compose" below no longer holds for those two apps, and the "no K8s manifests exist" finding is out of date: `k8s/` now holds manifests for `anvilonix-backups`, `anvilonix-monitoring`, `incus-control`, `homepage-bookmarks` and `registry`.
> - `ansible-incus` still has no manifests in `k8s/`, so nothing here changes for it.
> - Images are built by hand on `docker-host` and pushed to the in-cluster registry; ArgoCD syncs manifests only. See `incus-control/deploy/DEPLOYMENT.md` for the procedure.
> - **Follow-up:** the Compose copies on `docker-host` (and the `homelab-gitops-poll` timer that redeploys them) should be stopped for any app now served from K3s -- two live copies of `anvilonix-backups` would both run scheduled backups. Confirm with `docker ps` and `systemctl list-timers | grep gitops` on that host.

> **WARNING: live-tested: plain `kubectl apply` fails on ArgoCD's own install manifest**
> `applicationsets.argoproj.io`'s CRD schema is large enough that `kubectl`'s client-side "last-applied-configuration" annotation exceeds Kubernetes' 256KB annotation limit ("Too long: may not be more than 262144 bytes"). Use `--server-side --force-conflicts` instead, which doesn't rely on that annotation at all.

```bash
# ArgoCD, same tool as before -- the Talos/etcd cluster underneath it was
# what got decommissioned, not ArgoCD itself
kubectl create namespace argocd
kubectl apply -n argocd -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml --server-side --force-conflicts

# expose via a Cilium LoadBalancer IP, same pattern as every other service on this cluster
kubectl patch svc argocd-server -n argocd -p '{"spec": {"type": "LoadBalancer"}}'
```

- [x] ArgoCD installed (server-side apply, required for the `applicationsets.argoproj.io` CRD -- see callout above), UI reachable at `192.168.1.172`, admin password rotated and login confirmed live
- [x] *(Superseded 2026-10-07 -- now on K3s; see the update at the top of S5.)* Decided: `anvilonix-backups` stays on Docker Compose on `docker-host`, not moving to Kubernetes. It works fine as-is, and after S4's near-miss on that same host's storage, no reason to add migration risk on top -- a deliberate choice, not default momentum

> **GATE MET:** all 7 ArgoCD pods healthy, LoadBalancer IP assigned, login confirmed with the rotated admin password

### Migration order

*Infra first, then a low-risk pipeline check, then everything else ordered by criticality -- `anvilonix-backups` deliberately last, given this session's own history with it.*

| # | App | Why this position |
| --- | --- | --- |
| 1 | Traefik (K3s bundled) | Other apps route through it -- has to exist before anything depending on it is deployed. Not a separate install: live-tested discovery in S5 found K3s's own bundled Traefik already running (never disabled at bootstrap, per S1's install command) with its own LoadBalancer IP -- kept as the ingress controller instead of adding `ingress-nginx` as a second one |
| 2 | `registry` (docker-registry) | Custom-built images (`incus-control`, `ansible-incus`, `homepage-bookmarks`, and `anvilonix-backups` if it moves back) all pull from here -- needs to be up before anything that isn't a stock image |
| 3 | `homepage-bookmarks` | Low-risk, no critical dependents -- good first real test that storage + networking + ArgoCD sync actually work end-to-end before trusting anything that matters to the pipeline |
| 4 | `incus-control` | Moderate importance (Incus fleet management), no other app depends on it |
| 5 | `ansible-incus` | Similar risk profile to `incus-control` |
| -- | `anvilonix-backups` | **Decided (S5): stays on Docker Compose**, not migrating. *(Superseded 2026-10-07: migrated to K3s -- see the S5 update.)* Removed from the active migration order -- kept here only as a record of the decision. Highest value, and the one that hit real trouble last time (OOM, Longhorn data loss, image-pull breakage); reconsider only after everything above has run stable for a real stretch of time, not as part of this rebuild |
| -- | `testapp`, `guestbook` | Throwaway test apps -- recreate on demand if still useful, not worth a migration slot |

**#1: Traefik -- already running, confirm and keep rather than install a second ingress controller**

> **WARNING: live-tested: K3s ships a bundled Traefik ingress controller, enabled by default**
> Discovered live in S5, not planned for in S1: K3s installs its own Traefik ingress controller automatically unless `--disable=traefik` is passed at bootstrap (S1's install commands didn't include it). By the time S5 started, Traefik had already claimed a LoadBalancer IP from S2's pool and was sitting there unused. Decision: keep it and skip `ingress-nginx` entirely, rather than run two ingress controllers side by side. If a future rebuild wants `ingress-nginx` specifically instead, add `--disable=traefik` to S1's `INSTALL_K3S_EXEC` on every server node before bootstrapping, then follow the (now-removed) `ingress-nginx` install steps this section used to have.

```bash
# confirm it's there and has a real LoadBalancer IP -- no install step needed
kubectl get svc traefik -n kube-system
```

> **WARNING: live-tested: the Service having a real IP didn't mean the pod was healthy**
> Checking only `kubectl get svc traefik` (above) missed a real problem: the pod itself was in `CrashLoopBackOff` the entire time, with hundreds of restarts. Root cause: this Traefik pod was created *before* S3's `ipam.mode=kubernetes` Cilium fix, so it got assigned an IP from the old broken IPAM pool (`10.0.x.x`) and was never recreated afterward -- unlike CoreDNS, which S3's fix explicitly deleted and let reschedule. A pod stuck on the stale pool can't reach the cluster's own API ClusterIP ("no route to host" on every watch), so Traefik's own controllers never synced and it crash-looped indefinitely. Always check actual pod health (`kubectl get pods -n kube-system -l app.kubernetes.io/name=traefik`), not just the Service object, especially for anything that may have started running before a mid-rebuild Cilium fix landed. Fixed the same way CoreDNS was: delete the pod, let the Deployment recreate it. `metrics-server` (K3s's other bundled addon) turned out to have the identical problem for the identical reason -- same fix, same root cause, found by running the sanity-check command below cluster-wide rather than assuming Traefik was the only casualty.
>
> ```bash
> # sanity check after any Cilium IPAM change: nothing should still be on the old pool
> kubectl get pods -A -o wide | awk '$7 ~ /^10\.0\./'
> # delete anything that shows up here to force it onto the current pool
> ```

> **WARNING: live-tested: K3s's built-in ServiceLB was also never disabled, running redundantly alongside Cilium's L2 announcement**
> A third bundled-but-undisclosed K3s default, same class as Traefik and `metrics-server` above. K3s's own `servicelb` controller creates a `svclb-<service>-*` DaemonSet pod per node for every LoadBalancer Service, trying to bind that Service's ports directly via hostPort. Since Cilium's L2 announcement (S2) is what's actually serving every LoadBalancer IP on this cluster, these pods are pure redundant cruft -- and since only one pod per node can hold a given host port, most of them sit permanently in `Pending`/`FailedScheduling` ("didn't have free ports for the requested pod ports"). Not actively harmful (confirmed: every existing LoadBalancer IP stayed intact after disabling it), just noise. Disabled via K3s's config file rather than editing the systemd unit's flags directly:
>
> ```bash
> # on every server node
> cat > /etc/rancher/k3s/config.yaml <<YAML
> disable:
>   - servicelb
> YAML
> # restart servers ONE AT A TIME, verifying `kubectl get nodes` shows all 6 Ready
> # before moving to the next -- same etcd-quorum caution as any other server restart
> systemctl restart k3s
> ```
> If a future rebuild wants to avoid all three of these bundled-default surprises (Traefik, `metrics-server`'s stale-IPAM exposure being moot if caught this way, ServiceLB) at once, add `--disable=servicelb` to S1's `INSTALL_K3S_EXEC` alongside `--flannel-backend=none --disable-network-policy` from the start -- along with `--disable=traefik` if `ingress-nginx` is chosen over keeping Traefik.

Any app's `Ingress` resources should target Traefik's `IngressClass` (`traefik`, its default), not `nginx`-specific annotations -- the old cluster's app manifests may need their `kubernetes.io/ingress.class` or `nginx.ingress.kubernetes.io/*` annotations translated to Traefik's equivalents (`IngressRoute` CRDs, or plain `Ingress` with `ingressClassName: traefik`) when each app actually migrates.

Once the IP is known, add a UniFi Local DNS Record for whatever hostname(s) route through it -- e.g. if `homepage-bookmarks` or others move from a raw per-service LoadBalancer IP to a shared Ingress-routed hostname instead. It's already inside S2's `CiliumL2AnnouncementPolicy` pool, confirmed live (`192.168.1.170`).

- [x] Ingress controller confirmed: K3s's bundled Traefik, LoadBalancer IP assigned and answering ARP (`192.168.1.170`) -- kept in place rather than installing `ingress-nginx` as a second controller (see callout above)

**#2: registry -- storage sizing**

| Image | Approx size (compressed) | Retention |
| --- | --- | --- |
| incus-control | ~150-250MB per tag | every deployed `vN` kept indefinitely (per its own deploy convention -- see the anvilonix-backups README's rollback section for why) |
| ansible-incus | ~200-350MB per tag (Ansible + collections add up) | same, kept indefinitely |
| homepage-bookmarks | ~50-100MB per tag | same |
| anvilonix-backups | ~150-250MB per tag | same |

The old cluster's registry PVC was **20Gi** and never actually filled up across dozens of tag pushes -- matching that is a safe, proven starting point rather than guessing smaller. Set the PVC at **20Gi**:

```bash
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: registry-storage
  namespace: registry
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: longhorn
  resources:
    requests:
      storage: 20Gi
```

> **WARNING: a 20Gi PVC actually costs 60Gi of real disk, cluster-wide**
> Longhorn's default 3 replicas means every gigabyte requested is 3 gigabytes actually written, spread across 3 of the 6 nodes. Each agent only has **100GiB** total in its dedicated `longhorn-data` volume (S1) -- this one PVC alone claims roughly 20% of that per node it lands on, before `anvilonix-backups`' own two volumes or anything else gets counted. Worth tallying total requested-times-3 storage against the 300GiB cluster-wide Longhorn capacity (3 agents × 100GiB) before assuming there's more headroom than there actually is.

- [x] Registry PVC sized at 20Gi, deployed and confirmed healthy (see callout below for the real deployment path -- ArgoCD's own manifest-path plumbing, not the storage sizing)

> **WARNING: live-tested: none of the `k8s/<app>` paths this section originally assumed actually existed in the repo**
> The whole premise below -- six pre-existing `k8s/<app>` manifest trees, just needing ArgoCD Applications pointed at them -- was wrong. Checked live: the git repo has **zero** Kubernetes manifests anywhere. Every app (`homepage-bookmarks`, `incus-control`, `ansible-incus`, `anvilonix-backups`) has only a `docker-compose.yml`; there's no `registry` directory either. The old Talos cluster's manifests either lived only in that cluster's etcd (lost in the original quorum-loss incident) or were never committed at all. "Moving workloads back" means **writing fresh K8s manifests from each app's compose file**, not re-pointing at something that already exists.
> Given that, scope was renegotiated live: `anvilonix-backups` stays on Compose (already decided above). Of the remaining three, only `homepage-bookmarks` was migrated, as the proof case originally planned -- `incus-control` and `ansible-incus` stay on Compose for now too, deferred rather than written blind. `registry` itself also had to be written from scratch as new infrastructure, not restored.

**registry & homepage-bookmarks -- what actually got written and deployed**

Manifests for both live at `k8s/registry/` and `k8s/homepage-bookmarks/` in the repo now (PVC + Deployment + Service each). `homepage-bookmarks`' `Secret` (holds `config.json`, including a `sessionSecret`) is deliberately **not** in git -- same credential rule as everywhere else in this runbook -- applied directly via `kubectl create secret` instead. Both use the standard ArgoCD Application shape:

```bash
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: homepage-bookmarks
  namespace: argocd
spec:
  project: default
  source:
    repoURL: http://gitlab.timsseclab.com/kf4bzt/homelab.git
    targetRevision: main
    path: k8s/homepage-bookmarks
  destination:
    server: https://kubernetes.default.svc
    namespace: homepage-bookmarks
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - CreateNamespace=true
```

> **WARNING: live-tested: four separate blockers stood between "manifests written" and "pod actually running" -- all four hit for real, in order**
> **1. Missing lockfile:** `homepage-bookmarks`' `Dockerfile` uses `npm ci`, but no `package-lock.json` was committed -- a real repo bug that would break *any* build of this app, not just this one. Fixed by generating one (`docker run --rm -v $(pwd):/app -w /app node:18-alpine npm install --package-lock-only`) and committing it. Separately: `npm audit` flagged 4 vulnerabilities (1 critical) in this app's dependencies -- not fixed here, worth a follow-up.
> **2. Docker daemon didn't trust the new registry:** pushing from `docker-host` failed ("server gave HTTP response to HTTPS client") until `/etc/docker/daemon.json` got an `insecure-registries` entry and the Docker daemon was restarted. Confirmed all 5 existing production containers (including `anvilonix-backups`) came back healthy automatically afterward -- `restart: unless-stopped` did its job, but verify this on any host running production Compose workloads before restarting its Docker daemon.
> **3. Same insecure-registry problem, K3s side, plus a silent per-node failure:** pods hit the identical HTTP-vs-HTTPS error until every node's containerd trusted the registry via `/etc/rancher/k3s/registries.yaml`. The first attempt at writing this to all 6 nodes in one loop **silently failed on every single node** (nested heredoc quoting inside `incus exec ... bash -c`) -- always verify with a separate read-back command, never trust a write loop's exit code alone. Agent nodes additionally lack `/etc/rancher/k3s/` entirely by default (only servers get it automatically) -- `mkdir -p` it first. Requires a `systemctl restart k3s`/`k3s-agent` on every node to take effect: servers one at a time with a node-health check between each (same etcd-quorum caution as any server restart), agents can restart together since they don't affect quorum.
> **4. Stale Longhorn disk UUID after a node rebuild:** once the pod was finally running, its volume sat `degraded` at 2/3 replicas -- `k3s-agent-1` (rebuilt fresh in S4's storage incident) had a Longhorn disk entry still referencing the old, pre-rebuild disk's UUID ("record diskUUID doesn't match the one on the disk"). Also discovered: deleting a `Node` object (done in S1 to fix a stale node-password after that same rebuild) silently wipes any custom labels applied before the deletion, including the Longhorn `create-default-disk` label -- it does not survive the node's automatic re-registration. Fix was two steps: disable scheduling and remove the stale disk entry (`kubectl -n longhorn-system patch nodes.longhorn.io <node> --type=json -p '[{"op":"remove","path":"/spec/disks/<stale-disk-name>"}]'`, after first setting its `allowScheduling` to `false`), then re-apply the `node.longhorn.io/create-default-disk=true` label so Longhorn auto-creates a correct one. **Whenever a node is rebuilt or its `Node` object is deleted and recreated, re-check every custom label that node needs** -- not just re-join it to the cluster.

Confirmed fully working end-to-end after all four fixes: image built and pushed, ArgoCD synced, pod `Running`, volume `healthy` at 3/3 replicas (one per agent), reachable via its own Cilium LoadBalancer IP with a clean HTTP 200.

- [x] `registry` deployed and confirmed healthy (v2 API reachable)
- [x] `homepage-bookmarks` migrated as the proof case: built, pushed, deployed via ArgoCD, Longhorn volume healthy, reachable end-to-end
- [x] *(Superseded for `incus-control` 2026-10-07 -- now on K3s; `ansible-incus` is unchanged. See the update at the top of S5.)* `incus-control` and `ansible-incus` decided to stay on Compose for now, deferred rather than migrated blind -- same reasoning as `anvilonix-backups`

> **GATE MET:** the full path (custom image -> private registry -> ArgoCD GitOps -> Longhorn-backed pod -> Cilium LoadBalancer IP) proven working end-to-end via `homepage-bookmarks`; remaining apps deliberately deferred, not left broken

### S6: Validate

*Prove the two carried-over failure modes are actually fixed, not just documented -- pick `k3s-agent-3` as the drill target (least critical: last in the S5 migration order, no server/etcd role).*

> **before you start: snapshot everything the drill could break**
> This drill deletes a real VM and evicts real storage replicas -- cheap insurance beforehand means a bad outcome is a rollback, not a repeat of the original incident. Take all four before touching anything in drill 1.
>
> ```bash
> # 1. Incus-level snapshot of the target VM itself -- restores its exact prior
> # state/identity if the replacement goes wrong and you want to just undo it
> incus snapshot create k3s-agent-3 pre-drill
> 
> # 2. K3s's own etcd snapshot -- covers the whole cluster's control-plane state,
> # not just this one node (run on any server node)
> k3s etcd-snapshot save --name pre-drill
> 
> # 3. Longhorn snapshot of whatever test volume(s) live on the target node --
> # a snapshot, not a full backup, is enough to prove drill 1's eviction actually worked
> kubectl -n longhorn-system get volumes.longhorn.io -o wide | grep k3s-agent-3
> # then, per volume found, via the Longhorn UI or:
> kubectl -n longhorn-system create -f - <<'EOF'
> apiVersion: longhorn.io/v1beta2
> kind: Snapshot
> metadata:
>   name: pre-drill-<volume-name>
>   namespace: longhorn-system
> spec:
>   volume: <volume-name>
> EOF
> 
> # 4. record a plain-text baseline to diff against once the drill's done
> kubectl get nodes -o wide > /tmp/pre-drill-nodes.txt
> kubectl get pods -A -o wide > /tmp/pre-drill-pods.txt
> kubectl -n longhorn-system get volumes.longhorn.io > /tmp/pre-drill-volumes.txt
> ```
> **Rollback, if the drill goes sideways before the VM is actually deleted:** `incus restore k3s-agent-3 pre-drill` puts the node back exactly as it was. Once the VM is deleted (step 5 below), the Incus snapshot can't help anymore -- the etcd and Longhorn snapshots are what's left to recover cluster/data state from at that point.

> **WARNING: test the restore path now, not for the first time during a real emergency**
> A snapshot nobody has ever restored is a hope, not a safety net -- this whole runbook exists because untested assumptions about what would survive a node event turned out to be wrong once. Prove all three restore paths actually work, on throwaway targets, before relying on any of them for the real drill below.
>
> ```bash
> # 1. Incus VM snapshot -- restore into a THROWAWAY clone, not the real node
> # (don't touch k3s-agent-3 itself yet, that defeats the point of testing first)
> incus copy k3s-agent-3/pre-drill restore-test-vm
> incus start restore-test-vm
> incus exec restore-test-vm -- hostname
> # confirm it boots and looks like the real node, then discard it
> incus delete restore-test-vm --force
> 
> # 2. K3s etcd snapshot -- confirm it's actually listed with a real, non-zero size,
> # not just that the save command exited 0
> k3s etcd-snapshot list | grep pre-drill
> 
> # 3. Longhorn snapshot -- the real test is creating a NEW volume FROM the
> # snapshot and confirming its data is actually intact, not just that the
> # Snapshot object shows "ready: true"
> kubectl -n longhorn-system get snapshots.longhorn.io -o wide | grep pre-drill
> # then, via the Longhorn UI: create a new volume from that snapshot, attach it
> # to a throwaway pod, and confirm the data reads back correctly before deleting
> # both the test volume and the test pod
> ```
> If any of these three restores fails or shows unexpected/missing data, stop here -- fix the underlying snapshot mechanism itself before proceeding to drill 1. A broken rollback path discovered now costs nothing; the same discovery mid-drill costs the drill's entire safety margin.

> **WARNING: confirm replicas are actually spread across 3 different nodes first**
> Longhorn's soft anti-affinity is a preference, not a hard guarantee -- on a small, freshly-provisioned cluster it's genuinely possible for two replicas of the same volume to land on the same node if scheduling happened before all three agents were equally ready. If that's the case here, evicting `k3s-agent-3` proves nothing about cross-node redundancy -- it's just moving data between two replicas that were never actually spread in the first place.
>
> ```bash
> # for the test volume drill 1 targets, list every replica's actual node
> kubectl -n longhorn-system get replicas.longhorn.io -o wide | grep <test-volume-name>
> # the NODE column should show 3 DIFFERENT values -- k3s-agent-1, k3s-agent-2,
> # and k3s-agent-3, one replica each. Two rows naming the same node is the failure
> # case this check exists to catch.
> ```
> If two replicas share a node, don't proceed with drill 1 yet -- either wait for Longhorn's own rebalancing to correct it, or manually trigger a rebuild of one replica to force it onto the empty third node first. Running the eviction drill against a mis-spread volume would pass without validating the actual thing it's meant to prove.

> **WARNING: live-tested: bare Longhorn `Snapshot` objects aren't durable pre-drill insurance**
> The pre-drill snapshot step above (step 3) doesn't reliably work as written: a manually created `Snapshot` CR with no corresponding `Backup` gets auto-removed by Longhorn's own cleanup shortly after creation (confirmed live via events: `snapshot was removed from engine`, ~4 minutes after creation) -- `auto-cleanup-snapshot-after-on-demand-backup-completed` was `false`, so that specific setting wasn't the cause; some other retention mechanism reaped it regardless. Used a more direct, reliable check instead: record the registry's actual image catalog (`curl http://<registry-ip>:5000/v2/_catalog`) before the drill, diff it after -- proves data survival without depending on Longhorn's snapshot lifecycle at all. The Incus VM snapshot and K3s etcd snapshot (steps 1 and 2) both tested fine and restored cleanly.

**drill 1 -- Longhorn replica eviction, done right this time**

```bash
# 1. confirm current replica placement for the target node specifically,
# now that the 3-way spread above is already confirmed
kubectl -n longhorn-system get replicas.longhorn.io -o wide | grep k3s-agent-3

# 2. request eviction FROM LONGHORN ITSELF -- not a kubectl drain, that's the exact
# gap that caused the original data loss. Must disable scheduling on the node first,
# or Longhorn rejects the eviction request outright.
kubectl -n longhorn-system patch nodes.longhorn.io k3s-agent-3 --type=merge \
  -p '{"spec":{"allowScheduling":false}}'
kubectl -n longhorn-system patch nodes.longhorn.io k3s-agent-3 --type=merge \
  -p '{"spec":{"evictionRequested":true}}'

# 3. watch replicas actually rebuild elsewhere -- do not proceed until every
# replica that was on this node shows healthy on a DIFFERENT node
watch kubectl -n longhorn-system get replicas.longhorn.io -o wide

# 4. only now is it safe to drain/reprovision the node
kubectl cordon k3s-agent-3
kubectl drain k3s-agent-3 --ignore-daemonsets --delete-emptydir-data
```

> **WARNING: live-tested: on a 3-agent cluster, eviction genuinely cannot complete before the node is removed -- and that's correct, not a bug**
> With only 3 agent nodes total and every volume already at 3 replicas (one per agent), evicting one agent leaves Longhorn nowhere to pre-build a replacement replica -- the other 2 agents each already hold a copy. Confirmed live: the volumes stayed `healthy` with the evicted node's replica left in place (Longhorn won't strand a volume at reduced redundancy pre-emptively), and `kubectl drain` then hung indefinitely on Longhorn's own `instance-manager` pod, blocked by its PodDisruptionBudget ("Cannot evict pod as it would violate the pod's disruption budget") -- Longhorn correctly refusing to let its own instance-manager be gracefully evicted while still hosting a live replica with nowhere to go. That PDB is doing exactly the job this whole runbook exists to ensure is in place.
> The drain doesn't need to complete for the drill to proceed: cancel it, then go straight to deleting the VM at the Incus level (step 5 below). That's an infrastructure-level action the K8s eviction API and its PDBs have no power over -- and it's a more honest simulation of a real node failure anyway, since nothing gracefully evicts during an actual outage. Confirmed live: after the VM was deleted, both affected volumes' data was fully intact (registry's image catalog byte-identical to the pre-drill baseline, `homepage-bookmarks` still serving HTTP 200) running on the 2 remaining replicas, before a 3rd was ever rebuilt.

**drill 2 -- replace the node, confirm Cilium L2 survives it**

```bash
# 5. actually replace the VM (new hardware profile, possibly a different interface
# name -- the whole point is not to assume it matches the old one)
incus delete k3s-agent-3 --force
# ...recreate per S1's recipe, rejoin per S1/S3...
# 6. confirm the new node's interface actually matches the L2 policy -- do NOT
# assume the S2 table is still accurate, re-check it explicitly
ip -br link
kubectl get ciliuml2announcementpolicy default-l2 -o yaml

# 7. loop arping across the WHOLE pool, not just one service -- this is what would
# have caught the original outage immediately instead of it going unnoticed
for ip in <every LoadBalancer IP in the pool>; do
  echo -n "$ip: "; sudo arping -c1 -w1 "$ip" >/dev/null 2>&1 && echo OK || echo FAIL
done
```

> **confirmed live: the exact failure mode from the original outage, fixed**
> Interface stayed `enp5s0` on the rebuilt node (matches the existing `^enp[0-9]+s0$` pattern, no policy update needed this time), and all 6 LoadBalancer IPs in the pool (`.170`-`.175`) answered ARP cleanly after the full node replacement. Before applying the S1 node-rebuild recipe: proactively delete the stale `Node` object and its `<name>.node-password.k3s` secret (same fix documented in S1/S4 for `k3s-agent-1`) rather than waiting to hit the "duplicate hostname" error again -- known issue, apply the known fix up front.

**drill 3 -- relabel and reattach storage on the new node**

```bash
kubectl label node k3s-agent-3 node.longhorn.io/create-default-disk=true
# format/mount the fresh longhorn-data disk at /var/lib/longhorn per S3, then confirm:
kubectl -n longhorn-system get nodes.longhorn.io k3s-agent-3 -o yaml | grep -A10 disks:
```

> **WARNING: live-tested: two more stale-state traps on reattach, both from the node having existed before**
> **If the underlying storage volume survives the VM's deletion** (it does here -- deleting an Incus VM doesn't delete a separately-attached custom volume, only the VM's own root disk) **and gets reattached without reformatting**, its disk UUID stays consistent and Longhorn's new disk entry comes up `Ready` immediately -- no stale-UUID mismatch this time (contrast with `k3s-agent-1` in S4, which WAS reformatted and did hit that mismatch). But two other things still need cleanup: (1) the node comes back with Longhorn scheduling still disabled and an eviction request still set from the pre-drill step -- cancel `evictionRequested` before re-enabling `allowScheduling`, same ordering requirement as everywhere else eviction is used in this runbook; (2) the OLD replica objects for this node (from before it was deleted) persist as orphaned `stopped` records pointing at the now-gone instance-manager -- delete them explicitly (`kubectl -n longhorn-system delete replicas.longhorn.io <stale-replica-name>`) so Longhorn schedules genuinely fresh replicas onto the node's reattached disk instead of leaving dead references behind.
>
> ```bash
> # full sequence, in order
> kubectl -n longhorn-system patch nodes.longhorn.io k3s-agent-3 --type=merge -p '{"spec":{"evictionRequested":false}}'
> kubectl -n longhorn-system patch nodes.longhorn.io k3s-agent-3 --type=merge -p '{"spec":{"allowScheduling":true}}'
> # find and delete any `stopped` replicas still listed against this node:
> kubectl -n longhorn-system get replicas.longhorn.io -o wide | grep k3s-agent-3 | grep stopped
> kubectl -n longhorn-system delete replicas.longhorn.io <stale-replica-name> ...
> ```
> Confirmed live: both affected volumes rebuilt a genuine 3rd replica on the reattached disk within 30 seconds of cleanup, robustness returned to `healthy` for every volume on the cluster.

> **WARNING: why the registry lost data too -- same root cause, second-order symptom**
> This wasn't a separate bug. `registry`'s own PVC sat on Longhorn exactly like every other app's -- when a worker got wiped without its replicas evicted first, *whatever happened to be on that node's Longhorn volume* was lost, and it happened to include every custom-built image ever pushed there. The failure surfaced differently (`ImagePullBackOff` across four unrelated apps, not an obvious storage alert), which is exactly why it went unnoticed for as long as it did -- a wiped data volume and a wiped image cache look identical to Longhorn, only the consumer differs.
> **What this means for the drill:** registry health isn't a separate thing to verify -- it's the same Longhorn eviction discipline from drills 1-3, just with a less obvious blast radius. If drills 1-3 pass cleanly, this should too; if it doesn't, that's a sign the eviction check itself missed something rather than a new failure mode to chase.

**ingress controller -- CPU/memory limits**

> **superseded: Traefik, not ingress-nginx (see S5)**
> This section originally sized `ingress-nginx`, before S5's live discovery that K3s's bundled Traefik was already running and got kept instead. Traefik isn't a standalone Helm release here -- K3s manages it via its own `HelmChartConfig` CRD, so resource limits are set differently:
>
> ```bash
> apiVersion: helm.cattle.io/v1
> kind: HelmChartConfig
> metadata:
>   name: traefik
>   namespace: kube-system
> spec:
>   valuesContent: |-
>     resources:
>       requests:
>         cpu: 100m
>         memory: 128Mi
>       limits:
>         cpu: 500m
>         memory: 256Mi
> ```
> Same figures as the original `ingress-nginx` sizing (shared infrastructure, near-zero current traffic since every app still uses a direct Cilium LoadBalancer IP per S4/S5, headroom for future apps that do route through it). Apply with `kubectl apply -f` against the `kube-system` namespace, then confirm on the actual Traefik pod:
>
> ```bash
> kubectl get pods -n kube-system -l app.kubernetes.io/name=traefik -o jsonpath='{range .items[*]}{.metadata.name}{": "}{.spec.containers[0].resources}{"\n"}{end}'
> ```

**registry -- CPU/memory limits**

| Resource | Request | Limit |
| --- | --- | --- |
| CPU | 100m | 500m |
| Memory | 128Mi | 512Mi |

The registry binary itself streams blobs to/from disk rather than buffering large amounts in memory, so this is a genuinely light service most of the time -- unlike `anvilonix-backups`, there's no known prior incident to size around here, just sensible defaults for a Go service that occasionally has to handle a handful of concurrent layer uploads during a push. Set these explicitly rather than leaving the deployment unbounded; an unbounded registry sharing a node with everything else is exactly the kind of thing that can quietly starve its neighbors during a burst of activity.

```bash
apiVersion: apps/v1
kind: Deployment
metadata:
  name: docker-registry
  namespace: registry
spec:
  template:
    spec:
      containers:
        - name: registry
          resources:
            requests:
              cpu: 100m
              memory: 128Mi
            limits:
              cpu: 500m
              memory: 512Mi
```

**verify these hold up under the drill's own build/push/pull cycle below**

```bash
# confirm what's actually configured, not just what the manifest in git says
kubectl get pod -n registry -o jsonpath='{.items[0].spec.containers[0].resources}'

# watch actual usage during the push/pull test that follows -- same reasoning
# as anvilonix-backups' own check: a single point-in-time look can miss a peak
watch -n5 kubectl top pod -n registry
```

If usage regularly approaches either limit against nothing more than this drill's own lightweight test pushes, that's worth revisiting before real day-to-day traffic (repeated redeploys of the four apps that pull from here) puts sustained load on it.

**registry re-push verification -- the drill's node churn is exactly what broke this last time**

```bash
# 1. confirm the registry itself is still healthy after the drill (its own PVC
# could have been on the drilled node if placement landed there)
kubectl get pods -n registry
kubectl get pvc -n registry

# 2. confirm every app that previously suffered ImagePullBackOff still pulls cleanly --
# don't just check pod status, confirm the image reference actually resolves
for ns in incus-control ansible-incus homepage-bookmarks anvilonix-backups; do
  echo "== $ns =="
  kubectl get pods -n "$ns" -o jsonpath='{range .items[*]}{.status.containerStatuses[*].image}{"\n"}{end}'
done

# 3. the real test: build/push/pull cycle, not just checking existing pods are Running
docker build -t <registry-ip>:5000/drill-test:1 - <<'EOF'
FROM busybox
CMD ["echo", "ok"]
EOF
docker push <registry-ip>:5000/drill-test:1
kubectl run drill-test --rm -it --image=<registry-ip>:5000/drill-test:1 --restart=Never -- echo ok
```

If the push/pull cycle in step 3 fails while step 1 shows the registry pod healthy, that's the exact same class of silent PVC-wipe-without-warning that hit every custom image last time -- treat it as seriously as a failed Longhorn check, not a minor inconvenience.

**registry storage sizing check -- confirm the S5 sizing decision is holding up under real usage**

```bash
# actual usage inside the volume, not just the PVC's requested size
kubectl exec -n registry deployment/docker-registry -- du -sh /var/lib/registry

# Longhorn's own view of the same volume -- confirms actual vs. provisioned,
# and whether it's anywhere near the 20Gi ceiling set in S5
kubectl -n longhorn-system get volumes.longhorn.io -o wide | grep registry
# check the ACTUAL SIZE column against the 20Gi request -- also cross-check
# the drill-test image from step 3 above got cleaned up rather than left to
# accumulate on every future drill run
docker rmi <registry-ip>:5000/drill-test:1 2>/dev/null
# and remove it from the registry itself, not just the local docker cache --
# the registry API's own deletion endpoint, since `docker rmi` alone doesn't
# touch what's actually stored server-side
curl -X DELETE http://<registry-ip>:5000/v2/drill-test/manifests/$(curl -sI \
  -H "Accept: application/vnd.docker.distribution.manifest.v2+json" \
  http://<registry-ip>:5000/v2/drill-test/manifests/1 | grep -i docker-content-digest | tr -d '\r' | cut -d' ' -f2)
```

If actual usage is already climbing toward a meaningful fraction of 20Gi this early (before `anvilonix-backups` has even accumulated much version history), the S5 sizing estimate was optimistic and the PVC should be grown now, while it's a routine resize rather than an emergency one -- and remember each gigabyte here is really three, cluster-wide, per S5's own capacity note.

**incus-control -- CPU/memory limits**

| Resource | Request | Limit |
| --- | --- | --- |
| CPU | 100m | 500m |
| Memory | 256Mi | 512Mi |

A Node.js dashboard polling multiple Incus servers, with a live WebSocket-driven UI and (if configured) Jarvis AI calls -- heavier baseline than `registry`'s simple blob-streaming, but nowhere near `anvilonix-backups`' export/upload workload, so it doesn't need that app's 1Gi headroom. No known prior incident specifically involves this app's own resource limits (its history in this migration was trust/cert and Cloudflare 502 issues, not OOM), so these are sensible defaults set deliberately from the start rather than a fix for something that already broke.

```bash
apiVersion: apps/v1
kind: Deployment
metadata:
  name: incus-control
  namespace: incus-control
spec:
  template:
    spec:
      containers:
        - name: app
          resources:
            requests:
              cpu: 100m
              memory: 256Mi
            limits:
              cpu: 500m
              memory: 512Mi
```

**verify -- confirm applied, watch live during normal drill activity**

```bash
# confirm what's actually configured, not just what the manifest in git says
kubectl get pod -n incus-control -o jsonpath='{.items[0].spec.containers[0].resources}'

# watch actual usage while it's actively polling the cluster through the drill
# (it dashboards the very node replacement happening in drills 1-3, so there's
# real state to poll and render, not an idle baseline)
watch -n5 kubectl top pod -n incus-control
```

If memory climbs steadily rather than settling (a slow leak across the polling loop) or CPU sits pinned at the limit throughout the drill rather than just spiking briefly, that's worth a closer look at the polling interval/WebSocket handling before trusting this app to run unattended for weeks at a time.

**ansible-incus -- CPU/memory limits**

| Resource | Request | Limit |
| --- | --- | --- |
| CPU | 100m | 750m |
| Memory | 256Mi | 768Mi |

This one's genuinely different from the other three: idle most of the time like `incus-control`, but an actual playbook run shells out to `ansible-playbook` itself -- a separate Python process per run, potentially spawning further SSH connections per managed host -- layered on top of the Node.js app's own footprint. Higher limits than `incus-control` on both dimensions to give that spike room, rather than sizing only for the idle baseline the way a quick glance at the running pod would suggest.

```bash
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ansible-incus
  namespace: ansible-incus
spec:
  template:
    spec:
      containers:
        - name: app
          resources:
            requests:
              cpu: 100m
              memory: 256Mi
            limits:
              cpu: 750m
              memory: 768Mi
```

**verify -- the idle baseline and an actual playbook run are two different tests**

```bash
# 1. confirm what's actually configured
kubectl get pod -n ansible-incus -o jsonpath='{.items[0].spec.containers[0].resources}'

# 2. idle baseline -- should sit well under both limits with nothing running
kubectl top pod -n ansible-incus

# 3. the real test: trigger one real (harmless, e.g. a ping/facts-gathering)
# playbook run against a throwaway target, and watch usage DURING it -- the
# idle number above proves nothing about whether the limits hold under an
# actual ansible-playbook subprocess spike
watch -n2 kubectl top pod -n ansible-incus
# trigger the run from the app's own UI/API against a disposable target while
# this is running
```

If a single playbook run against one throwaway host already pushes close to either limit, that's a real problem waiting for the day someone runs a playbook against the whole fleet at once rather than a single target -- worth sizing for that reality now rather than discovering it under real, wider-blast-radius use.

**homepage-bookmarks -- CPU/memory limits**

| Resource | Request | Limit |
| --- | --- | --- |
| CPU | 50m | 250m |
| Memory | 128Mi | 256Mi |

The lightest of the four -- a straightforward CRUD app with no subprocess spawning, no cluster polling, no export/upload workload. This is exactly why S5 picked it as the first real pipeline test: low-risk enough that even a sizing mistake here wouldn't threaten anything the other three depend on. No spike behavior to size around, unlike `ansible-incus`'s playbook runs or `anvilonix-backups`' backups -- steady-state usage should look about the same whether idle or under normal use.

```bash
apiVersion: apps/v1
kind: Deployment
metadata:
  name: homepage-bookmarks
  namespace: homepage-bookmarks
spec:
  template:
    spec:
      containers:
        - name: app
          resources:
            requests:
              cpu: 50m
              memory: 128Mi
            limits:
              cpu: 250m
              memory: 256Mi
```

**verify -- simplest of the four checks, matching the app itself**

```bash
# confirm applied
kubectl get pod -n homepage-bookmarks -o jsonpath='{.items[0].spec.containers[0].resources}'

# usage should look roughly the same at rest and under a basic CRUD operation
# (add/remove a bookmark) -- no meaningful spike expected either way
kubectl top pod -n homepage-bookmarks
```

If this one somehow shows real pressure against either limit, that's a stronger signal than it would be for any of the other three -- there's no legitimate spike explanation here the way there is for a backup export or a playbook run, so it would point at something genuinely wrong rather than expected burst behavior.

**fleet-agent verification -- check whether it was actually scheduled on the drilled node**

```bash
# 1. was fleet-agent even on k3s-agent-3 before the drill? No nodeSelector was
# set for it in S4, so it could have landed on any of the 6 nodes -- including
# the one just replaced. Check the CURRENT pod's node, not where it used to be
kubectl -n cattle-fleet-system get pods -l app=fleet-agent -o wide

# 2. if it's now on k3s-agent-3 (the new one) or was rescheduled elsewhere during
# the drill, confirm it actually reconnected -- same check as S4, repeated here
# because a node replacement is exactly the kind of event that could silently
# break this connection without affecting cattle-cluster-agent at all
kubectl -n cattle-fleet-system logs -l app=fleet-agent --tail=50
kubectl -n fleet-local get clusters.fleet.cattle.io local -o jsonpath='{.status.display}' | jq .
# expect readyBundles matching bundles again, same as the original S4 check
```

This is worth checking specifically rather than assuming "Rancher looked fine in S4, so it's still fine now" -- the whole premise of this drill is that a node event can break things that look unrelated to storage or networking on the surface, and fleet-agent's single replica with no pinned node placement makes it a plausible candidate.

- [x] Pre-drill snapshots taken: Incus VM snapshot, K3s etcd snapshot, and a plain-text baseline of nodes/pods/volumes. Bare Longhorn snapshots skipped in favor of a direct registry-catalog diff (see callout above)
- [x] Incus and etcd restore paths tested on a throwaway clone -- both confirmed working (see callout above for why the Longhorn snapshot restore test was replaced)
- [x] Replica spread confirmed across 3 distinct nodes for both real volumes (registry, homepage-bookmarks) before drill 1
- [x] Drill 1: confirmed live -- on a 3-agent cluster eviction can't pre-build a rebuild target, so the real proof is data surviving the node's removal on the 2 remaining replicas (see callout above); registry's catalog and `homepage-bookmarks`' HTTP response both confirmed byte/functionally identical post-drill
- [x] Drill 2: node rebuilt fresh, interface stayed `enp5s0` (still matches the L2 policy's regex, no edit needed)
- [x] Drill 2: all 6 LoadBalancer IPs in the pool (`.170`-`.175`) answered ARP cleanly after the full node replacement
- [x] Drill 3: new node's default disk registered `Ready`, both volumes rebuilt a genuine 3rd replica and returned to `healthy` (see callout above for the stale-replica-record cleanup this required)
- [x] Registry CPU/memory limits applied in its `k8s/registry/deployment.yaml` from the start (100m/500m CPU, 128Mi/512Mi memory)
- [x] Registry survived the drill: image catalog confirmed unchanged, `homepage-bookmarks:v1` still present and pullable
- [x] homepage-bookmarks CPU/memory limits applied in its own deployment manifest from the start (50m/250m CPU, 64Mi/128Mi memory)
- [x] `fleet-agent`/Fleet confirmed healthy post-drill, `readyBundles: 1/1` -- checked fresh, not assumed from S4's earlier pass

> **GATE MET:** the full node replacement drill (eviction attempt -> forced removal -> rebuild -> rejoin -> storage reattach) caused zero data loss and zero LoadBalancer outage, confirmed live end-to-end on real workloads (registry, homepage-bookmarks)

> **not applicable this rebuild: `incus-control`, `ansible-incus`, Drill 4 (`anvilonix-backups`)**
> *(Update 2026-10-07: `anvilonix-backups` and `incus-control` have since been migrated -- see the S5 update -- so any of these items that apply to them are now live, not hypothetical.)* All three items below assumed apps that, per S5's live findings, were deliberately deferred and stayed on Docker Compose rather than migrated (no K8s manifests existed for any of them, and writing fresh ones for every app wasn't in scope for this pass -- see S5). Kept here as reference for if/when they're migrated in a future session, not as open items for this rebuild:

### Drill 4 -- anvilonix-backups dry run (not run this rebuild -- see callout above)

*This exact app hit three real failures in its old-cluster life: OOM-killed at an under-provisioned 512Mi limit, its Longhorn volumes lost to the replica-eviction gap, and its registry-pulled image gone missing. Confirm none of those recur, against a throwaway test instance -- not production data.*

> **WARNING: size the disposable test instance to actually mean something**
> A trivially tiny throwaway container (a few MB of rootfs) passing every check here proves almost nothing about the memory-usage check added below -- the original OOM happened against real production-sized instances, not something disposable-small. "Disposable" should describe that the instance and its data don't matter if lost, not that its size is unrepresentatively small.
> **Use something closer to a real workload's footprint:** spin up a throwaway container/VM with a non-trivial disk (a few GB, not a bare Alpine image) -- a fresh `images:ubuntu/24.04` container with some real files written into it is enough, cheap to create and delete, but large enough that the export/upload path actually has real work to do rather than completing near-instantly on a handful of megabytes.

> **rollback path for this drill specifically**
> The node-level drills above are covered by the pre-drill snapshots already taken. This drill touches this one app's own config/state instead (its S3 target, re-entered credentials, a real triggered backup) -- a narrower, cheaper snapshot of just its own two volumes is enough, and worth taking given this app's specific history.
>
> ```bash
> # snapshot both of anvilonix-backups' own volumes before running the dry run
> kubectl -n longhorn-system get volumes.longhorn.io | grep anvilonix
> kubectl -n longhorn-system create -f - <<'EOF'
> apiVersion: longhorn.io/v1beta2
> kind: Snapshot
> metadata:
>   name: pre-drill4-anvilonix-state
>   namespace: longhorn-system
> spec:
>   volume: <anvilonix-backups-state volume name>
> EOF
> # repeat for the -storage volume
> # also capture its current config as plain YAML -- cheaper to diff than
> # restoring a whole volume if only a setting got fat-fingered during re-entry
> kubectl exec -n anvilonix-backups deployment/anvilonix-backups -- cat /app/data/sources.json > /tmp/pre-drill4-sources.json
> kubectl exec -n anvilonix-backups deployment/anvilonix-backups -- cat /app/data/backups.json > /tmp/pre-drill4-backups.json
> ```
> **Rollback, if the dry run goes wrong:** restore both volumes from their `pre-drill4-*` snapshots via the Longhorn UI (create a new PVC from the snapshot, repoint the deployment at it), or at minimum diff the current `sources.json`/`backups.json` against the captured copies to see exactly what changed before deciding whether a full volume restore is even necessary.

> **WARNING: test this rollback path too, same reasoning as the node-level snapshots above**
> Taking these two snapshots proves nothing on its own -- the generic pre-drill snapshots earlier in this section were explicitly restore-tested before trusting them, and these deserve the same treatment rather than being assumed to work by association.
>
> ```bash
> # create a throwaway PVC from the -state snapshot and confirm the data
> # it contains actually matches what was really running -- not just that
> # the Snapshot object reports ready
> kubectl -n longhorn-system get snapshots.longhorn.io pre-drill4-anvilonix-state -o wide
> 
> # via the Longhorn UI: create a new volume from that snapshot, mount it into
> # a throwaway pod, and confirm its users.json/sources.json/backups.json match
> # what was actually captured moments ago -- then delete the test volume/pod
> kubectl run drill4-restore-test --rm -it --image=busybox:1.36 --restart=Never \
>   --overrides='{"spec":{"containers":[{"name":"drill4-restore-test","image":"busybox:1.36","command":["cat","/data/sources.json"],"volumeMounts":[{"name":"test","mountPath":"/data"}]}],"volumes":[{"name":"test","persistentVolumeClaim":{"claimName":"<restored-test-pvc-name>"}}]}}' -- true
> # compare its output against /tmp/pre-drill4-sources.json byte-for-byte
> ```
> If the restored data doesn't match, the snapshot mechanism itself is broken for this app's volumes specifically -- worth knowing now, not after the dry run below has already run and something needs undoing.

```bash
# 1. confirm the pod's actual memory limit isn't a stale/reverted 512Mi --
# the manifest in git should already say 1Gi (see the original migration's fix),
# but confirm what's actually running, not just what the file says
kubectl get pod -n anvilonix-backups -o jsonpath='{.items[0].spec.containers[0].resources}'

# 2. confirm both PVCs are Bound and their Longhorn volumes are healthy,
# not just "created" (the old cluster's silent failure mode)
kubectl get pvc -n anvilonix-backups
kubectl -n longhorn-system get volumes.longhorn.io | grep anvilonix

# 3. confirm the S3 target actually connects -- use the app's own "Test"
# button/API, don't assume the stored credentials survived the move correctly
kubectl logs -n anvilonix-backups deployment/anvilonix-backups --tail=20

# 4. trigger ONE backup against a disposable test instance/container, not
# anything that matters, and watch it actually complete server-side
# (a "failed to fetch" in the browser after ~2 minutes was misleading last
# time -- the backup itself had succeeded; confirm via the run record, not
# just the UI's immediate response)
kubectl exec -it -n anvilonix-backups deployment/anvilonix-backups -- cat /app/data/backups.json
```

> **step 5 -- confirm the SCHEDULE actually fires, not just that a manual backup works**
> S5 recreated the schedule, but a manually-triggered "back up now" and a scheduled run go through genuinely different code paths (the scheduler's own polling logic, not the same request/response cycle step 4 just exercised). A schedule that saves cleanly in the UI but silently never fires -- wrong timezone assumption, a stuck poller, a cron expression that parses but never matches -- would look identical to a working one until the day a real backup was actually needed and wasn't there.
>
> ```bash
> # set the disposable test instance's schedule to fire a couple minutes out,
> # as a one-time test -- not the real cadence intended for production use
> # (reset it to the real schedule afterward)
> kubectl exec -it -n anvilonix-backups deployment/anvilonix-backups -- cat /app/data/backups.json | jq .schedules
> 
> # wait past the scheduled time, then confirm a NEW run appeared on its own --
> # nobody clicked "back up now" for this one
> kubectl exec -it -n anvilonix-backups deployment/anvilonix-backups -- cat /app/data/backups.json | jq '.runs | length'
> # compare the count against before the wait -- it should have grown by exactly
> # one, with a timestamp matching the scheduled time, not whenever this command ran
> ```
> Once confirmed, reset the schedule to its real intended cadence -- the near-term test time was only ever meant to prove the mechanism fires, not to become the actual production schedule.

> **WARNING: watch actual memory AND CPU usage live during the scheduled run, not just the static limits**
> Step 1 confirmed the pod's *configured* limit is 1Gi, not the old 512Mi -- but that only proves the setting is right, not that real usage stays comfortably under it. The scheduler's own trigger path is a genuinely different code path from the manual one already exercised in step 4, and it's worth watching live rather than assuming it behaves identically.
>
> ```bash
> # poll BOTH memory and CPU continuously through the scheduled window from step 5,
> # not a single snapshot before/after -- the peak during the actual export/
> # upload is what matters, and a single point-in-time check can miss it entirely
> watch -n5 kubectl top pod -n anvilonix-backups
> # watch for the %MEMORY figure approaching the 1Gi limit at any point during
> # the run, not just whether the pod survived -- a run that completes but
> # peaks at 950Mi is one bigger test instance away from a repeat OOM
> # CPU has a different failure mode than memory: a pod can't be OOM-killed for
> # exceeding its CPU limit the way it can for memory -- it just gets throttled
> # silently, which manifests as a backup that takes far longer than expected
> # rather than a crash. Watch CPU against the 1000m limit set alongside the
> # memory fix, and separately time how long the scheduled backup actually took
> date; # note the time the schedule fires
> # ...then again once the new run appears in backups.json (already checked above)
> # -- a run that's throttled at the CPU limit for its whole duration will take
> # noticeably longer than the same-sized backup triggered manually in step 4
> ```
> If usage climbs uncomfortably close to either limit even against a small disposable test instance, that's a real signal the resource fix from the original migration was sized for *that* incident specifically, not headroom in general -- worth revisiting before this app ever backs up anything larger. Sustained CPU throttling that goes unnoticed here would surface later as backups that quietly take longer and longer as real production instances grow, not as an outright failure.

> **CPU throttle threshold -- a real number, not "watch and eyeball it"**
> `kubectl top` shows instantaneous usage, not whether the container actually got throttled -- a pod can spike to 100% of its CPU limit constantly and never be throttled, or hit a much lower peak and still get throttled repeatedly, depending on burst patterns within each scheduling period. The cgroup's own `cpu.stat` is the authoritative source, and pass/fail needs an actual number, not a vibe.
>
> ```bash
> # read the container's cgroup CPU stats immediately before the scheduled run fires
> kubectl exec -n anvilonix-backups deployment/anvilonix-backups -- cat /sys/fs/cgroup/cpu.stat > /tmp/cpu-stat-before.txt
> 
> # ...then again immediately after the run completes (new entry confirmed in
> # backups.json per the schedule-fire check above)
> kubectl exec -n anvilonix-backups deployment/anvilonix-backups -- cat /sys/fs/cgroup/cpu.stat > /tmp/cpu-stat-after.txt
> 
> # compute the deltas
> diff /tmp/cpu-stat-before.txt /tmp/cpu-stat-after.txt
> ```
> Exceeding any one of these three doesn't necessarily mean the run failed -- it means the 1000m CPU limit is worth revisiting before this app handles anything larger than the disposable test instance, the same way an uncomfortably-high memory peak would.

- [ ] Disposable test instance sized with a real, non-trivial footprint (a few GB, not a bare minimal image) -- small enough to be truly disposable, large enough for the memory/timing checks below to mean something
- [ ] Both of anvilonix-backups' own volumes snapshotted, plus `sources.json`/`backups.json` captured, before starting the dry run
- [ ] Drill 4's own snapshot restore path actually tested -- a volume created from the `pre-drill4-anvilonix-state` snapshot matches the captured `sources.json` byte-for-byte, not just assumed to work
- [ ] Memory limit confirmed at the fixed value (1Gi), not silently reverted to the old 512Mi that OOM-killed it
- [ ] Both PVCs Bound with healthy Longhorn volumes, not just present
- [ ] S3 target test succeeds against the real endpoint, using freshly re-entered credentials
- [ ] One test backup against a disposable instance completes and shows up in `backups.json`'s run history, confirmed server-side rather than trusted from the browser alone
- [ ] The recreated schedule confirmed to fire *on its own* at least once (a real new run appearing without a manual trigger), then reset to its intended production cadence
- [ ] Memory usage watched live (not just the static limit) through the scheduled run's actual export/upload -- peak usage stays comfortably under 1Gi, not just "didn't OOM this time"
- [ ] CPU throttle check against the defined thresholds: `nr_throttled/nr_periods` < 5%, `throttled_time` < 10% of run duration, scheduled-run duration within 25% of step 4's manual baseline

> **GATE:** a real backup of a disposable test instance completes end-to-end with no OOM, no volume fault, and a recorded run -- and the schedule itself is proven to actually fire -- only then is this app trusted with anything that matters

**cleanup -- only after the gate above actually passes**

```bash
# remove the drill's own Longhorn snapshots -- they're insurance for the
# dry run itself, not meant to linger as permanent retention
kubectl -n longhorn-system delete snapshots.longhorn.io pre-drill4-anvilonix-state
kubectl -n longhorn-system delete snapshots.longhorn.io pre-drill4-anvilonix-storage

# remove the captured config diffs and the disposable test instance/backup
# used to trigger the dry run -- nothing here is meant to be kept long-term
rm /tmp/pre-drill4-sources.json /tmp/pre-drill4-backups.json
# then, on the Incus source: delete whatever disposable instance drill 4
# actually used, e.g.:
incus delete drill-test-instance --force

# the test BACKUP itself also needs removing -- it's a real object sitting in
# the incus-backups bucket on Garage, not just local state. Use anvilonix-backups'
# own delete action (not poking at Garage directly) so its backups.json run
# history and the actual S3 object are removed together, in sync
# (Delete button next to the drill-4 backup in its UI, or its DELETE API route)
# then confirm it's actually gone from both places, not just one:
kubectl exec -n anvilonix-backups deployment/anvilonix-backups -- cat /app/data/backups.json | grep -c drill
# expect: 0
```

**If the gate didn't pass:** keep everything above instead -- the snapshots and captured JSON are exactly what a real investigation into the failure would need, and deleting them to tidy up before understanding what went wrong just reproduces the original incident's own worst habit (working destructively before the cause was understood).

- [ ] Drill 4's snapshots, captured files, disposable Incus instance, and the test backup itself (both from Garage and `backups.json`) all cleaned up, but only after the gate passed -- kept intact if it didn't

### S7: Post-validation: Longhorn capacity expansion

*Grow each agent's Longhorn volume from 100GiB to 200GiB for more schedulable headroom, done after S6 passed rather than during initial provisioning.*

> **WARNING: live-tested: `incus-lab02` had the *same* fragile loopback-backed "local" pool as `incus-lab04` did in S4 -- caught proactively this time, before it caused an incident**
> Checking free space on each agent's host before expanding revealed `incus-lab02` (backing `k3s-agent-3`) had only 47.8GiB free on a `local` pool that turned out to be the identical `/var/lib/incus/disks/local.img` loopback-file setup that caused S4's near-miss -- just not yet full enough to have failed. A real 476GiB disk (`sda`) was sitting unused on that host, labeled as a leftover `tank` ZFS member from the same decommissioned Ceph/Talos-era infrastructure as S0's cleanup on `incus-lab04` (confirmed safe to wipe). **Worth checking every host's "local" pool backing type during any future rebuild's S0, not just the one that already failed once.**

> **WARNING: live-tested: the disk refused to be claimed by any tool, even with force flags -- a host reboot was required**
> `wipefs`, `blockdev --rereadpt`, `zpool labelclear -f`, and `zpool create -f` all failed with "busy"/"in use" on the reclaimed disk, despite `lsof`, `fuser`, `mount`, `swapon`, `dmsetup`, `udevadm`, and `mdadm --examine` all showing nothing holding it -- likely a stale kernel-level ZFS device reference left over from an earlier `zpool import` scan that detected the disk as an "ACTIVE" (if stale) member of the old `tank` pool. `dd`-zeroing the label regions directly worked around the tool-level locks and confirmed the on-disk labels were gone (`blkid` returned nothing), but the kernel's own claim on the device persisted regardless. **A full host reboot was the only thing that cleared it** -- required carefully stopping both VMs on that host first (one of which, `k3s-server-2`, is an etcd member) and restarting them afterward.

> **WARNING: live-tested: a host reboot can flip a VM's internal disk device letters, silently breaking any fstab entry that isn't UUID-based**
> After the reboot, `k3s-agent-3`'s `sda`/`sdb` assignment swapped (same class of issue S1 already flagged for fresh builds, but this is the first time it recurred on an *existing* VM across a host-level reboot, not just a rebuild). Its `/etc/fstab` still referenced the old device letter (`/dev/sdb`), so the Longhorn mount failed at boot -- and because `local-fs.target` blocks on a failed mandatory mount, **the entire rest of the boot sequence hung, including networking** (`NetworkManager` itself never started, not just `k3s-agent`). The node showed no IP and `k3s-agent.service` sat `inactive (dead)`, never even attempting to start, which looks like a much deeper problem than "wrong fstab line" until `systemctl --failed` is checked directly.
> Fixed by switching the fstab entry to the filesystem's own `UUID` (stable across device-letter reassignment) rather than a raw `/dev/sdX` path:
>
> ```bash
> # diagnose: is the boot actually hung on a failed mandatory mount?
> systemctl --failed
> 
> # fix: UUID-based fstab entry instead of a device letter
> blkid /dev/sdX   # find the real UUID first
> sed -i 's#/dev/sdX /var/lib/longhorn#UUID=<uuid> /var/lib/longhorn#' /etc/fstab
> systemctl daemon-reload && mount -a
> systemctl restart NetworkManager k3s-agent
> ```
> **Every existing node's `/etc/fstab` should use `UUID=` for the Longhorn mount, not `/dev/sdX`** -- this class of bug will recur on any future host reboot for any node still using a raw device path. Worth an audit-and-fix pass across all 6 nodes, not just the one that happened to hit it this time.

**the actual expansion, once the above was resolved**

```bash
# live resize at the Incus/ZFS layer -- worked with the VMs running, no stop needed
incus storage volume set local k3s-agent-1-longhorn size=200GiB
incus storage volume set local k3s-agent-2-longhorn size=200GiB
incus storage volume set local k3s-agent-3-longhorn size=200GiB

# the guest kernel picked up the new block device size automatically (no rescan
# needed) -- only the filesystem itself needed growing, done online while mounted
resize2fs /dev/<longhorn-device>   # run on each of the 3 agents
```

Confirmed live: all 3 nodes report ~196GiB max capacity each post-expansion (up from ~97GiB), bringing total cluster-wide schedulable Longhorn capacity from ~292GiB to roughly **~586GiB**. Both real volumes on the cluster stayed `healthy` throughout every step of this section's recovery work.

- [x] `incus-lab02`'s loopback-backed pool migrated to real disk, same procedure as S4's `incus-lab04` incident
- [x] All 3 agents' Longhorn volumes grown to 200GiB, filesystem resized online, Longhorn confirmed reporting the new capacity
- [x] Cluster-wide health reconfirmed after the host reboot and all recovery steps: all 6 nodes `Ready`, zero unhealthy pods, both volumes `healthy`
- [x] Audited all 6 nodes' `/etc/fstab`: root/boot already used `LABEL=` (stable); found `k3s-agent-1` and `k3s-agent-2`'s Longhorn mounts still on raw `/dev/sdX` (`k3s-agent-3` was already fixed), converted both to `UUID=`, remounted and confirmed working

> **GATE MET:** ~586GiB schedulable Longhorn capacity confirmed across all 3 agents, cluster fully healthy

### S8: Post-rebuild fleet audit (fstab UUID re-check, Rancher UI, Incus-level storage)

*A follow-up pass after S7 closed, re-verifying the fstab fix held and chasing down an unrelated storage warning surfaced by a new fleet monitoring feature -- no cluster changes required by this section, confirmation and one piece of orphaned-data cleanup only.*

- [x] Re-audited all 6 nodes' `/etc/fstab` end-to-end: `k3s-server-1/2/3` carry no dedicated Longhorn disk (expected, no fstab entry needed -- their only Longhorn-related mounts are runtime CSI volume mounts under `/var/lib/kubelet`, managed by Kubernetes itself); `k3s-agent-1/2/3` each confirmed `UUID=`-based, *and* confirmed actually mounted (`/dev/sda` or `/dev/sdb`, ext4, ~197GiB, low usage) -- S7's fix held, no silent mount failures on any node

> **Rancher UI "Fleet Agent Disconnected" -- confirmed cosmetic, not a real backend problem**
> Surfaced after a round of pod restarts correlating with a host reboot. Checked both of Rancher's separate status objects directly: the `fleet.cattle.io` `Cluster` (namespace `fleet-local`) reported `readyBundles: "1/1"` with every condition `True`; the `management.cattle.io` `Cluster` reported `Ready: True`, `Connected: True`. Rancher's own pod logs showed no fleet-related errors, just routine informer startup. A UI refresh cleared the stale badge. **Lesson:** this specific badge is known to lag a real reconnect after Rancher pod restarts -- check both Cluster CRDs' actual conditions before treating it as an incident.

> **WARNING: `incus-lab02`'s `longhorn` Incus storage pool member silently lost its backing zpool -- caught only because a new per-server monitoring feature started surfacing it**
> `incus-control`'s fleet monitoring snapshot (`lib/liveMonitoring.js`) began reporting `incus-lab02/longhorn: storage usage unavailable`. Investigation found `incusd` had been retrying `zpool import tank` every minute and failing (`cannot import 'tank': no such pool available`) -- the zpool backing this host's member of the clustered `longhorn` storage pool was simply gone, not just unmounted. `zpool import` (no args) found nothing importable anywhere on the host; the only ZFS-labeled device present (`sda1`) belonged to the already-imported `local` pool, unrelated.
>
> Per-member inspection (`incus storage show longhorn --target <host>`) revealed each of the 4 Incus hosts independently configures its own backing location for the same cluster-facing `longhorn` pool name -- this is normal for a non-shared storage driver (ZFS is not in Incus's shared-backend list, unlike Ceph/LINSTOR/TrueNAS), so a broken `tank` on one host does not imply the others are affected:
>
> | Host | ZFS source | Status |
> | --- | --- | --- |
> | `incus-lab01` | `local/incus-longhorn` (nested in the `local` pool) | `Created` -- healthy |
> | `incus-lab02` | `tank/incus-longhorn` | `Unavailable` -- `tank` missing, no spare disk on this host to rebuild it |
> | `incus-lab03` | `tank/incus-longhorn` | `Created` -- healthy, its own separate `tank` is intact |
> | `incus-lab04` | `longhorn/incus-longhorn` | `Created` -- healthy, hosts the real `anvilonix-storage` custom volume |
>
> The only volumes ever registered against `incus-lab02`'s copy were `talos-worker-2-new-longhorn` and `talos-worker-3-new-longhorn` (both `USED BY: 0`) -- orphaned leftovers from the Talos/Omni cluster decommissioned 2026-09-21, never cleaned up when that cluster's storage was torn down. Confirmed via `incus list --all-projects -c n,s,b` that no instance on this host (or anywhere) currently uses the `longhorn` pool there. **Before touching anything**, confirmed `anvilonix-storage` (the one live, in-use volume anywhere in this pool, `USED BY: 1`) lives entirely on `incus-lab04` and is mounted into the real `docker-host` instance -- completely unaffected by `incus-lab02`'s broken member.
>
> ```bash
> # safe: only removes metadata for two already-dead (USED BY: 0) volumes
> # whose underlying zfs dataset no longer exists -- no real data at risk
> incus storage volume delete longhorn talos-worker-2-new-longhorn --target incus-lab02
> incus storage volume delete longhorn talos-worker-3-new-longhorn --target incus-lab02
> ```
>
> **Deliberately left as-is:** `incus-lab02` has no spare physical disk to rebuild `tank` on (both real drives are already claimed by its `local` pool), and nothing on that host needs `longhorn` storage. The monitoring warning will persist -- intentionally, now accurately reflecting a known, inert condition rather than masking stale orphaned data. Full remediation would mean either adding a disk to `incus-lab02`, or removing it as a pool member entirely; the latter was not attempted this session, pending confirmation of safe member-removal syntax that cannot cascade to the live `longhorn` pool data on `incus-lab04`.

- [x] Confirmed `anvilonix-storage` (the one live volume in the `longhorn` pool anywhere in the cluster) is unaffected, mounted into `docker-host` on `incus-lab04`
- [x] Deleted the two orphaned, zero-usage Talos-era custom volumes on `incus-lab02`'s broken pool member
- [ ] Optional follow-up, not required: give `incus-lab02` a real disk to rebuild `tank`, or remove it as a `longhorn` pool member, if full fleet-wide storage consistency is ever wanted

> **Gap found: the documented patch procedure's own reboot check doesn't work out of the box**
> S1's ongoing patching policy (line 345) calls `needs-restarting -r || reboot`, but `needs-restarting` ships in `dnf-utils` (the Rocky/RHEL successor to `yum-utils`), which isn't part of this image and wasn't installed anywhere during provisioning. Running the documented patch procedure as written would have failed at that step on all 6 nodes.
>
> ```bash
> # installed on all 6 nodes -- tooling only, no packages updated, no reboot
> dnf install -y dnf-utils
> ```
>
> All 6 nodes audited for pending OS patches: `dnf-automatic` confirmed still disabled everywhere (policy holding); 16 packages pending on every node; 29 security advisories on 5 nodes, 35 on `k3s-server-1` -- diffed and confirmed the extra 6 are just one additional kernel point release plus two unrelated packages (`expat`, `gawk`) not yet showing as available on the other nodes, ordinary repo-metadata timing rather than real drift. Running kernel matches the latest *installed* kernel on every node, and `needs-restarting -r` (now that it's installed) confirms no reboot is currently needed anywhere -- none of the pending updates have actually been applied yet, so a patch pass (per S1's eviction-then-patch procedure) is still outstanding whenever it's next scheduled.

- [x] `needs-restarting` (via `dnf-utils`) installed on all 6 nodes so S1's documented patch procedure's reboot check actually works
- [x] Audited pending OS patches on all 6 nodes: `dnf-automatic` disabled everywhere, 16 packages / 29-35 security advisories pending per node, no reboot currently required

> **GATE MET:** fstab fix confirmed holding across all 6 nodes with no silent mount failures; Rancher UI issue confirmed cosmetic; orphaned Talos-era storage identified and safely cleaned up with zero risk to live data; patch-check tooling gap fixed and current patch posture confirmed on all 6 nodes (patching itself still outstanding)

### S9: First real patch pass -- all 6 nodes, security updates applied

*Executes S1's documented eviction-then-patch procedure for real, one node at a time, against the pending updates S8 only audited.*

Servers (`k3s-server-1/2/3`) carry no dedicated Longhorn disk, so their Longhorn eviction request always resolved immediately (confirmed zero replicas each time) -- real risk there was etcd quorum, not data. All three patched and rebooted cleanly: `dnf update -y`, `needs-restarting -r` confirmed reboot required (kernel + systemd) on every one, reboot, rejoined healthy, etcd quorum intact throughout (`kubectl get --raw='/readyz?verbose'` checked clean before and after each).

> **Lesson: run post-reboot verification commands from a *different*, already-stable node, not the one that just rebooted**
> On `k3s-server-3`, the post-reboot Longhorn re-enable patch failed twice with admission-webhook timeouts (`context deadline exceeded`) when run through that node's own just-restarted local apiserver -- its own Cilium/pod-routing path was still settling. The identical command succeeded immediately when run through `k3s-server-1` (stable, untouched) instead. Adopted for the rest of the run: always execute cordon/drain/uncordon/Longhorn-patch commands against a node that isn't the one currently being patched.

> **also worth noting: a transient, self-resolved apiserver restart on `k3s-server-1`, uncorrelated with anything we did**
> Mid-run, `k3s-server-1`'s own local `kubectl` started refusing connections (`dial tcp 127.0.0.1:6443: connect: connection refused`). Checked from `k3s-server-2`: the cluster was completely unaffected the whole time (all 6 nodes stayed `Ready`, etcd stayed healthy), and `k3s-server-1`'s `k3s.service` showed it had simply restarted itself ~1 minute earlier and was already back up. Not chased further since it never affected cluster health -- but it's why we were already routing commands through other nodes by the time the real problems started.

Agents (`k3s-agent-1/2/3`) each carry 2 of the 6 total Longhorn replicas (one per volume, 3-replica default). **Structural finding:** with only 3 agents and a 3-replica default, every agent's replicas are already spread across all 3 -- there is no 4th node for Longhorn's eviction mechanism to relocate to, so `evictionRequested` can never complete for any agent, ever, under this topology. Confirmed this is fine for a reboot (disk stays intact, unlike the original Talos/Longhorn incident which was about node *wipe*): volumes correctly dropped to `degraded` (2/3 replicas) while each agent was down and automatically resynced to `healthy` within a couple minutes of that agent rejoining with scheduling re-enabled, every time, no manual intervention needed. Explicit sign-off obtained before proceeding given this deviates from a literal reading of "wait for eviction."

> **WARNING: live-tested, `k3s-agent-3` only -- real kernel-selection bug, `GRUB_DEFAULT=saved` was never set, and a stale BLS entry with a mismatched machine-ID made it worse**
> After patching, `k3s-agent-3` kept booting the *old* kernel no matter what -- through a confirmed grub2-reboot by index, by exact BLS entry ID, after an outright forced reboot, after a clean synced reboot. Root cause, found by reading the actual compiled `grub.cfg`: `/etc/default/grub` never had `GRUB_DEFAULT=saved`, so the standard template's fallback (`GRUB_DEFAULT=0`, GRUB's own built-in default when unset) was compiled in literally as `set default="0"` -- meaning `grubby --set-default`/`saved_entry` had **never actually been wired up on this image**, not something the patch broke. This almost certainly affects every node built from the same template and just hadn't been noticed before now.
>
> Compounding it: the old kernel's BLS entry (`/boot/loader/entries/e662012b...-5.14.0-687.46.1....conf`) had a machine-ID prefix that didn't match this VM's actual, current `/etc/machine-id` -- a leftover from before cloud-init's first-boot machine-id regeneration, never cleaned up. With two entries present and the default-resolution already broken, this was extra ambiguity on top of an already-broken mechanism.
>
> ```bash
> # 1. fix the actual root cause, permanently, for all future kernel updates
> echo "GRUB_DEFAULT=saved" >> /etc/default/grub
> grub2-mkconfig -o /boot/grub2/grub.cfg   # NOT the EFI path directly -- it refuses ("will overwrite the GRUB wrapper")
>
> # 2. the EFI-side config (/boot/efi/EFI/rocky/grub.cfg) is what firmware actually
> # boots from, and is a SEPARATE file grub2-mkconfig won't touch directly --
> # diff first to confirm the only differences are the fix itself, then sync it over
> diff /boot/grub2/grub.cfg /boot/efi/EFI/rocky/grub.cfg
> cp /boot/grub2/grub.cfg /boot/efi/EFI/rocky/grub.cfg
>
> # 3. remove the stale, machine-ID-mismatched old entry entirely -- with only one
> # (correct) entry left, there's nothing left for a broken default to pick wrongly
> grubby --remove-kernel=/boot/vmlinuz-<old-version>
>
> sync
> reboot
> ```
> **Check `GRUB_DEFAULT=saved` is actually present in `/etc/default/grub` on every node as a standing item in any future rebuild's S1/S0** -- this was silently broken on all 6 from day one; it simply never surfaced until a kernel update needed it.
>
> Separately and apparently unrelated: this same node's `reboot` command (plain, non-forced) silently no-op'd multiple times with no error -- `incus list` still showed it `RUNNING` with an unchanged `uptime -s` afterward. `reboot -f` reliably triggered a real reboot every time it was tried instead (confirmed by the expected vsock disconnect from `incus exec`). Not root-caused -- flagged here in case it recurs on this or other nodes.

- [x] All 6 nodes patched: 16 pending packages applied, new kernel (`5.14.0-687.53.1.el9_8.x86_64`) confirmed running on every node
- [x] etcd quorum held throughout all 3 server patches; verified via `/readyz?verbose` before and after each
- [x] Both real Longhorn volumes resynced to `healthy` after every agent reboot, no data loss
- [x] `k3s-agent-3`'s `GRUB_DEFAULT=saved` gap fixed and verified

> **GATE MET:** all 6 nodes running the latest patched kernel and packages, cluster fully healthy, zero data loss.

**Follow-up (2026-10-02): audited and fixed the same gap on the other 5 nodes proactively, before it could surface there too.** Confirmed identically missing `GRUB_DEFAULT` and the exact same stale, shared, machine-ID-mismatched old-kernel BLS entry (`e662012bb43841fb9f7cbac77126c350-...`) on all 5 -- conclusively a template-wide artifact baked in before cloud-init gave each clone its own machine-id, not something specific to `k3s-agent-3`. Applied the identical fix to `k3s-server-1/2/3` and `k3s-agent-1/2`: added `GRUB_DEFAULT=saved`, regenerated `/boot/grub2/grub.cfg`, synced it over the separate EFI-side `/boot/efi/EFI/rocky/grub.cfg` (which `grub2-mkconfig` refuses to write directly), and removed the stale old-kernel entry so only each node's correct, current-machine-id-matching entry remains. No reboot required -- all 6 nodes were already running the correct kernel from S9's patch pass; this only secures that the *next* kernel update actually takes effect everywhere, instead of silently repeating `k3s-agent-3`'s failure mode.

- [x] `GRUB_DEFAULT=saved` fixed and verified on all remaining 5 nodes, same method as `k3s-agent-3`
- [x] Stale shared old-kernel BLS entry removed from all 5, confirmed only the correct entry remains on each

> **GATE MET (full fleet):** all 6 nodes now have a working `saved_entry`/default-kernel mechanism going into their next patch cycle -- this class of silent kernel-pinning failure should not recur on any of them.

### S10: incus-lab01 hardware failure -- LAN API access lost cluster-wide, plus a stray registry-trust gap

*Incident response, 2026-10-05. The Incus host-cluster failure itself (incus-lab01, hardware) and the resulting migration/recovery -- removing it from the cluster, confirming `k3s-server-1` and other workloads survived -- were handled in a separate session. This section covers what was found and fixed afterward, from this session, once normal work resumed and `incus-control` started reporting `ECONNREFUSED`.*

> **WARNING: removing the cluster's leader/primary host silently took LAN API
> access down for every remaining member, not just the one that failed**
> `incus-lab01` (`192.168.1.136:8443`) had been this cluster's de facto
> primary client-facing address the entire time this runbook's work was
> done -- every `incus` CLI command, every registered Incus source
> (`anvilonix-backups`'/`incus-control`'s own `sources.json`), all of it
> pointed there. Once it failed and was cleanly removed from the cluster
> (`incus cluster list` no longer showed it at all, not even as an offline
> member), **none of the three remaining members (`incus-lab02/03/04`) had a
> LAN-reachable `core.https_address` configured** -- `incus cluster list`
> showed all three only at their internal cluster-network addresses
> (`10.10.10.2/3/6:8443`), and `ss -tlnp` on `incus-lab02` confirmed `incusd`
> was listening *only* there, nothing on its own LAN IP
> (`192.168.1.214:8443`). This wasn't a per-host misconfiguration -- it's
> that the LAN-facing address had only ever lived on the one host that just
> died, and nothing had been set up to take over that role.
>
> Symptom: `incus-control`'s UI reported `Error: cannot reach Incus server:
> connect ECONNREFUSED 192.168.1.214:8443` -- note this is `incus-lab02`'s
> *own* LAN address, which `incus-control`'s registered source had
> apparently already been repointed at (by the other session's recovery
> work) in anticipation of `incus-lab02` taking over, but nothing had
> actually configured `incus-lab02` to listen there yet.
>
> ```bash
> # diagnose: does this member listen on its own LAN address at all?
> incus config get core.https_address   # was: 10.10.10.2:8443 (internal only)
> ss -tlnp | grep 8443                  # confirmed: only the internal address
>
> # fix: add the LAN address as a second listen address (doesn't replace
> # the internal one -- incusd ends up listening on both)
> incus config set core.https_address 192.168.1.214:8443
>
> # verify: now listening on both, and actually answering over the LAN
> ss -tlnp | grep 8443
> curl -sk https://192.168.1.214:8443/1.0
> ```
> The server's own TLS certificate never changed (same underlying cluster
> identity, just a newly-added listen address), so no re-trust step was
> needed anywhere once this was set -- `incus-control` reconnected
> immediately using its already-stored fingerprint.
>
> **Also found, unrelated but discovered while chasing this:** hostname
> resolution for `incus-lab03`/`incus-lab04` from `incus-lab02` was broken
> (`ssh: Could not resolve hostname`) -- likely DNS/hosts fallout from
> `incus-lab01`'s removal (it may have been the DNS source for those
> short names). Not yet root-caused or fixed -- flagged here as an open
> item, worked around this session by running checks locally on whichever
> host was reachable rather than hopping via short hostnames.

> **WARNING: live-tested -- a K3s node can silently lose its registry-trust
> config independent of any of the above, caught only because a pod happened
> to reschedule onto it**
> While redeploying `anvilonix-monitoring` (routine cleanup, separate from
> the incident above), a new pod scheduled onto `k3s-agent-3` failed with
> `ImagePullBackOff`: `http: server gave HTTP response to HTTPS client`.
> `k3s-agent-3`'s `/etc/rancher/k3s/registries.yaml` -- the insecure-registry
> trust config every node needs for the in-cluster registry, first
> documented as a gotcha back in S5 -- **didn't exist on this node at all**,
> while the other 5 nodes all had it correctly. Not connected to the
> incus-lab01 incident as far as could be determined; possibly just never
> applied to this specific node, or lost at some point without anyone
> noticing until a pod happened to land there.
>
> ```bash
> # diagnose: compare against a known-good node
> incus exec k3s-agent-3 -- cat /etc/rancher/k3s/registries.yaml   # missing entirely
> incus exec k3s-agent-2 -- cat /etc/rancher/k3s/registries.yaml   # present, correct
>
> # fix: same procedure as S5 originally documented
> incus exec k3s-agent-3 -- mkdir -p /etc/rancher/k3s
> incus exec k3s-agent-3 -- bash -c 'cat > /etc/rancher/k3s/registries.yaml <<YAML
> mirrors:
>   "192.168.1.174:5000":
>     endpoint:
>       - "http://192.168.1.174:5000"
> configs:
>   "192.168.1.174:5000":
>     tls:
>       insecure_skip_verify: true
> YAML'
> incus exec k3s-agent-3 -- systemctl restart k3s-agent
> ```
> **Worth a periodic fleet-wide check** (`for n in k3s-server-1 ... ; do incus
> exec $n -- cat /etc/rancher/k3s/registries.yaml; done`) rather than only
> discovering this reactively when a pod happens to reschedule onto the
> affected node -- a silent, node-specific gap like this can sit unnoticed
> indefinitely if nothing ever gets rescheduled there.

Also cleaned up as part of this incident: `anvilonix-monitoring`'s
`host-agents.json`/`HOST_AGENT_TOKEN_INCUS_LAB01` entry, which pointed at
the now-removed `incus-lab01` (`192.168.1.136:9108`) -- removed via a
committed manifest change (`k8s/anvilonix-monitoring/configmap.yaml` +
`deployment.yaml`) rather than left to quietly report `hostCollector:
unavailable` for a host that no longer exists.

- [x] `incus-lab02`'s `core.https_address` set to its own LAN IP, confirmed
      listening and reachable over the LAN
- [x] `incus-control` confirmed reconnected using its existing stored
      fingerprint, no re-trust needed
- [x] `k3s-agent-3`'s missing registry-trust config found and fixed, matching
      the other 5 nodes
- [x] `anvilonix-monitoring`'s dead `incus-lab01` host-agent entry removed

**Follow-up (2026-10-05, same day): root-caused and fixed the hostname
resolution gap.** Not DNS at all, and nothing was actually "lost" -- `/etc/hosts`
on `incus-lab03`/`incus-lab04` already had correct, complete static entries
for all 4 original cluster hosts (including each other and `incus-lab02`,
confirmed identical on both). **Only `incus-lab02` itself was missing
them** -- its own `/etc/hosts` had nothing beyond its own self-referencing
line, which was true independent of anything to do with `incus-lab01`'s
failure (`incus-lab02`'s own systemd-resolved stub has no search domain
configured either -- `search .` -- so an unqualified hostname query always
had nowhere else to resolve from). Likely explanation: `incus-lab02` was
provisioned or joined to the cluster through a different path than
`incus-lab03`/`04`, which look like they were set up together by whatever
originally wrote their matching static `/etc/hosts` blocks.

```bash
# on incus-lab02 only -- lab03/04 already had the right entries
cat >> /etc/hosts <<HOSTS
192.168.1.214   incus-lab02
192.168.1.140   incus-lab03
192.168.1.16    incus-lab04
HOSTS
```
Deliberately left `incus-lab01` out rather than copying it forward -- that
host no longer exists, and the still-dangling entries for it on
`incus-lab03`/`04` are themselves a small, harmless cleanup item for
later, not reproduced here.

- [x] Root-caused: `incus-lab02` alone was missing static `/etc/hosts`
      entries for its siblings; `incus-lab03`/`incus-lab04` already had them
- [x] Fixed on `incus-lab02`; `getent hosts` and `ssh root@incus-lab03`/
      `incus-lab04` by plain hostname both confirmed working afterward
- [x] Stale `incus-lab01` entry removed from `incus-lab03`/`incus-lab04`'s
      own `/etc/hosts` too -- all 3 remaining hosts now have identical,
      fully-cleaned-up entries for each other

**Follow-up (2026-10-05, same day): decided and fixed the redundancy
question above.** A single LAN-reachable member is a single point of
failure by construction -- Incus forwards most cluster operations
internally so one address suffices for normal use, but if that one host
dies (exactly what just happened with `incus-lab01`), LAN API access goes
down cluster-wide even though the rest of the cluster stays healthy. Given
the fix costs nothing (the API is already running; this just adds a second
listen address) and directly prevents a repeat of this same incident,
`core.https_address` was set on both remaining members too, via SSH by IP
(hostname resolution to these two still broken, see above):

```bash
ssh root@192.168.1.140 "incus config set core.https_address 192.168.1.140:8443"   # incus-lab03
ssh root@192.168.1.16  "incus config set core.https_address 192.168.1.16:8443"    # incus-lab04
```

All three remaining members (`incus-lab02` `.214`, `incus-lab03` `.140`,
`incus-lab04` `.16`) now listen on both their internal cluster address and
their own LAN address, each independently verified reachable
(`curl -sk https://<ip>:8443/1.0` -> `200`). Losing any single one of the
three no longer takes down LAN API access for the rest.

- [x] `incus-lab03`'s `core.https_address` set to its own LAN IP, confirmed
      listening and reachable over the LAN
- [x] `incus-lab04`'s `core.https_address` set to its own LAN IP, confirmed
      listening and reachable over the LAN
- [x] Decided: all LAN-reachable members, not just one -- redundancy chosen
      over "it works today," specifically because the single-LAN-address
      setup is what turned this incident into a full outage rather than a
      graceful failover

> **GATE MET (full fleet):** LAN API access to the Incus cluster restored and
> now redundant across all 3 remaining members (not just one), `incus-control`
> confirmed reconnected without a re-trust step, the independently-discovered
> `k3s-agent-3` registry-trust gap fixed, hostname resolution between all 3
> remaining hosts confirmed working both ways with every stale `incus-lab01`
> reference cleaned up, and the whole fleet re-verified clean.

**Follow-up (2026-10-05, same day): `anvilonix-backups` lost its registered
Incus source too, separately from everything above.** Its own `sources.json`
was found holding `{"sources":{}}` -- `users.json` and `backups.json` in the
same PVC were both intact with their original/expected timestamps, which
ruled out a Longhorn/volume-level data-loss event (that would have hit all
three files, not one). Read `lib/sourceStore.js` directly to understand the
real mechanism rather than guessing: its `read()` only catches `ENOENT` and
falls back to an empty default (`{schemaVersion:1, sources:{}}`); any
subsequent `add()`/`update()`/`remove()` call then writes that merged state
straight back to disk. **This is a real, latent risk worth knowing about**
-- if the PVC/file genuinely goes briefly missing (not corrupted, just
transiently absent, plausible during any future cluster disruption) at the
exact moment any mutating call lands, it silently wins over whatever was
really on disk. This session's actual case was simpler and not a bug,
though: the old source (still pointing at the now-dead `incus-lab01`,
`192.168.1.136:8443`) had already been deleted via the app's own normal
`DELETE /api/sources/:id` -- confirmed by checking what calls
`sourceStore.remove()` (only that one route) versus `.update()` (nothing in
the codebase calls it at all) -- and deleting the *only* existing source
naturally leaves `{}` behind. Not a bug surfacing; a half-finished manual
fix.

Re-registered via `POST /api/sources` (same client cert/key already sitting
unencrypted in the pod's own `/app/data/anvilonix-client.crt`/`.key` --
reused rather than regenerated, run entirely as a local script so neither
the admin password nor the key material ever left the user's own terminal),
pointed at `incus-lab02`'s new LAN address
(`https://192.168.1.214:8443`). **Confirmed the re-registered source's
pinned fingerprint is byte-identical to the original one pinned against the
now-dead `incus-lab01`** -- this cluster presents one shared server
certificate identity across every member, not a separate one per host,
which is also the reason `incus-control` reconnected to `incus-lab02`
earlier in this same incident without needing any new trust step either.

- [x] Root-caused: not data loss, a normal (if incomplete) manual fix --
      the old dead-host source was deleted and never re-added
- [x] Re-registered against `incus-lab02`'s LAN address, confirmed live via
      a real authenticated `/api/status` call showing the new source
- [x] Confirmed the server certificate identity is shared cluster-wide, not
      per-member -- explains why no re-trust step was needed here or for
      `incus-control` earlier
- [ ] Not fixed, flagged only: `sourceStore.js`'s (and likely every sibling
      store's) `read()`-returns-empty-on-`ENOENT` fallback is a latent
      silent-data-loss risk under the right kind of transient storage
      hiccup -- worth hardening (e.g. refuse to write back a freshly-empty
      store unless the caller is specifically adding the very first record)
      in a future pass, not attempted as part of incident response

> **GATE MET:** `anvilonix-backups` fully reconnected to the surviving
> cluster, confirmed via real authenticated API traffic, not just a saved
> record. One latent risk (the empty-on-`ENOENT` fallback pattern) flagged
> for a future hardening pass rather than fixed under incident-response
> pressure. Nothing else left open from this incident.
