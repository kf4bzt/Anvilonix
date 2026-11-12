# Read-only maintenance planning

Open **Topology → Map**, select a host or workload, and choose **Plan maintenance**
in its details. The preview collects fresh topology rather than relying on the
map's existing snapshot. No start, stop, reboot, migration, evacuation, backup,
restore, or guest command runs while collecting or reading this preview.
**Review stop/restart/evacuation** begins a separate, explicitly confirmed
[guided action workflow](GUIDED_MAINTENANCE_ACTIONS.md).

The preview contains:

- The selected environment and resource, intended maintenance action, collection
  time, and recorded workload states/placement.
- Potential dependents with relationship paths and observed/declared/inferred
  evidence. The map's **Include inferred paths** choice carries into the preview;
  inference remains excluded by default.
- Readiness observations: Incus read access, dependency coverage, alternate
  online cluster members or standalone continuity, console/access uncertainty,
  and reported recovery information.
- Explicit uncertainties, including partial discovery, unconfirmed references,
  missing placement, unmapped services, application health, failover, quorum,
  migration compatibility and destination capacity.
- A preparation, execution and recovery checklist. These are manual tasks, not
  buttons that execute maintenance. Existing management controls remain separate.

The overall result always requires human review. An online alternate member is
not proof that a workload can migrate. An empty dependent list is not proof of
zero impact. A stopped workload's baseline is preserved in the preview; the
checklist does not advise indiscriminately starting every workload afterward.

## Recovery information

The preview reads the existing Anvilonix Backups status integration. A backup
source must match the registered Incus API URL **and** certificate fingerprint,
consistent with the existing integration. Only relevant workload names, archive
timestamps and allowlisted run outcome values are projected. Tokens, source URLs,
archive paths, target configuration and raw errors are not returned.

Recovery status may be unavailable, unmatched, missing, ambiguous, aging, warning,
or reported. Archive freshness uses a fixed **24-hour planning reference**. This
is not a configured recovery policy or a substitute for the administrator's RPO.
Future archive timestamps and failed latest backup/remote-copy runs require
review. A reported archive does not establish successful restore, independent
storage, or application consistency. Incus snapshots and backups outside the
matched Anvilonix inventory are not checked.

The recovery lookup has an eight-second deadline and degrades to unknown when
unavailable. Topology retains its existing independent source deadlines. The
browser limits a preview request to 40 seconds and cancels it on close or refresh;
a late response cannot reopen or populate a closed preview.

## Freshness and personal notes

**Refresh preview** collects fresh information and resets checklist ticks. The
preview displays a warning when it is over five minutes old. Conditions may
change sooner: refresh immediately before maintenance.

**Download plan** exports JSON with the collection time, resource scope, evidence,
checks, uncertainties and checklist. Ticks are labelled as user-reported notes,
not automated verification. Notes live only in the open dialog and are cleared
on refresh or close. There is no persisted plan, approval or maintenance state.
Keep a downloaded copy and independent host access if the dashboard or gateway
itself could become unavailable during maintenance.

Operators and administrators can **Open Connection Doctor** with the selected
workload preselected, or server-only context for a host. Opening Doctor does not
run diagnostics; guest execution and full console testing retain their existing
explicit controls and permissions.

## API and validation

All signed-in roles can read:

`GET /api/servers/:serverId/topology/maintenance-plan?nodeId=host:member-name&includeInferred=false`

The response uses `schemaVersion: 1`, `readOnly: true` and `Cache-Control: no-store`.
Only hosts and workloads in a newly collected graph are accepted; removed targets
return 404 when discovery succeeded; unavailable inventory returns 503 with presence
explicitly unknown. Unsupported/invalid selections return 400, and unknown environments
return 404. `loadedInventoryComplete` concerns the loaded relevant inventory;
it does not establish complete knowledge of external dependencies.

Node tests cover host/VM scope, stopped baselines, standalone and last-member
limitations, partial discovery, unknown references, inferred paths, recovery
freshness/failures/correlation/redaction/deadlines and read-only authenticated
API behavior. Browser tests cover checklist/export/refresh, target-preserving
Doctor handoff, partial discovery, last-member warnings, preview age, and close
while a response is pending. Both suites gate release images.
