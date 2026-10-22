# Backup resource safeguards — 2026-10-12

Dashboard 0.11.0. Backups exports share one bounded in-process FIFO across standalone manual, Control/Dashboard trigger and scheduled paths. Single-replica Recreate deployment remains required; this is not a distributed worker queue. Docker shares serialization/storage checks but has no Incus host preflight.

One export at a time; 60 seconds after an export finishes before the next. Up to 20 admitted export requests (including an active one). Local archive production is serialized; subsequent remote uploads/retention can overlap another export. Other tools and Incus's own jobs remain outside the queue.

Immediately before an Incus export: read instance location; query /1.0/resources?target=member; require numeric valid memory/load/CPU metrics; require total-used memory headroom >= max(2 GiB,15% total); require Average1Min / CPU threads <=0.8; recheck placement. Headroom is NOT Linux MemAvailable; load is NOT CPU utilization. Backup volume statfs requires >= max(2 GiB,5% total) available bytes. This is a reserve check, not proof of sufficient space for a particular archive, and does not check Incus's staging filesystem.

Unavailable or overloaded hosts defer without export. Scheduled deferrals retry after 15 minutes with a fresh check; manual deferrals require a new request. Queued/running rows remain visible; interrupted rows project needs-review after restart. Queued tasks do not replay after restart. Preflight does not cap CPU, memory or I/O during an individual export. Compression remains gzip for recovery-reader compatibility; no host configuration is changed.

A persisted lease is written before dispatch and cleared only after successful local export completion. A dispatch/export/storage error retains the lease and reports needs-review; later exports defer. Restart never expires this lock. Operator inspection of Incus operations and the source host is required before any explicit lock clearance; there is deliberately no automatic unlock or retry of an uncertain export. Recovery admission and export lease admission exclude one another atomically. Existing historical interrupted jobs do not acquire leases retroactively.

Protection displays safeguard state, queue count, and sanitized deferral reasons. Standalone polling waits for both queued and running. Manual remote labels now say Local + destination.

Validation: 265 Backups tests and 58 Dashboard tests passed (323 total), plus standalone UI regression after polling adjustment. Live read-only metrics passed on incus-lab02/03/04; backup filesystem ~57.5 GiB free at preflight. No real export was launched to test this release; host lockup causality and individual-export behavior remain unverified. Schedules are unchanged: 7 existing policies reference a removed source and still require explicit repair.

Release images:
- Backups backup-safety-20261012-r1: sha256:1effd91f154a9982952f7f04c43e8d3ab9225b284156519e05f7e353a1620a42
- Dashboard backup-safety-20261012-r1: sha256:f0fe970b63ea203859248459376990bc2d126054555ca827dd60f7c174c0e372

Rollback baseline:
- Backups recovery-review-20261012-r1: sha256:f9bde18fe4e7e1a64c0c56a3b6effcfbedb598ed4ccc018287b9d28cbca025c2
- Dashboard recovery-review-20261012-r2: sha256:612980e715eb61b0dbd763eafe65eb78ca21bb710591b49174571a6838ade83e

Check queued/running jobs and durable export lease before any restart or rollback. Old images do not enforce new leases; never roll back around an unresolved export lock. Preserve data volumes and existing SSO/secret patches.

## Dependent-volume update

The deployed volume-scope-20261012-r1 release now defers instances with attached custom storage before export. Incus 7.4 includes dependent volumes by default; root-disk size alone cannot bound the archive. See [the scope correction and deployment validation](backup-dependent-volume-safeguard.md) for current behavior, test results and limitations.

## Reviewed manual coverage update

Protection now offers explicit coverage and snapshot choices with capacity review and queued revalidation. Incus includes only custom disks marked dependent; the lab04 Longhorn disk is not marked dependent and remains excluded. Full coverage cannot be claimed for it. See [reviewed coverage behavior and validation](backup-coverage-review.md). Legacy/scheduled paths retain the conservative attached-custom-disk deferral.
