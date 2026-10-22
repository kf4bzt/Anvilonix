# Lab03 controlled backup validation — 2026-10-12

Both lab03 and lab04 TLS collectors were verified connected through Dashboard and native Monitoring before this test. User authorized one small disposable-instance backup on lab03.

Created `anvilonix-lab03-telemetry-check`, UUID `d49388e0-79d5-4303-bfba-0e19b06046c8`, stopped container on incus-lab03, cached image, 1 CPU, 256 MiB RAM, 2 GiB root disk in the Btrfs `data` pool. No service instance was backed up or changed. Container resource limits do not cap the host-side Incus export process.

Run `83e96868-c8d9-4aa5-b458-742d5501c161` succeeded from 15:49:50.857Z to 15:50:24.933Z (34.076 seconds), local-only destination. Archive `backup-20261012-154951`: 199,804,926 bytes (190.55 MiB). Bounded archive metadata was readable and identified a container/data/Btrfs backup; no full restore was performed.

Persisted per-run diagnostics: three samples, all collector-connected, zero unavailable samples and zero pressure warnings. CPU rate maximum among rate-bearing samples 18.36%; I/O wait maximum 4.69%; Linux available memory minimum 63.85 GiB; I/O PSI some avg10 maximum 4.29%. First CPU/disk rate sample was intentionally unavailable until a second counter sample existed. Phases queued, preflight, export, download, source-cleanup, local-stored, success were recorded. These sampled rates are not instantaneous peaks.

A separate five-second read-only observer captured 24 connected probes across its observation window: CPU rate maximum 19.73%, I/O wait maximum 15.72%, Linux available memory minimum 63.75 GiB, memory PSI some avg10 maximum 0%, I/O PSI some avg10 maximum 6.44%. This surrounding observation window is separate from the export timeline and does not establish which process caused a spike. Dashboard summary run status lagged the completed export; direct Incus operation inspection reported no remaining operations and later status confirmed success.

Cleanup verified ownership, stopped state, successful test run, no active/queued export, exact archive size and bounded metadata before removing only this test instance and archive. Run audit and diagnostics remain. Final inventory returned to the initial 16 instances and nine backup files; no blocked lease, active export or queue. No schedules, host settings, collector credentials, or service workloads were changed.

This validates a small data-pool export and live diagnostic capture. It does not reproduce the reported large-workload lockups, exercise the workload-heavy local-btrfs pool, validate offsite copying, or demonstrate that the root cause is fixed. A next controlled test should exercise modest known synthetic data on the relevant workload pool with the same telemetry, before selecting a large real service backup.

Local evidence: /tmp/anvilonix-lab03-test-ownership.json, /tmp/anvilonix-lab03-test-diagnostics.json, /tmp/anvilonix-lab03-test-samples.json, /tmp/anvilonix-lab03-test-monitor.log. Mutation helper modes should not be rerun blindly; owned resources have been removed.
