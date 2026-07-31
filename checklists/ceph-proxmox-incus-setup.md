# Ceph (Proxmox) → Incus shared storage — setup runbook

Goal: stand up a Ceph cluster on the **3 physical Proxmox hosts** (`pveceph`) and wire the
**Incus cluster** (Incus-Master, Incus-Test01, Incus-Test02) to it as rbd clients, so
instances (esp. VMs) live on shared storage and **live-migrate without copying disks**.

Topology: 3 physical Proxmox hosts (78/78/126 GiB RAM), 10 spare SSDs
(4×240G, 5×512G, 1×500G). `size=3` (one replica per host) → ~1.2 TB usable.

> ⚠ **OSD creation WIPES the target disk.** Only point OSD create at the *spare* SSDs,
> never the Proxmox OS disk or anything in use. Double-check device names with `lsblk`.

---

## Step 0 — Proxmox cluster (skip if already clustered)
Ceph via `pveceph` runs on a Proxmox cluster. If the 3 hosts aren't clustered yet:
```bash
# on host1
pvecm create homelab
# on host2 and host3
pvecm add <host1-ip>
pvecm status        # confirm 3 members, quorate
```

## Step 1 — Install Ceph on all 3 hosts
Proxmox UI: Datacenter → each node → **Ceph → Install** (pick a supported release, e.g. squid/reef, no-subscription repo). Or CLI on each host:
```bash
pveceph install --repository no-subscription
```

## Step 2 — Initialize Ceph (on host1 only)
Set the Ceph public network to your LAN (a dedicated/10GbE net is better if you have one):
```bash
pveceph init --network 192.168.1.0/24
```

## Step 3 — Monitors + managers (quorum)
Create a **mon on each host** (3 = quorum) and mgrs (2+ for HA):
```bash
# on each host:
pveceph mon create
pveceph mgr create        # at least on 2 hosts
ceph -s                   # HEALTH_OK-ish; 3 mons, mgr active
```

## Step 4 — Add the SSD OSDs (destructive)
On each host, create an OSD per spare SSD (this wipes each disk). Verify names first:
```bash
lsblk                     # identify the spare SSDs (NOT the OS disk)
pveceph osd create /dev/sdX     # repeat per spare SSD on that host
```
Distribute per the balance table (A: 2×512+1×240, B: 2×512+1×240, C: 1×512+1×500+2×240).
```bash
ceph osd tree             # confirm OSDs up/in, grouped under each host
```

## Step 5 — Create the RBD pool for Incus
```bash
pveceph pool create incus --size 3 --min_size 2 --pg_autoscale_mode on
# (no need to --add_storages; Incus consumes the pool directly, not Proxmox storage)
ceph osd pool ls          # 'incus' present
```

## Step 6 — Ceph client user + distribute config to the Incus nodes
Create a scoped client key for Incus (better than reusing client.admin):
```bash
# on a Proxmox host:
ceph auth get-or-create client.incus \
  mon 'profile rbd' \
  osd 'profile rbd pool=incus' \
  mgr 'profile rbd pool=incus'
# print it to copy:
ceph auth get client.incus
```
On **each Incus node** (Incus-Master, Incus-Test01, Incus-Test02):
```bash
apt install -y ceph-common
mkdir -p /etc/ceph
# copy from a Proxmox host:
#   /etc/ceph/ceph.conf                        -> /etc/ceph/ceph.conf
#   the client.incus key                        -> /etc/ceph/ceph.client.incus.keyring
# verify connectivity from the Incus node:
ceph -s --id incus        # should report the cluster health
rbd ls -p incus --id incus   # empty list = access OK
```
`ceph.conf` carries the mon addresses; the Incus nodes must be able to reach the mons
(and OSDs) over the network.

## Step 7 — Create the Incus ceph pool (via the panel)
Panel → Resources → **Storage → New** → driver **ceph**:
- `ceph.cluster_name` = `ceph`
- `ceph.osd.pool_name` = `incus`
- `ceph.user.name` = `incus`
- (no per-member rows — ceph is cluster-wide)

Incus creates the pool cluster-wide, reading `/etc/ceph/ceph.conf` +
`/etc/ceph/ceph.client.incus.keyring` on each node.

## Step 8 — Use it / verify live migration
- Launch or **move** a VM onto the `ceph` pool (existing VMs on the btrfs pool don't move
  automatically — move or recreate them on ceph to benefit).
- Live-migrate a running VM to another member: with shared ceph storage there's **no disk
  stream** (the NBD failure we hit before), so it should be fast and reliable.
  Note: VM **live** migration still needs `migration.stateful=true` on the VM (already set
  on `ubuntu-noble-default-01`); ceph removes the *storage* copy, not the stateful reqt.

## Notes / gotchas
- Network is the usual homelab bottleneck: Ceph replication on 1GbE works for testing but
  caps throughput and rebalance speed; 10GbE (or a dedicated cluster network) is much better.
- Keep pool usage under ~85% (Ceph nearfull warning); usable ≈ smallest host's OSD capacity.
- Adding OSDs later is safe/live (`pveceph osd create …`) — Ceph rebalances automatically.
- Don't put a RAID array under OSDs; give Ceph raw disks (it does its own redundancy).
