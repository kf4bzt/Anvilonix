# NFS → Incus shared storage — setup runbook

Goal: export an NFS share from a host on the network and mount it on every **Incus
cluster** member (Incus-Master, Incus-Test01, Incus-Test02) at the same local path, then
create a shared storage pool in Incus Control pointing at that mount — an alternative to
Ceph for hosts where Ceph's hardware/network requirements aren't a good fit. This gives
shared storage for live migration the same way Ceph does, via a different transport.

> Incus has **no native NFS driver**. Under the hood this is Incus's `dir` driver pointed
> at a directory that happens to be an NFS mount — Incus itself has no idea NFS is
> involved. Anvilonix's storage-pool form offers "nfs" as a friendlier, pre-filled option
> for this exact setup, but the pool Incus actually creates and reports back is a plain
> `dir` pool. Mounting the export on each host is **your job, done before creating the
> pool** — Anvilonix only talks to the Incus API, it does not run mount commands on any
> host.

---

## Step 0 — Decide where the NFS server lives

Any Linux host reachable from all 3 Incus members works: a dedicated NAS, a Proxmox host
(separate from Ceph, or on the same hosts if you're not also running Ceph), or any spare
machine with disk to spare. This runbook assumes a plain Linux NFS server; adjust for
TrueNAS/Synology/etc. UI equivalents if that's what you're using.

## Step 1 — Install and configure the NFS server

On the NFS server host:
```bash
apt install -y nfs-kernel-server
mkdir -p /srv/nfs/incus
chown nobody:nogroup /srv/nfs/incus
```
Add an export in `/etc/exports` — restrict to the Incus nodes' subnet, not `*`:
```
/srv/nfs/incus  192.168.1.0/24(rw,sync,no_subtree_check,no_root_squash)
```
> `no_root_squash` is needed because Incus manages instance storage as root. Only export
> to a trusted subnet when using it — this is a meaningful trust boundary, not a default
> to leave on for an untrusted network.

Apply and verify:
```bash
exportfs -ra
exportfs -v          # confirm the export is listed
showmount -e localhost
```

## Step 2 — Mount the export on every Incus node

On **each** Incus node (Incus-Master, Incus-Test01, Incus-Test02), at the **same local
path** on every node (Incus's per-member `source` field supports different paths per
member if you truly need that, but same-path-everywhere is simpler and matches how the
Ceph pool is uniform across members):
```bash
apt install -y nfs-common
mkdir -p /mnt/nfs-incus
mount -t nfs <nfs-server-ip>:/srv/nfs/incus /mnt/nfs-incus
```
Make it persistent (survives reboot) — add to `/etc/fstab` on each node:
```
<nfs-server-ip>:/srv/nfs/incus  /mnt/nfs-incus  nfs  defaults,_netdev  0  0
```
Verify from each node:
```bash
mount | grep nfs-incus     # confirms it's actually mounted, not just an empty local dir
touch /mnt/nfs-incus/test-$(hostname) && ls /mnt/nfs-incus   # write test, visible cross-node
```
The write-test file should be visible from every node once mounted everywhere — that's
the actual "shared storage" property Incus needs. Remove the test files after confirming.

## Step 3 — Create the Incus pool (via the panel)

Panel → Resources → **Storage → New** → driver **nfs**:
- **Source (host path)**: `/mnt/nfs-incus` (the local mountpoint from Step 2 — the SAME
  path on every member, unless you deliberately mounted at different paths per node, in
  which case use the per-member rows)
- No other fields are required for a basic NFS-backed pool.

Anvilonix sends this to Incus as a `dir` pool with that source — Incus mounts nothing
itself, it just uses whatever's already mounted at that path on each host.

## Step 4 — Use it / verify

- Launch or **move** a VM/container onto the new pool.
- Live-migrate a running instance to another member: since every member sees the same
  underlying NFS-backed directory, this should avoid a full disk copy the same way the
  Ceph pool does.

## Notes / gotchas

- **NFS locking and stale file handles** are the classic NFS failure modes — if a VM's
  disk file becomes inaccessible after a network blip or server restart, check
  `dmesg`/`journalctl` on the Incus node for "stale file handle" before assuming an
  Incus/Anvilonix bug.
- **The NFS server is a single point of failure** for every pool built on it, unlike
  Ceph's replicated OSDs — if you care about that, put the NFS server on redundant
  storage (RAID) at minimum, or consider HA-NFS if it matters enough.
- **VM disk I/O on NFS is file-based**, not block-device-based like Ceph RBD — typically
  fine for light workloads, but expect it to feel different (usually slower for
  random I/O) under heavy load, especially on 1GbE.
- Once created, Incus reports this pool's driver as plain `dir` — Anvilonix's "nfs" label
  is a creation-time convenience only; editing the pool later will correctly show it as
  `dir`, since that's what it actually is.
