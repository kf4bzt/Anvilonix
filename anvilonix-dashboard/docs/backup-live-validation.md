# Live backup safeguard validation — 2026-10-12

Two local gzip exports of a new stopped disposable container on unaffected incus-lab02 succeeded. Each was ~190.5 MiB and its bounded recovery metadata was readable. The first export finished at 13:13:55.625Z; the second lease began at 13:14:55.785Z, a 60.160-second gap. The queued state was observed between exports. The first immediate second Dashboard submission was rejected by its existing per-resource operation guard; no second export started from that rejected request. After recording the first accepted run, one further request was accepted and waited through cooldown.

36 five-second resource samples: estimated memory headroom 71.69–71.92 GiB, one-minute system load 1.19–2.71 across 24 threads. Load averages are not instantaneous CPU utilization. This small test validates the live pipeline, queue and cooldown; it does not establish safe behavior of large VM exports or diagnose a host lockup.

User identified incus-lab03 and incus-lab04 as affected, lab03 most severe. No test export ran on either. Current placement: Cloudflared VM/Forgejo container on lab03; GitLab VM/docker-host container on lab04. Historical backup runs overlap, but run times include off-site copy, so concurrent source-side compression is not proven by those timestamps alone.

Read-only kernel log diagnosis could not proceed: existing SSH keys rejected for both user-provided usernames kf4bzt and root on lab03 at 192.168.1.140. No authentication, host settings, production workloads or schedules were changed.

The temporary stopped container was removed only after its exact UUID ownership check. The two archive sizes and metadata were rechecked, then only those owned test archives were removed. Audit rows remain. Final baseline is 16 instances and 9 backups, no queued/active export or unresolved export lease. Seven original schedules remain linked to a removed source and require explicit repair.
