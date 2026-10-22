# Lab04 staging and K3S worker clock remediation — 2026-10-12

Follow-up to lab03 staging remediation, authorized by the user's request to proceed with next steps.

## Lab04 staging

Read-only assessment found lab04 storage.backups_volume unset, data Btrfs pool 3,000,592,982,016 bytes total and 6,062,080 used; local-btrfs had 257,906,425,856 used of 512,110,190,592. Both host collectors were connected, lab04 I/O PSI was zero before application, and available memory was approximately 90 GiB.

Created dedicated custom filesystem volume data/anvilonix-backup-staging-lab04 on incus-lab04 and applied member-local storage.backups_volume with an ETag-protected patch. Unrelated lab04 configuration digest matched. Used_by confirmed /1.0?target=incus-lab04#storage.backups_volume. Subsequent independent read-back confirmed lab03 retained data/anvilonix-backup-staging-lab03. Lab02 remains unset. This selects temporary Incus staging; durable local/offsite destination choices are unchanged. No production instance or Incus service was restarted. Schedules were not repaired or enabled.

Private rollback/audit record: /app/data/anvilonix-lab04-staging-change.json on Backups persistent data. Original lab04 setting was empty. The helper's repeated member entry omitted lab03 from its saved before-map; independent pre-change and post-change reads separately verified lab03's unchanged setting. Treat the record as lab04 rollback evidence, not a complete cluster baseline.

## Small canary

Created a stopped disposable container anvilonix-lab04-telemetry-check from a cached image, 1 CPU, 256 MiB memory, 2 GiB local-btrfs root, verified placement and UUID. Requested exactly one local backup through Dashboard.

Run 691ec3db-a764-48a7-8de3-961ed2db4fb3 succeeded, 199,817,455 bytes. Three per-run diagnostic samples, zero unavailable collector samples and zero pressure warnings. First CPU/disk rate sample was null as expected for a fresh sampling baseline. Later CPU maximum 16.08%, I/O wait maximum 1.16%, I/O PSI maximum 1.00%, minimum collector MemAvailable 89.66 GiB. No observed host lockup. Backups wall-clock duration was 37.633 seconds but time correction was in progress, so this is not a precise performance benchmark.

Verified archive size and bounded metadata: container, local-btrfs, Btrfs. Removed only this owned disposable archive and UUID-checked stopped test instance; retained run audit. Final inventory restored to 16 instances and 11 production archives, no active/queued export, no blocked lease. No full restore was performed. This small test does not validate large VMs or application consistency.

Rollback staging only during idle maintenance with sufficient OS-disk headroom: restore original empty member-local setting using ETag protection or incus config unset storage.backups_volume --target incus-lab04. Verify binding/file locations before deleting any volume. Moving staging can itself cause I/O; no rollback executed.

## K3S worker clock

Verified k3s-agent-3 VM UUID acb16420-4876-4cf9-a952-e1cbfc023520, Running on incus-lab02. Read-only guest commands confirmed Rocky Linux 9.8, no installed chrony package or active time synchronization, K3S agent active, approximately 52-second clock deficit inherited by the Backups pod.

Installed only chrony 4.8-1.el9 on this worker. Runtime-masked chronyd during package installation to prevent default automatic step correction. Initial configuration script stopped because /var/backups did not exist; service remained inactive and runtime mask was removed by its trap. Follow-up created the private backup directory and finished configuration without reinstalling. Package-default configuration saved at /var/backups/anvilonix-chrony-20261012/chrony.conf.package-default.

Removed makestep/initstepslew, set maxslewrate 10000 (1% maximum gradual correction) and leapsecmode slew, retained distribution NTP sources, validated with chronyd -p, enabled chronyd. No makestep command, manual clock set, K3S restart, node reboot, drain, or control-plane change. NTP selected a reachable source, stratum 3, Leap status Normal. Remaining System time error decreased from 52.440773 to 51.448174 seconds over approximately 100 seconds. All six Kubernetes nodes remained Ready.

Clock alignment remains in progress; at this slew limit a roughly 52-second correction needs about 87 minutes at maximum rate, potentially longer. Source selection/Leap Normal alone does not mean the system clock is fully corrected. Recheck chronyc tracking System time and Skew before precise cross-host log correlation. No scheduled follow-up was created. Changes apply only to k3s-agent-3; other nodes' NTP configuration has not been audited.

Rollback: stopping/disabling this newly added chronyd service stops further correction but does not reverse elapsed clock correction. Restoring the package-default config would reintroduce makestep, so do not start it on active workloads without reviewing that directive. Keep the saved config; no rollback executed.

## Remaining work

Validate clock convergence, then choose one moderate VM backup with host diagnostics before any large K3S backup. Keep serialized exports and cooldown. Existing broken schedules and interrupted historical runs remain unchanged. Large-VM resource use is not capped or proven safe by this canary.

Evidence: /tmp/anvilonix-lab04-test-{ownership,diagnostics,samples}.json and test-monitor.log; /tmp/anvilonix-clock-{readonly,services,status,fix,configure}.mjs; lab04-staging-change.mjs. Helpers contain no embedded credentials and must not be blindly replayed.

References: https://chrony-project.org/doc/4.6/chrony.conf.html (makestep, maxslewrate); https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html/configuring_basic_system_settings/configuring-time-synchronization_configuring-basic-system-settings
