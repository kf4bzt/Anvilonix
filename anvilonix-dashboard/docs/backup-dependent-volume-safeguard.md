# Dependent-volume backup safeguard — 2026-10-12

User requested continued backup reliability work. No live VM backup was dispatched this round. Clock correction remains active on two nodes; four were below 1 ms at the initial audit. This affects precise cross-host timestamp correlation and does not by itself prevent a resource-monitored export.

## Follow-up correction

The later implementation verified `ForEachDependentDiskType`: only custom disks explicitly marked `dependent` are included. The Longhorn disk below is **not** dependent and is excluded by Incus. The 240 GiB combined capacity is a hypothetical full-data requirement, not the scope of the current default export. The conservative attached-disk guard remains valid, but attached custom storage by itself does not establish heavy export work or explain the lockups. See [the reviewed coverage release](backup-coverage-review.md) for the current implementation and corrected live result.

## Initial version-specific finding

Cluster reports Incus 7.4. Its version-matched source maps InstanceBackupsPost.RootOnly into db.InstanceBackup.RootOnly (cmd/incusd/instance_backup.go, line 379), then invokes BackupInstance(..., !b.RootOnly(), ...) and GenerateInstanceBackupConfig with dependentVolumes enabled by default (cmd/incusd/backup.go, lines 198, 210, 244-266). Anvilonix buildBackupSpec does not set root_only, so current default behavior includes dependent custom volumes. The older/general documentation stating custom volumes are always excluded is not a reliable description of this installed version. Previous Anvilonix documentation and chat claims that attached custom volumes are always excluded must be read with this correction.

Confirmed k3s-agent-2 UUID 2624470a-3038-407e-ab85-94d476fc26fe on lab04: Running VM, 40 GiB root (~20 GiB allocated), no snapshots; attached agent:config disk and custom block volume local-btrfs/k3s-agent-2-longhorn. Custom volume limit 214,748,364,800 bytes (200 GiB), API usage 55,106,936,832 bytes (~51.3 GiB). Destination available ~55.54 GiB. Root capacity alone is not a sufficient export bound. Combined nominal disk capacities are 240 GiB before metadata; actual compressed size is unknown. No disk was detached, no scope silently changed, no backup request submitted.

Dependent volumes could add export work when explicitly enabled; this specific Longhorn attachment is excluded and does not establish that explanation. It does not establish causality for the previous host lockups. Previous successful Forgejo and disposable VM tests had no attached custom data volumes and remain valid within their documented limits.

## Deployed guard

backupSafety.preflightIncus now defers instances with any expanded non-root disk having both pool and source. This covers attached custom filesystem/block volumes, including VM disks without path. Agent configuration disk has no pool and remains eligible; root disk remains eligible. It inspects storage scope before lease/dispatch and again after the host resource/placement check, preventing a newly attached custom disk from passing the recheck.

Deferral: "Attached custom storage requires backup scope and capacity review; export not started". This is a conservative block, not a completed size estimator or an approval/bypass control. Currently there is no operator override for this class of instance. Existing default coverage is preserved; root_only is not added silently. Scheduled calls defer/retry using their existing policy; manual requests surface the deferral. Docker behavior and single-root Incus instances remain unchanged. Other snapshot/data-size capacity gaps remain, and this is not a complete archive sizing system.

Tests: all 279 Backups tests passed after installing the checkout's missing locked test dependencies. Initial full run failed due missing yaml dependency, then npm ci --ignore-scripts and full rerun passed. Added tests prove no export/no lease on dependent-volume deferral, later healthy work remains admitted, a disk attached between reads defers, and root plus agent config disks remain eligible.

## Deployment and live verification

Built one-file derivative of the exact production host-collectors image, replacing only /app/lib/backupSafety.js. Base digest sha256:5a96fe35535ba9983cf81172504904595071f33d1b4610e02ec4ae8e99d0c400. New image volume-scope-20261012-r1 digest sha256:1d9ed240692e32c7283fb6d609f4c04c57499dcbe2d6e887896da7ec774cea2c. Existing Argo CD image entry changed with a JSON test of the old value; other image/env/SSO settings preserved. Backups rollout succeeded; new pod anvilonix-backups-d9897d577-zvgcs Ready on k3s-agent-3, zero restarts at verification. Temporary registry port-forward stopped.

Read-only production preflight using deployed module correctly deferred k3s-agent-2 with the exact scope reason and allowed Forgejo. No createBackup invocation. Dashboard final inventory: 16 instances, 11 archives, no active/queued export, no blocked lease. Existing schedules remain unchanged, including seven with missing source. No recovery was attempted on a VM with dependent data disks.

Rollback: while engine idle, restore only the Argo CD Backups image override to the saved base digest, preserving data/SSO/env settings. This removes the new attached-volume block and reopens the sizing risk; do not use rollback to launch the previously deferred VM. No rollback executed.

## Next implementation work

Expose version-aware backup coverage before dispatch: root disk, dependent volumes, snapshots, maximum known sizes, destination/staging reserves, and unknown bounds. Deliberate system-disk-only versus full-data coverage needs explicit UI, API, audit/metadata and recovery validation; do not merely toggle root_only in the transport. Account for live Longhorn/application consistency and dependency names during recovery. Avoid reconnecting a recovered test VM to production data volumes. A separate data-aware protection plan and sufficient durable capacity are needed before the K3S node export. Select another bounded live test only after its complete disk/snapshot scope is established.

Sources: https://github.com/lxc/incus/blob/v7.4.0/cmd/incusd/instance_backup.go ; https://github.com/lxc/incus/blob/v7.4.0/cmd/incusd/backup.go . General documentation discrepancy: https://linuxcontainers.org/incus/docs/main/howto/instances_backup/ . Current API model explicitly exposes root_only: https://pkg.go.dev/github.com/lxc/incus/v7@v7.5.1/shared/api#InstanceBackupsPost . Version-matched source takes precedence for this installed cluster.

Evidence: /tmp/incus-{instance-backup,backup}-v7.4.go, /tmp/anvilonix-longhorn-backup-scope.mjs, /tmp/anvilonix-live-volume-scope-verification.mjs, /tmp/anvilonix-backup-scope-tests.log, /tmp/anvilonix-volume-scope-{build,push}.log and argocd.json. Guarded live-backup helper record exists only at prepared stage, with no request-attempt marker or job ID; do not run its backup mode without resolving scope/capacity first.
