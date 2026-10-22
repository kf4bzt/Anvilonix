# Backup diagnostics — 2026-10-12

Dashboard 0.12.0. Protection > Recent backup runs > Diagnostics reads a persisted per-run phase timeline and host samples through the existing read-only Backups integration. The authenticated drawer refreshes every 15 seconds while a run is queued/running. Historical runs explicitly lack evidence; nothing is backfilled or fabricated.

Phases cover queued, cooldown, preflight, Incus export/compression, local download, attempted source cleanup, local stored archive, attempted/completed/failed off-site copy, and final run result. Existing safe export leases, cooldown, resource preflight, remote-copy behavior and schedule policy stay in force.

Sampling starts after the host preflight and runs through export/local download at a nominal 15-second interval. A sampler never overlaps itself. It checks that the instance remains on the observed host and queries that member's pinned Incus resources. Metrics are estimated memory headroom (total-used) and one-minute system load / total CPU threads. The same 15%/2 GiB and 0.8 load-per-thread thresholds produce recorded pressure warnings. Failed requests create unavailable samples; this does not prove host failure. Instance movement produces a gap rather than samples attributed to the wrong host. No raw upstream errors, credentials or full guest configuration are persisted. Slow requests can stretch intervals; brief spikes may be missed.

There is no new host agent. Disk latency, instantaneous CPU utilization, Linux MemAvailable and PSI are unavailable. Samples stop before off-site copy, whose phases remain recorded. Warnings do not automatically cancel or retry exports. This feature does not diagnose causality or cap resource use during a single export.

Detailed sidecars live beside the backup store under backups.json.diagnostics/<run-id>.json, in its existing data volume. Each retains at most 64 phase events and 120 samples (first 10 + latest 110); whole-run counts/minimum headroom/maximum load remain in a small summary. Details follow the engine's 500-run retention and are removed when their run is evicted. Routine /api/status returns summaries only; samples are fetched on demand with the existing read-only status token. Records lost to interruption are labeled incomplete by the existing engine-start projection. Diagnostic persistence is best effort and never changes a successfully completed export or remote copy into a failure. Sidecar and summary writes are individually atomic, not a cross-file transaction.

Validation: 270 Backups tests + 60 Dashboard tests passed (330 total), covering unavailable/pressure/moved observations, bounds, concurrency, timers, sanitized projections, authenticated detail access, historical gaps, and UI escaping. No real backup/export was launched for this release. Existing 16 instances, 9 backups and seven schedules referencing a removed source remain unchanged.

Images backup-diagnostics-20261012-r1:
- Backups sha256:3bfe1a6a09d9b027d6eaafefbfbd8f062b48a1ed29bed6b91764dfe1d5880ddb
- Dashboard sha256:f8b441c952b7ae2f4d1388a9d387ccdae32ca28a204cbfb545638ee568fbe5d1

Rollback baseline:
- Backups backup-safety-20261012-r1 sha256:1effd91f154a9982952f7f04c43e8d3ab9225b284156519e05f7e353a1620a42
- Dashboard backup-safety-20261012-r1 sha256:f0fe970b63ea203859248459376990bc2d126054555ca827dd60f7c174c0e372

Check active/queued backup and recovery jobs and export leases before restarting or rolling back. Keep sidecars, runtime data, existing SSO secrets and GitOps patches.
