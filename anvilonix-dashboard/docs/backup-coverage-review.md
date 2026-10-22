# Reviewed manual backup coverage — 2026-10-12

Protection → Back up now opens a coverage/destination form and then a read-only review. Full coverage is the default selection; snapshot history is included by default. The operator may explicitly choose system disk only, current instance without snapshots, and local or local plus an existing S3/SFTP destination. This does not edit schedules or prune retention.

## Actual Incus inclusion rules

Incus 7.4 exports attached custom disks only when their expanded disk device has a true `dependent` flag and `root_only` is false. This is verified in `internal/server/instance/drivers/driver_common.go` (`ForEachDependentDiskType`, lines 1801–1813), `internal/server/storage/backend.go` (`GenerateInstanceBackupConfig`, lines 7277–7301), and `cmd/incusd/backup.go`. The `dependent` API extension documents the behavior. A pool/source attachment alone does not make a disk part of the archive. An earlier scope investigation stopped short of this filter; its implication that every attached custom disk would be included was incorrect.

The planner requires the advertised `dependent` extension when attached custom disks exist. It lists each disk with its actual inclusion/exclusion. Full coverage is blocked if any attached custom disk is not dependent; the app never silently marks a production disk dependent. System-only requires a separate acknowledgment when attached data is excluded. Unknown host-mounted disk paths require a separate protection plan.

The live `k3s-agent-2` disk has **no dependent flag**. Its 200 GiB Longhorn disk is excluded by Incus. Full coverage is therefore unavailable; this is not a completed full-node/data backup. An explicitly selected system-only archive bounds the 40 GiB root at 45 GiB, excluding Longhorn data. Local storage has about 55.5 GiB free. If the 200 GiB disk were intentionally included, the combined configured limits would imply a 265 GiB archive bound, plus reserves. Do not change its dependency lifecycle as a shortcut; agree a Longhorn/application-aware data protection and recovery plan first.

## Capacity and admission

The bound is the sum of known included disk limits and historical snapshot disk limits, plus 10% and 1 GiB. It deliberately does not use compressed-size guesses or current sparse allocation as an upper bound. Stateful snapshots and unknown historical limits block review; the operator can explicitly exclude snapshot history. Unbounded root/custom volumes require a configured limit or separate reviewed protection plan. No automatic quota edits occur.

Local storage must hold this bound plus max(2 GiB, 5% total). The member must have a configured dedicated staging volume; its pool free space and any volume quota/known usage must hold the same bound plus 2 GiB. Off-site capacity is not preflighted; a failed additional copy preserves the local archive and reports the off-site failure separately.

Apply requires current Dashboard administrator identity, scoped single-use `backup-management` SSO proof, a persisted Backups operator/admin role, exact source endpoint/certificate binding, exact instance name, and unchanged review revision. The revision binds instance UUID/member/devices, disk limits, snapshot metadata, source identity, scope and staging binding. Request IDs deduplicate atomically and remain recorded after run-history trimming. Interrupted jobs are not replayed.

The serial export queue repeats source binding, coverage and capacity checks after waiting and again after resource checks. Capacity/source changes defer before export/lease. Existing headroom/load guards and uncertain-outcome leases remain active. These checks do not impose per-export CPU, memory or I/O limits or prove application consistency.

Automated recovery refuses archives with attached data references and required destination profiles that attach data disks. A separate isolated dependency recovery design is needed; a recovered copy must not reconnect to production Longhorn storage.

## Validation and release

296 Backups tests and 62 Dashboard tests pass. Tests cover capacity bounds, snapshot limits, stateful snapshots, version/capability checks, dependent flags, stale reviews, changed source bindings, queued rechecks, role/SSO/source-pin checks, explicit partial-data acknowledgment, concurrent retries, real Incus request flags, and recovery dependency blocks.

A stopped disposable 2 GiB container on lab04 was created with recorded UUID ownership. One reviewed full/current-instance local backup succeeded: run `94c0e069-4f43-49cd-ad1d-5d141290d898`, archive `backup-20261012-192657`, 199,817,015 bytes (~191 MiB), 38 seconds. Three resource samples: zero pressure flags and zero metrics gaps. Archive metadata was readable. The owned container and single verified test archive were removed; run/diagnostic audit remains. Fleet/storage returned to 16 instances and 11 archives, no active/queued export or blocked lease. This canary had no attached data disks; no live K3S export or full dependent-disk recovery was tested.

Browser inspection confirmed both the blocked full review and the explicit Longhorn-exclusion checkbox/name confirmation. Final planner correction was verified against production's read-only review API.

Final immutable images, `coverage-review-20261012-r3`:
- Backups: `sha256:c6f4de612d6d6d418e741fb437d398e69d0cf0e53bbedab2dd6d10720de1a03c`
- Dashboard: `sha256:9cf563c5cf117ef9866152a061cdb8f0ef2c6275ef3c58a8bb443acbd6cc514b`

Images are isolated derivatives of the preceding production images; unrelated dirty checkout files and secrets were not included. Backups persists its image through the existing Argo CD image override (JSON test/replace). Dashboard's deployment and local kustomization pin the final image. Other GitOps/SSO settings are preserved. The seven missing-source schedules remain unchanged and require deliberate repair.

Rollback only while export/recovery engines are idle: Backups `volume-scope-20261012-r1`, digest `sha256:1d9ed240692e32c7283fb6d609f4c04c57499dcbe2d6e887896da7ec774cea2c`; Dashboard `host-collectors-20261012-r1`, digest `sha256:7def94c5daca55aec23102b836bea530ae928ee00c6fb4fcb0e06dd867b33284`. Preserve data, request audit and secret settings. Do not roll back around an uncertain export lease.

Version-matched sources:
- https://github.com/lxc/incus/blob/v7.4.0/internal/server/instance/drivers/driver_common.go
- https://github.com/lxc/incus/blob/v7.4.0/internal/server/storage/backend.go
- https://github.com/lxc/incus/blob/v7.4.0/doc/api-extensions.md#dependent
- https://github.com/lxc/incus/blob/v7.4.0/cmd/incusd/backup.go
