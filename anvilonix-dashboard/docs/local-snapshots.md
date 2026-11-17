# Native local instance snapshots — 2026-10-13

Instance drawer → Snapshots shows normalized retained names, creation/expiry timestamps and stateful flags. Creation is stateless (no guest memory), with a five-minute review, exact instance-name confirmation and durable operation record. The review shows instance state/member, root pool, reported free space/reserve and current instance snapshot expiry policy. Existing schedule/expiry settings are not edited; verify the retained snapshot expiry after creation.

This first flow allows Btrfs, ZFS and Ceph pools only, with reported free space at least max(2 GiB, 15% of pool total). Capacity is queried for the instance's actual member. Missing/invalid capacity, transitional state, unavailable inventory, active Incus operations on the selected instance, unscoped operations or dependent custom volumes block creation. Operations on other explicitly identified instances are permitted; unknown scopes fail closed. This does not measure overall host CPU/memory pressure. Headroom is a current reserve check, not a prediction of later copy-on-write growth or proof of host health.

Incus includes dependent custom volumes in instance snapshots. This root-only flow blocks them pending coordinated capacity review. Other attached disks are listed as excluded and need separate protection. No guest quiescing, memory save, archive export or off-site copy is performed during creation. Running application consistency and restore verification remain unconfirmed; a stopped instance is not proof of recovery correctness. Local snapshots remain tied to the source pool.

Control validates names/duplicates, instance UUID/status/root-pool/dependent-disk/snapshot-inventory revision and current headroom before create, then checks UUID again immediately before dispatch. The reviewed UUID and resulting snapshot presence are checked after the Incus operation. These checks narrow replacement races but cannot atomically lock an instance against lifecycle changes by external administrators. Failures/uncertain results are not retried, deleted or rolled back. The new Control endpoint serializes requests per instance; Dashboard shares its per-instance action lock with power/delete/resource operations. These are single-process guards, not cross-client transactions.

Dashboard binds reviews to the initiating administrator session, connection endpoint/fingerprint, instance and five-minute expiry. Submitted browser changes cannot replace the reviewed snapshot name. A repeated operation ID does not repeat creation. Restarted pending work becomes needs-attention and is never replayed. Runtime credentials/raw guest configuration/host paths are omitted from UI projections and operation history; Incus snapshots themselves retain instance configuration and may contain its secrets. Existing Control snapshot routes remain available unchanged.

References: https://linuxcontainers.org/incus/docs/main/howto/instances_backup/ and https://linuxcontainers.org/incus/docs/main/reference/devices_disk/

Validation and live inventory/preview results are recorded below. No production snapshot is created simply for demonstration.

Validation: all 1,369 final Control tests and 97 Dashboard tests passed; the 48 focused checkpoint/client/audit tests also passed. Coverage includes member-specific headroom, supported drivers, dependent-volume gating, target/unscoped active operations, UUID/state/inventory/expiry changes, confirmation/role/session binding, uncertain results and no duplicate submission.

Live authenticated inventory and preview passed against the small readiness-check instance: Btrfs pool, verified headroom, no remaining blockers. Snapshot inventory and operation history unchanged; 16 instances and 11 archives retained, state protection active. An initial busy check correctly stopped preview during an active operation; the final scoped guard permits explicitly unrelated-instance operations and rejects target/unscoped activity. Control remained Synced/Healthy after the update.

An isolated localhost browser test with synthetic data/no cluster connection verified the actual instance drawer's Snapshots button, retained snapshot timestamps, headroom, excluded disk list, expiry-policy review and exact-name confirmation screen. No create was submitted. The temporary test tab/server was closed; production browser verification awaits the pending fresh sign-in. No production checkpoint was created.

Images:
- incus-control: 192.168.1.174:5000/incus-control:checkpoints-20261013-r3@sha256:8fb4c15a9535c3c11da0b348c63a0da545d6672f8441aa2eba82005dc029a728
- anvilonix-dashboard: 192.168.1.174:5000/anvilonix-dashboard:checkpoints-20261013-r1@sha256:c468d03cdd07de617a47417ff7768585ea72e8e911ae85fa95c78cfe88fec3b7


## Reviewed restore and deletion — 2026-10-13

Each retained snapshot now offers Review restore and Review deletion. Both require a five-minute administrator/session-bound review and exact instance and snapshot names. The private snapshot object is canonically hashed into the revision; snapshot config, devices, profiles, timestamps and expiry changes, and current instance config/device/profile changes, invalidate the review without exposing guest configuration. The selected snapshot must have a valid creation timestamp. Dashboard serializes these actions with other native instance work and records a durable, idempotent operation. Control serializes its new checkpoint routes per instance. Existing external/legacy clients are not locked; a narrow lifecycle race remains possible.

Restore requires Stopped, a disk-only snapshot, a matching root pool and no dependent volumes in either current or snapshot devices. It uses an explicit stateful:false Incus restore, overwriting current root filesystem and instance configuration, including devices/profile assignments. Attached disks/external services do not roll back. Profile definitions themselves are shared and may have changed since the snapshot. The app does not stop/start the instance, create an automatic recovery copy, delete newer snapshots, or retry/roll back an uncertain result. Success means Incus operation completion and expected UUID/stopped state/retained snapshot checks passed; it is not proof of filesystem contents or application correctness. Verify configuration/data before starting.

Deletion removes only the reviewed snapshot and its Control recovery metadata. It uses the same identity/busy/dependent-volume guards, but skips the free-space reserve requirement so low capacity can be remediated. Snapshot removal is checked afterward; space reclamation is driver/shared-block dependent. Missing storage resources still prevent review if the inventory request itself fails. No production snapshots are restored or deleted for validation.

Validation: 1,377 final Control full-suite tests, 100 Dashboard tests and 51 focused final Control tests passed (including explicit disk-only client restore). Isolated UI testing verified both action buttons, review details, destructive-action explanations and both exact-name confirmations without submitting a mutation.

Live read-only verification: deletion preview passed for a retained cloudflared snapshot; restore preview correctly refused the running instance. Four snapshots, current instance state and Dashboard operation history were unchanged. Sixteen instances, eleven archives and active state protection remained available. No production restore/deletion was executed. A live signed-in browser initially retained the older JavaScript until reload; the isolated browser verified both new review screens.

Final snapshot-action images:
- incus-control: 192.168.1.174:5000/incus-control:snapshot-actions-20261013-r2@sha256:446a956ff1e429f511a01d463e08c2c8f85f6576f2f6b11f325fe79e91bad845
- anvilonix-dashboard: 192.168.1.174:5000/anvilonix-dashboard:snapshot-actions-20261013-r2@sha256:b69110f9cb859a32873582876c455e4b3effaa3f27bbe8848da4ab5198e19712


## Live restore verification — 2026-10-13

A disposable Alpine 3.23 container (one CPU, 128 MiB memory, 1 GiB root disk on Btrfs) completed the actual reviewed Dashboard lifecycle: create, write original marker, stop, snapshot, start, overwrite marker and create a later file, stop, review/apply restore, verify Stopped state and unchanged UUID, start, and verify guest filesystem contents. The marker returned to its pre-snapshot content and the later file was absent. All guest commands returned zero. Restore itself did not start the instance.

The test instance was then stopped and deleted with its observed UUID through Dashboard. Inventory returned to its initial 16 instances. Cloudflared's snapshot inventory and instance state were unchanged. Durable operation history retains the test results; no app restart or production instance restore was required. This verifies a simple container disk rollback on Btrfs; VM restoration, application/database consistency, other storage drivers and dependent-volume recovery remain separate validation work.


## Live VM restore verification — 2026-10-13

A disposable Ubuntu 24.04 cloud VM (one CPU, 512 MiB memory, 8 GiB root disk on Btrfs) completed the reviewed Dashboard snapshot/create/start/restore/delete lifecycle. Guest-agent commands wrote a synced original marker, overwrote it after the snapshot, and created a second file. After restore and explicit start, the original marker content was recovered and the second file was absent. Incus reported the same UUID and Stopped state after restore. The VM was then gracefully shut down and deleted using its observed UUID; inventory returned to sixteen instances. Cloudflared snapshot inventory and state remained unchanged. No application rollout or restart was needed.

Compatibility findings: the initial Alpine VM was created but could not start because Incus reported its image incompatible with Secure Boot. After confirming the VM was stopped and its identity, it was removed; Secure Boot was not disabled. The replacement Ubuntu VM booted with the existing security configuration. Its first native graceful-stop request did not complete within its deadline; read-only inspection found the VM running, no active Incus operations, no guest systemd jobs, and no reported OOM evidence in the inspected kernel-log tail. This does not establish a root cause. An explicit sync plus systemctl poweroff --no-block inside the disposable guest shut it down cleanly; all later test shutdowns used this guest-initiated path and waited for Incus Stopped state. No force-stop was used. VM disk rollback is verified; native graceful-stop compatibility on this image remains a separate issue, as do VM creation diagnostics for partial creation/start failure.

This test does not validate memory-state restoration, busy database consistency, dependent custom volumes, or storage drivers other than Btrfs. Durable Dashboard history retains the failed boot/stop and successful restore/cleanup operations.

## Snapshot schedules and future expiry policy — 2026-11-16

Snapshots → Schedule & retention edits the instance-level `snapshots.schedule` and `snapshots.expiry` overrides. Presets cover hourly through yearly schedules; expiry accepts positive days or weeks (for example `7d`, `4w`). Existing advanced values can be preserved. Blank overrides inherit profile values; if a profile supplies a schedule, disable it in that profile. The dialog reports effective policy, stopped-instance scheduling, naming pattern and any separate manual-expiry override. Those advanced settings are preserved.

A five-minute review shows the changed overrides and requires the exact instance name. Administrator/session/connection binding, durable operation IDs and the Dashboard instance lock prevent accidental replay and overlapping Dashboard work. Control hashes current instance identity, configuration, expanded profile settings and devices, rechecks before applying only the changed keys, and reads back the result. External clients are not locked; a concurrent change between the read and PATCH remains possible. Uncertain results are not retried automatically.

Expiry policy affects future snapshots only. Existing retained expiry dates are unchanged; editing individual expiry timestamps is a separate remaining improvement. Scheduling runs in Incus, without Dashboard's manual-checkpoint headroom checks. It does not quiesce applications or establish recovery correctness; monitor capacity and retain separate backups. No production policy is changed for validation.

Deploy both the matching Control and Dashboard images before using the new workflow. Older Control images do not supply the reviewed policy endpoints.

Reference: [Incus snapshot scheduling and configuration](https://linuxcontainers.org/incus/docs/main/reference/instance_options/#snapshot-scheduling-and-configuration).

## Individual retained snapshot expiry — 2026-11-16

In the unified workspace, open Infrastructure → select an instance → Recovery → Snapshots → Edit expiry beside a retained snapshot. Choose a date/time in the browser's local time zone or Keep indefinitely. Review shows the current and proposed expiry, including UTC; shortening retention displays an explicit automatic-deletion warning. Both the exact instance name and snapshot name are required. Review expires in five minutes, and chosen dates must still be at least one minute in the future when applied.

This uses separate reviewed `snapshot-expiry/options`, `/preview` and apply endpoints. Dashboard binds the review to the administrator session, connection and instance, retains the reviewed values on the server, shares its instance action lock and records an idempotent durable operation. Control verifies the instance UUID, snapshot name/creation time and a hash of the private snapshot object. Snapshot GET must provide an ETag; the expiry-only PUT sends If-Match. A stale conditional write fails without retry or an unconditional fallback. Result verification checks the UUID, retained snapshot fields and requested expiry. A failed or uncertain result requires inspection before another review.

Only the selected snapshot's actual Incus expiry timestamp changes. Instance schedules, future-expiry policy, other snapshots and Control recovery metadata are preserved. Indefinite retention clears automatic expiry; it does not prevent manual deletion or storage loss. No new checkpoint is created and no snapshot is restored or deleted for testing. Snapshots can still disappear through Incus expiry or an external client while being reviewed. Conditional snapshot writes do not atomically lock the parent instance against external replacement or lifecycle changes.

Deploy matching Control and Dashboard images before using Edit expiry. Validation uses synthetic HTTP/WebSocket/browser fixtures, without production snapshot mutations.

References: [Incus snapshot expiry](https://linuxcontainers.org/incus/docs/main/api-extensions/#snapshot-expiry), [Incus conditional writes](https://linuxcontainers.org/incus/docs/main/rest-api/#put-vs-patch).

## Reviewed apply route correction — 2026-11-17

A manual `create-snapshot` operation could complete its review and then end in needs-attention with the generic “Completion could not be confirmed” message. Control exposed the checkpoint options/preview endpoints and contained the reviewed mutation helpers, but the create/action apply routes were not mounted. Dashboard's mocked upstream tests did not detect that integration gap. Needs-attention is a completed uncertain/failed attempt, not a background operation that will continue retrying.

The Control snapshot router now mounts the existing reviewed create, restore and delete helpers behind administrator authorization. Create still requires the reviewed UUID/revision and exact instance confirmation, storage reserve and busy/dependent-volume checks. Restore/delete retain both exact-name confirmations and their identity/configuration checks. Disk-only restore explicitly sends `stateful:false`. Verified deletion removes the selected Control recovery metadata. A shared per-instance lock covers reviewed checkpoint, policy and expiry writes and is acquired before asynchronous client lookup; it releases on all outcomes. Cache invalidation also runs after uncertain results.

Dashboard now explains a missing snapshot endpoint/target instead of reducing an HTTP 404 to a generic completion message. It never interprets this as permission to replay a mutation. Existing needs-attention history is preserved; interrupted or uncertain snapshot attempts are not automatically retried or marked successful. After deploying matching Control and Dashboard images, inspect the retained snapshot inventory for the originally requested name before starting a fresh review.

A new CI job starts real Dashboard and Control HTTP servers, logs in through their actual authentication flow and exercises manual creation, stale identity rejection, missing apply routes, uncertain dispatch, duplicate operation IDs, restore and deletion. Only the Incus client/storage is synthetic. Both app images depend on this job when it is present. A previously skipped apply-route test is now enabled. No production instance or snapshot is mutated during validation.
