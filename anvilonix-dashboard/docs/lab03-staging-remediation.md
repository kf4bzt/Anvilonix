# Lab03 backup staging remediation and comparison — 2026-10-12

User approved moving lab03 temporary Incus backup staging to its spare data pool and repeating the monitored Forgejo backup. This changes Incus temporary tarball staging, not Anvilonix's durable local/offsite destinations, instance disks, or schedules.

Applied member-local `storage.backups_volume=data/anvilonix-backup-staging-lab03`. Created a dedicated custom filesystem volume on the existing Btrfs data pool, local to incus-lab03. Original setting was unset. Lab02 and lab04 remain unset; digest comparison verified unrelated lab03 server config was unchanged. Bound volume used_by is `/1.0?target=incus-lab03#storage.backups_volume`.

Preflight required no persisted export lease, current backup/recovery activity, or live Incus operations across members. Two previously interrupted historical runs remain persisted as running (IDs 0499db6c-1971-4dbf-8111-da0f132ce8b1 and cec7e6fc-f248-498a-9731-3e60b2d9b99a); these exact known records were excluded from live activity after separate operation verification. They were not cleared or modified. ETag-protected PATCH applied only the intended local key. Original/member settings and unrelated-config digest were saved privately at `/app/data/anvilonix-lab03-staging-change.json` on the Backups persistent volume.

The server update exceeded the initial eight-second client response deadline. No mutation was retried. Read-back verified the applied setting, local volume binding, and unchanged other settings. Existing staging data was preserved as relocation I/O continued. The first comparison-backup preflight deferred before dispatch because I/O pressure was high; no request marker or backup job was created for that deferral. After data-disk I/O and pressure settled, one comparison request was accepted. Private audit checkpoint was reconciled after verification.

Relocation temporarily drove sdd/data-disk busy time close to 100% and increased I/O pressure, while sde/OS-disk latency fell. Those migration samples must not be mixed into the backup comparison. No existing staging files were manually deleted, and no host service or instance was restarted. `/var/lib/incus/backups` filesystem stat metrics were unavailable to the unprivileged agent, so no direct findmnt/statfs mount verification is claimed. API binding plus volume-state usage growth and return to baseline during the export verified actual staging activity on the selected volume. Root filesystem used space also fell relative to earlier user evidence. No directory permissions were widened.

Comparison used the same running Forgejo UUID, local-btrfs root, two unchanged preexisting snapshots, optimized gzip export, local-only destination, serialized engine, and telemetry. This is one sequential before/after experiment on a live service, not a controlled benchmark; guest activity/cache state can differ.

| Per-run measurement | Default OS-disk staging | Data-pool staging |
| --- | ---: | ---: |
| Run | ff19ee62-5c52-4ec0-88d8-958694d306ce | c740b895-6d16-4c17-b7dd-72682393cba4 |
| Archive bytes | 1,068,067,794 | 1,068,067,730 |
| Duration on each run's Backups clock | 99.845 s | 88.287 s |
| Diagnostic samples | 7 | 6 |
| Unavailable diagnostic samples | 1 | 0 |
| Pressure warnings | 2 | 0 |
| Maximum sampled I/O PSI some avg10 | 19.29% | 4.70% |
| Maximum sampled I/O wait | 9.84% | 4.96% |
| Maximum sampled CPU | 20.67% | 21.03% |
| Minimum Linux available memory | 63.03 GiB | 62.99 GiB |
| Maximum sampled sde mean await | 317.52 ms | 3.23 ms |

New staging shifts I/O to sdd: its largest per-run sampled mean await was 62.58 ms. Separate post-request observer samples: 23/23 connected, maximum sampled I/O PSI some avg10 8.65%, I/O wait 7.24%. Earlier relocation samples were explicitly excluded by the observer/request clock. These are sampled rates, not instantaneous peaks or process attribution. Improvement is consistent with removing OS-disk staging contention, but does not establish the cause of every prior lockup or cap host compression resource use.

Volume-state used bytes before the comparison: 15,922,606,080. During the comparison the API report rose to 16,712,183,808 and returned to 15,922,606,080 after source cleanup. Existing relocated staging data was retained. Btrfs allocation/accounting does not have to equal compressed archive size exactly. Do not purge the remaining data without separate identification and review.

New archive `backup-20261012-172236`, 1,068,067,730 bytes, retained beside `backup-20261012-161606`. Exact successful run, size and bounded metadata verified; metadata identifies container/local-btrfs/Btrfs/optimized=true. No full restore or application-consistency validation. Forgejo remains Running on lab03 with original UUID 2cedaef8-1031-48cb-b5d1-0e293a3c227f. Inventory: 16 instances, 11 durable backup files, zero active/queued exports, no blocked lease. Existing schedules and other recovery points remain unchanged.

Rollback is available but not executed. Original lab03 value was empty/unset. During an idle maintenance window, with no export/recovery/Incus operation and sufficient OS-disk headroom for existing staging contents, restore the member-local storage.backups_volume to its saved empty value using an ETag-protected server update or `incus config unset storage.backups_volume --target incus-lab03`. Re-read the lab03 value and verify lab02/lab04 remain unchanged. Moving back can generate substantial relocation I/O. Keep the created custom volume and all remaining data until rollback and file locations are independently verified; never delete it while referenced. Do not run the original apply helper again blindly; its checkpoint prevents duplicate application.

Outstanding: larger VM/large-snapshot exports remain untested; lab04 staging unchanged pending its own assessment; approximately 50-second Backups-node clock discrepancy on k3s-agent-3 is unresolved. No time settings were changed. Same-clock durations are valid for this comparison, but cross-host wall-time correlation remains uncertain. Keep serialization and cooldown enabled before broader backup testing.

Evidence under /tmp: anvilonix-lab03-staging-final.json, anvilonix-lab03-staging-comparison-usage.log, anvilonix-forgejo-staging-backup-record.json, anvilonix-forgejo-staging-backup-diagnostics.json, anvilonix-forgejo-staging-backup-samples.json, anvilonix-forgejo-staging-backup-monitor.log. All polling processes completed.

Incus references: https://linuxcontainers.org/incus/docs/main/server_config/ (storage.backups_volume local scope); https://linuxcontainers.org/incus/docs/main/howto/storage_volumes/#use-the-volume-for-backups-or-images (custom backup staging volumes).
