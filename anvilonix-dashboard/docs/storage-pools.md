# Native storage pool creation and growth — 2026-10-22

Infrastructure → Resources → **Create storage pool**, and a pool's detail → **Grow pool**, review a change for five minutes, then require exact pool-name confirmation. The review is bound to the administrator session and the connection endpoint/fingerprint; the executed values come from the review, not the browser. A durable operation ID prevents duplicate submission, and operations on one pool are serialized in Dashboard.

Scope is deliberately narrow:
- Standalone servers only. Clustered servers need per-member pool settings and stay in Control.
- Drivers `dir`, `btrfs`, `zfs`, `lvm`. A block-device or dataset `source` is never accepted, because creating on one formats it. Loop-file pools take an optional size (at least 1GiB); `dir` takes none. NFS and Ceph stay in Control.
- Growth is for btrfs/zfs/lvm loop-file pools reporting `Created`. The new size must be larger than the current one (Incus cannot shrink). Dashboard re-reads the pool immediately before writing and rejects the operation if the size changed since review. The existing description is passed through because Control's update would otherwise blank it.
- Nothing is attached to profiles or instances; host free space is not checked, so verify it before growing.

Dashboard calls Control's existing admin-only `storage-pools` create/update routes. No new credentials or Control changes. Uncertain results become needs-attention and are never replayed. See `lib/storagePools.js` and `test/storage-pools.test.js`.
