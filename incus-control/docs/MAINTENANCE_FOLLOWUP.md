# Maintenance history and follow-up

After a guided stop, restart or evacuation request, **Maintenance follow-up**
opens automatically. It records three separate kinds of information:

1. **Request outcome:** whether the action request returned successfully, did not
   return a confirmed result, or was recorded without a final outcome (for example
   after a dashboard restart). None of these establish service recovery.
2. **State observations:** choose **Check current state** to read fresh Incus
   inventory and save the latest comparison to the reviewed baseline.
3. **Human-reported checks:** operators can explicitly save application/network,
   console/access and owner-notification checks, plus a short follow-up note.
   These are attributed notes, not automated tests or proof of application health.

Reopen records at **Topology → Maintenance history** (the topology workspace's
former session Activity tab). Other workspaces retain their Activity tabs.
History is scoped to the registered environment. The UI shows the latest 50
records; the existing operational data store retains the latest 500 globally.
Only guided actions submitted after this feature was installed are recorded;
there is no reconstruction of older or unrelated API/automation actions.

## State comparison limits

- **Stop:** Stopped is the expected state. Missing inventory is unknown, not proof
  that a workload stopped. Planned service unavailability must still be checked.
- **Restart:** Running can be observed. It does **not** prove a new boot occurred,
  that this request caused the state, or that an application recovered.
- **Evacuation:** the member must report Evacuated and previously active workloads
  must report Running on another member for the expected state to be observed.
  Previously stopped workloads may remain stopped. Offline is not proof of
  evacuation, and a newly stopped workload requires review. Migration policy,
  application reachability, failover and cluster quorum are not verified.

Observations include their time, checking user, unavailable sources, and current
placement where known. They are point-in-time data. A later check replaces the
previous observation; this is not a continuous monitoring service or a complete
observation timeline. No guest command, stop/start/restart, evacuation, URL fetch,
backup or console-session test runs during verification. Application URLs and
independent access remain manual checks.

Workload creation timestamps and types are recorded where available. A changed
or missing expected creation identity makes comparison unknown rather than
assuming a same-named replacement is the original workload. Missing baseline
creation identity is explicitly reported as a limit on name/type observations.

Verification refuses to compare an old record against a registered environment
whose API endpoint or pinned certificate has changed. It does not automatically
assume those settings still identify the same infrastructure.

## Persistence and failures

Records live in the existing `operations.json` file in the application data
volume. Include it in data backups. Old operational files need no manual schema
migration; recommendation and audit data are preserved.

A run record is written **before** the Incus mutation is submitted. If that write
fails, the maintenance action is not sent. If the request throws or its outcome
cannot be finalized in history, the run remains uncertain and is not retried.
An Incus action may have completed even when its HTTP result or history update
failed: inspect state before considering another request. A recovery point
created by the preceding confirmation may already exist even if the later
maintenance action is rejected.

Unsaved note text is preserved across a state check. Saved notes include author
and time. Concurrent saves use the prior notes timestamp and reject stale edits,
so one operator cannot silently overwrite another's newer notes. Notes do not
change request outcome or automated state observations. **Download record**
exports the saved record, timestamps and the distinction between manual notes
and observations. It does not export unsaved drafts, server endpoint URLs,
certificate pins, review tokens, or raw upstream errors.

All signed-in roles can view records. Operators/admins can collect and persist
observations or save manual notes. Existing mutation permissions and review
validation still govern actual maintenance actions.

## API

All routes are scoped below `/api/servers/:serverId/topology/maintenance-runs` and
return non-cacheable responses:

- GET the collection or `/:runId` to read records.
- POST `/:runId/verify` to collect and save a read-only infrastructure observation.
- PUT `/:runId/notes` with the three boolean `checks` (`applications`, `console`,
  `owners`), a `note` of up to 500 characters, and `expectedUpdatedAt` (null for the
  first save, otherwise the prior saved notes timestamp).

Actual reviewed action responses include `maintenanceRunId` alongside their
result. Failed submitted requests also identify their record where available.
Pre-submission review rejections do not create maintenance runs. Existing audit
logging remains in place; history is an additional record, not a replacement.

Tests cover durable intent, unknown/partial outcomes, store compatibility,
server isolation, roles, conflicting note edits, identity changes, incomplete
inventory, stop/restart/evacuation comparisons, and browser persistence/export.
All action tests use synthetic guests.
