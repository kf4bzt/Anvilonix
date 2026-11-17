# Maintenance runs and post-maintenance verification

Administrators open **Topology**, select a host, workload, network or storage
pool, then choose **Preview maintenance → Record maintenance run**. Enter notes,
mark any preparation checks you actually completed, and type the target’s exact
name before choosing **Record baseline**.

Recording saves a fresh scope and workload baseline in Control’s operational
store. It submits **no infrastructure action**. Migration, evacuation, shutdown
and restoration still use their separate existing workflows and confirmations.
Preparation checkboxes are self-reported information, not permission to execute.
The baseline reflects state read when the record is saved, rather than an older
browser preview. Select inferred dependencies explicitly if they belong in scope.

**Topology → Maintenance runs** lists the latest 50 retained records for the
selected connection, including existing guided Control actions. Open a run to see
its captured target, workloads, baseline state/placement, downstream dependency
paths, and incomplete source coverage. A baseline’s original workload state is
immutable; preparation checks, operator notes and manual follow-up checks are
saved separately.

## State observations and human checks

**Compare current state** reads current Incus data and saves the latest comparison.
For a recorded baseline it compares each captured workload’s state and placement.
Workload UUIDs are captured privately from the original inventory; UUID changes,
missing identities, missing workloads or unavailable inventory produce unknown
observations. Creation timestamps and types are also compared when captured.
A same-name replacement is never accepted merely because its state is Running.

Changed state or placement produces **needs-review**. Matching captured state can
produce **expected-state-observed**, but that is not application health, reboot
proof, quorum validation or a guarantee of service recovery. Missing original
scope coverage keeps the comparison at review-required even if individual states
match. Resource presence/status comparison does not establish equivalent network
or storage configuration. Existing stop/restart/evacuation records retain their
original action-specific comparison semantics and identity limitations.

Operator checkboxes for applications, console/access and service-owner notification
are explicitly self-reported and remain separate from automated observations.
Verify URLs and dependent services from a client, inspect consoles/alerts and
backup scheduling, and record unresolved differences in notes. The workflow does
not probe service URLs, restore backups or start/stop/move any workload.

## Persistence, conflicts and uncertainty

Notes include window, recovery and independent-access preparation checks, the
three follow-up checks, notes up to 500 characters, and author/time metadata.
Concurrent edits use the previous saved notes timestamp; a stale save is rejected
without overwriting the newer record. The browser retains the unsaved draft so it
can be copied before explicitly reloading the saved run. A state comparison also
preserves unsaved notes in the browser. Verification updates use a separate prior
verification timestamp and reject stale writes.

A run binds to the original registered endpoint and certificate. Endpoint changes
block state comparison; historical notes can still be annotated. Private endpoint
hashes, request digests, arbitrary raw fields and workload UUIDs are excluded from
Dashboard responses. Public topology snapshots remain unchanged: identity capture
is enabled only for internal baseline/verification collection.

Baseline recording uses a per-user, per-connection request ID and digest to avoid
duplicate records on repeated identical requests. An ID reused for different
metadata is rejected. A timeout/lost response is not retried automatically: inspect
Maintenance runs before creating another baseline or repeating an update. Closing
a dialog aborts browser reads; it does not roll back a record already accepted by
Control. Records survive restarts. Only the latest comparison and latest notes are
stored; this is not a complete timeline of every revision.

Control retains its existing global maximum of 500 maintenance runs, pruning the
oldest records as new ones are added. History is scoped to registered connections.
The record endpoint rejects inventories above 300 entries per source, more than
300 captured dependents/workloads, or more than 1,000 downstream evidence steps,
rather than silently truncating scope.

## API and deployment

Dashboard administrator-only endpoints under
`/api/workspace/servers/:serverId/topology/maintenance-runs` provide list, detail,
record, `/verify` and `/notes` operations. Inputs are allowlisted; all mutation
requests retain same-origin protection. Run metadata is projected and bounded;
responses are not cacheable. No Dashboard operation queue or maintenance action is
created by recording, note updates or comparisons.

Control’s matching APIs store the data centrally. The existing notes API preserves
new preparation fields when an older Control UI client updates its legacy checks.
New run responses advertise schema version 2. Dashboard fails closed for writes
requiring capabilities missing in older Control versions.

Deploy **Control and Dashboard together**, with Control first. Validation covers
idempotent records, persistence, preparation/notes conflicts, comparison conflicts,
UUID replacement, endpoint mismatches, role isolation, private-field omission,
real cross-app HTTP behavior, cancelled reads, uncertain saves and responsive
320/390/1440-pixel layouts using synthetic infrastructure only.
