# Restore Drills — Design

**Date:** 2026-11-17
**Status:** v1 implemented 2026-11-17, live validation pending (see "As built"; user doc: `anvilonix-dashboard/docs/restore-drills.md`)
**Apps:** `anvilonix-dashboard/` (orchestration, UI, drill records), `incus-control/` (drill-only guest checks), `anvilonix-backups/` (drill-tagged isolated restore)

## Summary

A **restore drill** proves that a backup can actually be recovered. It restores a
recovery point as an isolated, throw-away copy, boots it, checks it from inside
the guest, deletes it, and records the result with measured timings. The result
becomes evidence that the maintenance plan, failure simulation and Protection
views can show, for example "web01: restore proven 6 days ago, 4m12s".

v1 is **on-demand**. An administrator starts a drill and it runs under their
session, the same as every other change today. Scheduled drills are deferred,
because they need a scoped service identity, which the project has avoided so
far (see Future).

## Why

Every current surface says "Restore success is not verified" or
`restoreVerification: 'not-reported'`. Proxmox Backup Server verifies chunk
integrity, but nothing in the competing tools checks that a backup boots and that
its services start. We already have nearly all of the steps: isolated
restore-as-new, post-import checks, power actions, UUID-bound delete, durable
operations and service declarations.

## What a drill proves (and doesn't)

| Proves | Does not prove |
|---|---|
| The archive downloads, its checksum and length match, and Incus imports it into the chosen pool and member | Application data correctness |
| The instance starts and reaches `Running` within the boot deadline | Network reachability, DNS, external dependencies |
| systemd reaches `running` (or `degraded`, with the failed units listed) | Behaviour with real NICs, GPUs or attached volumes |
| The TCP ports of declared services are listening inside the guest | That clients can use the service |
| Time to recover (import + boot), measured | Recovery of data volumes or databases (out of scope for v1) |

Copies stay **fully device-isolated**, as in the existing isolated recovery: every
device except the root disk is masked to `type=none`. The copy has no NIC, so it
cannot cause duplicate IP or MAC addresses, register in DNS or reach production
services.

## Eligibility

A drill uses the existing isolated recovery path, so it inherits that path's rules
(`recoveryIsolationPlan`): a completed, `sha256-gzip-metadata`-verified,
**system-only S3 archive without snapshots or included volumes**. A recovery
point that doesn't qualify is shown as *not drillable* with the exact reason
returned by the isolation plan. Making local archives drillable is a follow-up.

## Flow

The Dashboard orchestrates a drill as one durable operation (`kind: 'restore-drill'`)
with ordered steps. Every step is journaled. A step whose outcome is uncertain is
never retried automatically.

1. **Review** (`POST /api/workspace/servers/:id/drills/preview`). The administrator picks an instance and recovery point. Dashboard calls Backups' existing recovery `preview` with:
   - `isolateDevices: true`
   - `restoreAs: drill-<instance>-<6 hex>` (≤ 63 characters; the instance part is truncated if needed)
   - pool and member: default to the source instance's, with a choice like the existing review

   The review shows the masked devices, archive size, compatibility, a capacity check, the boot deadline and the planned cleanup. The capacity check needs pool free space ≥ 1.2 × root size and member free memory ≥ the memory limit, when it is known.
2. **Confirm.** The administrator types the source instance name. The review revision and request ID are bound as in the existing recovery flow.
3. **Import.** This is Backups' existing `apply`, plus a new optional `drillId`. Backups sets `user.anvilonix.drill=<drillId>` on the import, alongside the existing `user.anvilonix.recovery`. The existing post-import checks still run: the instance is stopped, autostart is off, `volatile.uuid` matches the job, and devices are isolated. The step records `importSeconds`.
4. **Start.** Control's existing start action, bound to the drill copy's UUID. The step polls status until `Running` or the boot deadline. The deadline defaults to 300 s and can be set to 60–900 s, because guests without a network may wait for network-online.
5. **Guest checks.** A new Control endpoint (below) returns structured results. The Dashboard compares them with the declared services for the *source* instance. Each declared service whose `dependsOn` includes `inst:<source>` and whose URL has a port (or default 80/443) expects that port to be listening.
6. **Cleanup** (always runs, including after a failure in steps 4–5). Stop with force after a 30 s grace period, then delete through Control's existing delete with a UUID match. Cleanup refuses any instance without the matching `user.anvilonix.drill` value.
7. **Record.** Write the drill record and finish the operation.

### Outcomes

- **passed:** booted, systemd `running`, and all expected ports listening.
- **degraded:** booted, but systemd is `degraded` or an expected port is missing.
- **failed:** the import failed, start failed, or the boot deadline was exceeded.
- **inconclusive:** booted, but the guest checks were unavailable (a VM without its agent, or a guest without systemd). Only `Running` is proven.
- The **cleanup status** is recorded separately: `deleted`, `failed` or `skipped-uncertain`. A drill whose cleanup didn't complete is never shown as clean. Its operation becomes `needs-attention`.

## Control: drill guest checks

`POST /api/servers/:serverId/instances/:name/drill-checks` (administrator), body `{ uuid, drillId }`.

- **Refuses** (409) unless all of these hold:
  - the live `volatile.uuid` equals `uuid`
  - `user.anvilonix.drill` equals `drillId`
  - the instance is `Running`
  - every device except the root disk has `type=none`, checked from the expanded devices
- Runs a **fixed allowlist** of non-interactive exec commands (`record-output: true`, `wait-for-websocket: false`). Request bodies never contain user-supplied commands or arguments:
  - `systemctl is-system-running` (does not wait)
  - `systemctl --failed --no-legend --plain`, with at most 50 units, names only
  - `ss -Hltn`, giving listening TCP ports (a set of integers)
  - `cat /proc/uptime`
- Each command has a 15 s timeout. Output is parsed in Control and only structured fields are returned: `{ init: 'running'|'degraded'|…|'unsupported', failedUnits: [...], listeningPorts: [...], uptimeSeconds, agent: 'available'|'unavailable' }`. Raw output is never returned or stored.
- A VM without a working agent returns `agent: 'unavailable'` and no other checks.
- New helper in `lib/incusExec.js`: `runRecordedExec(client, name, argv, {timeoutMs})`. It fetches the stdout and stderr logs from the operation and caps them at 64 KiB.

## Backups changes

- The recovery `preview` and `apply` actions accept an optional `drillId` (`^drill-[a-f0-9]{16}$`). With `drillId`, `isolateDevices` must be `true` and `restoreAs` must start with `drill-`. The value is set as `user.anvilonix.drill` and is included in the review revision and digest.
- `status.js` reports `restoreVerification` from the latest drill reported back by the Dashboard (`POST /api/workspace/recovery/drill-results`, administrator, metadata only) instead of the constant `'not-reported'`. This is optional in v1, because the Dashboard is the primary store.
- Scheduled backups and coverage must ignore instances with `user.anvilonix.drill`, so drill copies are never backed up or counted as unprotected.

## Dashboard: drill records

The workspace store gets a `drills` collection. Each record contains:
`{ id, serverId, instance, recoveryPoint, archiveSha256, restoreAs, pool, target, username, startedAt, finishedAt, outcome, cleanup, timings: { importSeconds, bootSeconds, checksSeconds, recoverySeconds }, checks: { init, failedUnits, expectedPorts, listeningPorts, missingPorts, agent }, operationId }`.

It holds no guest output, credentials or archive paths, keeps up to 50 records per instance, and is included in the existing store backup guidance.

Where results appear:
- Protection → recovery point row: a drill badge and a **Run drill** action.
- Protection → a new **Drills** tab with history and filters.
- Maintenance preview and Control maintenance plan recovery rows: "Restore last proven <date> (<outcome>)" replaces the generic "not verified" line when a drill exists for the same recovery point, or an older one.
- Host failure simulation, *needs restore* rows: last drill and measured recovery time.
- Overview: "Restores proven in the last 30 days: 7 of 12 protected instances."

## Safety

- One drill at a time per connection. Drills count toward the existing per-user concurrency limit for operations.
- Drill names are always prefixed `drill-`. A name collision fails the review, as in the existing destination checks.
- Delete is UUID-bound **and** label-bound, so a drill can never delete a production instance, even if names collide or the user typed the wrong name.
- Isolation is verified twice: by Backups after import (existing) and by Control before the guest checks.
- Alerts: the rule evaluator skips instances with `user.anvilonix.drill`, so they don't page and don't count as "stopped instance" findings.
- Interruption: if the Dashboard restarts or the session ends mid-drill, the existing reconciliation marks the operation `needs-attention`. A **Leftover drill copies** panel lists instances with `user.anvilonix.drill` and offers the same label- and UUID-bound cleanup.

## Testing

- **Control** (`test/drill-checks.test.js`):
  - Each refusal condition.
  - The command allowlist (a snapshot of the argv list).
  - Parsing of `systemctl` and `ss` output, including garbage and oversize output.
  - Timeouts and a missing agent.
- **Backups** (`test/workspaceRecovery.test.js` additions):
  - `drillId` validation.
  - Isolation required.
  - The label is set.
  - Digest binding.
  - Coverage ignores drill copies.
- **Dashboard** (`test/restore-drills.test.js`):
  - The step machine, outcomes and timings.
  - Cleanup after each failure point.
  - Cleanup refusal without the label.
  - Interruption reconciliation.
  - Store limits.
  - Port expectations from declarations.
  - Browser tests for the review, progress and history views.
- **Live:** a throwaway container and a VM with an agent on a lab member, each with a declared HTTP service, in the style of the earlier `lab0x-*-validation.md` docs. Also exercise forced failures: boot deadline, a missing port and cleanup after stopping the Dashboard.

## Future

- **Scheduled drills.** A scoped `drill-runner` identity in Control, limited to creating `drill-*` copies with the drill label, power actions on them, drill checks and label-bound delete. It would rotate through protected instances (for example one per night) and alert on `failed` or `degraded`.
- **Sandbox network.** An optional isolated bridge with no uplink, so declared URLs can be probed over HTTP.
- **Multi-instance stack drills** (app plus database), volume and Postgres drills, and drills from local archives.

## As built (2026-11-17)

These differences from the design above were made during implementation:

- **Guest checks** reuse Control's existing `execNonInteractive` helper, which has a 30 s wait per command, instead of a new helper. Listening ports are read from `/proc/net/tcp{,6}` rather than `ss`, so no extra tools are needed in the guest. The check set is: `uname -s`, `systemctl is-system-running`, `systemctl list-units --state=failed --no-legend --plain`, `cat /proc/net/tcp`, `cat /proc/net/tcp6` and `cat /proc/uptime`.
- **Expected ports are entered at review time.** They are pre-filled from declared service URLs that depend directly on the instance, not derived automatically, because a URL served through a gateway often uses a different port inside the guest.
- **A guest without systemd** passes when all expected ports are listening, and is *inconclusive* when no ports are expected.
- **Backups hides drill copies by filtering its Incus client's `listInstances`.** That covers inventory, schedules, policy sync and coverage in one place. The Backups `restoreVerification` field is unchanged; drill results live in the Dashboard.
- **The browser cannot send `drillId`** through the ordinary recovery route. Drill requests go only through `lib/restoreDrills.js`, which uses the protection router's shared `recoveryCall`.
- **Drill records always use `drills.json`,** including when `WORKSPACE_STORE=sqlite` is set.

**Not yet done:**
- Live validation on a lab member.
- Scheduled drills, which need a scoped identity (see Future).

**Drill evidence (added 2026-11-17, after v1):** the latest finished drill per instance now appears in four places:
- recovery points, per backup: this replaces the fixed "Restore not verified"
- the maintenance preview's workload list
- the failure simulation's *needs restore* rows: shown as "Never drilled" until a drill exists
- a 30-day summary in Protection → Restore drills

The Overview figure from the design was not built, so the Overview poll does not make an extra request.
