# Guided maintenance actions

Maintenance planning now connects to existing single-workload **stop/restart**
and administrator **cluster-member evacuation** workflows. From **Topology → Map**,
select a host or running workload, open **Plan maintenance**, and choose **Review
stop…**, **Review restart…**, or **Review evacuation…**. The same review opens
when using the existing single-workload stop/restart controls or cluster
Evacuate button.

The planning preview stays read-only. Choosing an action begins a separate
workflow; checklist ticks do not authorize it.

## Review and confirmation

1. Collect a fresh impact/readiness review for the exact environment, resource
   and action. Unknown inventory cannot be treated as zero impact. Workload
   stop/restart review requires Running state; evacuation requires a known Online
   cluster member and loaded member inventory. Standalone host shutdown is not
   offered.
2. Review potential dependents, source coverage, observations and uncertainties.
   Inferred IP paths are excluded. Type the exact resource name and acknowledge
   possible disruption. Cancel or Escape sends no maintenance action.
3. Continue to the existing final confirmation. Workloads retain the choice to
   create a recovery point first or continue without one. Evacuation retains its
   normal confirmation and the additional typed last-member warning when no
   other member reports Online. Fresh membership observations supplement the
   existing UI warning.
4. Submit the confirmed action through its existing API and audit path. The
   server checks the review again before invoking Incus. Failed or rejected
   actions are reported; they are never retried automatically.

Reviews do not establish migration feasibility, destination capacity, redundancy,
application availability or cluster quorum. Incus retains its own operation
semantics. There is no force-shutdown option in reviewed actions, and no host
reboot, restore, delete, or bulk-maintenance execution in this flow.

After a submitted action, [Maintenance follow-up](MAINTENANCE_FOLLOWUP.md) keeps
request outcome separate from state observations and human-reported service checks.
Records can be reopened under Topology → Maintenance history.

## Freshness and binding

The action-review GET issues a random, five-minute, single-use token bound to
username, server ID, resource ID, action and a server-side signature. The
signature includes the registered Incus endpoint and certificate fingerprint,
workload baseline/placement/devices, potential dependents, member inventory,
network/pool definitions and source availability. Routine collection/backup
timestamps and CPU/memory metrics do not invalidate it.

At submission the existing action route checks the current permission, consumes
the token, collects fresh inventory, and compares relevant conditions. A changed,
expired, reused or mismatched review fails before the Incus mutation. Last-member
evacuation additionally requires the explicit member-name confirmation in the
request. A failed attempt consumes the review, including an upstream failure;
start a fresh review rather than retrying the same operation blindly.

A recovery point may already have been created when a later validation rejects
the stop/restart. In that case the recovery point remains, and the maintenance
action does not run. A recovery point is not proof of recoverability after host
or pool loss.

These are point-in-time checks, not atomic infrastructure locks. Infrastructure
can still change after validation or while Incus processes an operation.

## Scope and compatibility

All signed-in roles retain read-only maintenance previews. Operators and admins
can review workload stop/restart; only admins can review or execute evacuation.
Token payloads are never included in downloaded read-only plans. Actions keep
their existing audit attribution; request bodies and review tokens are not logged
by the audit system.

This workflow augments interactive single-resource controls. Existing bulk,
GitOps, assistant and direct API workflows retain their own confirmation and
permission models. An action request with no maintenance review token retains
its existing API contract; supplying a token invokes the new validation.
This is not a mandatory review policy across every automation or API caller.

`GET /api/servers/:serverId/topology/maintenance-action-review?nodeId=inst:name&action=stop`
returns a non-cacheable plan, action, last-member flag, expiry and review token.
Only stop/restart on workloads and evacuation on cluster members are accepted.
The token is submitted as `maintenanceReviewToken` to the existing instance action
or member evacuation endpoint; reviewed last-member evacuation also submits
`confirmMember`. No new maintenance execution endpoint is introduced.

Tests use synthetic Incus clients and guests. API tests cover binding, permissions,
expiry, single-use, changing conditions, missing inventory, forced shutdown and
last-member confirmation. Browser tests exercise cancellation, final confirmation,
recovery-first restart, rejected placement drift, expiry, typed last-member
protection and existing row-menu integration. No real guest is stopped, restarted
or evacuated by these tests or deployment verification.
