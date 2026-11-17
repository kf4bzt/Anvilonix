# Topology maintenance preview

Administrators open **Topology**, choose a connection, select a host, workload,
network or storage pool, then choose **Preview maintenance** in the node inspector.
The preview reads a fresh graph and alert context through the signed-in Control
session. It creates no jobs, approval records or infrastructure changes.

The preview shows:

- Workloads in scope and their reported baseline status and placement.
- Potential downstream impact and prerequisites, with each path’s evidence.
- Incomplete sources, unconfirmed resources and unknown host placement.
- Target/downstream, prerequisite, environment and unmapped alert signals, with
  coverage and evaluation freshness shown separately.
- Unassessed recovery, migration, application health, failover and quorum risks.
- A prepare/perform/verify checklist for the operator.

Arrows still mean prerequisite → consumer. Inferred paths stay excluded unless
**Include inferred paths** is selected. A path retains its weakest evidence;
cycles cannot add the target to its own downstream impact. Empty impact or no
mapped alerts does not establish safety. External and undeclared dependencies
may be missing even when all loaded sources are available. Backup/snapshot
inventory and restore success are not checked by this preview.

For a known workload in a confirmed cluster, **Open migration review** opens the
existing workflow and reads current identity, destination choices and placement.
For a known online cluster member, **Open evacuation review** reads its current
member state and workloads. Standalone, unknown and unconfirmed hosts do not
get evacuation shortcuts. Network and pool previews have no direct mutation;
cluster workload rows can open their own migration reviews.

Opening a review submits no infrastructure action. The operator must still
complete its existing exact-name/UUID/mode confirmation form. Its server-issued
review identifier accompanies the submission; the preview itself grants no
permission. Existing role, session, connection, expiry and operation checks remain
in force. Restoration also retains its existing review identifier on submission. Resources
dialog member buttons bind when their inventory is rendered, so both existing
evacuation and restoration forms open without waiting for a workspace refresh.

Selection, inference changes, connection changes, graph refresh and logout clear
and abort the prior preview. Late responses cannot replace the current context.
A failed preview clears its result and offers a retry. Handoffs reject previews
older than three minutes or with an invalid check timestamp or one more than a minute in the future; the separate
action review still reads live state. Preview results are not persisted automatically. **Record maintenance run** separately captures a fresh baseline and preparation notes; see [maintenance runs](maintenance-runs.md).

Implementation: `GET /api/workspace/servers/:serverId/topology/maintenance-preview`
accepts `nodeId` and optional `includeInferred=true|false`. It validates inputs
before reads, is administrator-only, sends `Cache-Control: no-store`, and derives
its result from Dashboard’s existing bounded, sanitized topology projection.
Plans with more than 2,000 total path steps are rejected rather than truncated.
Control is unchanged; only Dashboard needs deployment. This endpoint intentionally
supports network and pool targets in addition to hosts/workloads; it does not use
Control’s host/workload-only maintenance-plan endpoint or claim its recovery checks.

Validation covers input/role rejection, all four target types, unavailable sources,
unknown placement, inferred/cyclic dependencies, alert freshness, privacy, the
real Control HTTP producer, 320/390/1440-pixel layouts, cancelled reads and existing
review submissions with synthetic infrastructure only.
