# Host Failure Simulation — Design

**Date:** 2026-11-17
**Status:** Implemented 2026-11-17 (see "As built" at the end; user doc: `anvilonix-dashboard/docs/failure-simulation.md`)
**Apps:** `anvilonix-dashboard/` (all new logic); `incus-control/` (two extra projected fields, see "Required Control change")

## Summary

The topology maintenance preview answers "what depends on this host if I take it
down on purpose?". It deliberately leaves capacity, storage locality and quorum
"unassessed". Host failure simulation answers the unplanned question: **if this
cluster member died right now, which workloads could be brought back elsewhere,
which would need a restore from backup, and which declared services would be
down until then?**

It is read-only, computed from data the Dashboard already reads, and produces no
jobs, approvals or infrastructure changes. A fleet-level **N-1 readiness** card
runs the same simulation for every online member and reports the worst case.

## Why

No competing Incus/LXD front end, and not Proxmox VE, tells an operator ahead of
time whether a host loss is survivable. Proxmox HA restarts guests after the
fact, if it was configured correctly; it does not explain beforehand that a guest
on local storage cannot come back. Our topology, service declarations and
recovery metadata already give us the necessary inputs.

## Inputs (all existing)

| Input | Source today |
|---|---|
| Topology graph, dependents of `host:<member>`, declared services | `lib/topology.js` (`readTopology`) and `topologyDependencies` |
| Per-member `cpuTotal`, `memoryTotal`, `memoryUsed` | Monitoring snapshot `nodes[]` (Control `collectFleet`), read by `lib/monitoring.js` |
| Per-workload `node`, `status`, `cpuAllocated`, `memoryAllocated`, `memoryUsed`, `pool`, `diskAllocated` | Monitoring snapshot `workloads[]` |
| Pool driver, `shared` flag, per-node capacity | Monitoring snapshot `storage[]` |
| Cluster members and status | Topology snapshot `members[]` |
| Instance devices (GPU, USB, `unix-*`, physical NICs) | Topology instance projection, which needs a new field (see "Required Control change") |
| Latest backup age and last run status | Control maintenance-plan recovery projection (`collectMaintenanceRecovery`) |
| Last restore drill result | Restore drills spec (once delivered); "not drilled" until then |

The Monitoring and topology snapshots are fetched together. If their timestamps
are more than 3 minutes apart, or either source is partial, the result is marked
**incomplete** and lists the missing sources. Incomplete data is never treated as
"fits".

## Model

For a failed member `F`, survivors are `S = online members − F`.

### 1. Classify each displaced workload (running on `F`)

The first rule that matches decides the outcome:

1. **Unknown.** Placement, limits or storage are unknown, or the source is partial.
2. **Pinned device.** A GPU, USB, `unix-char`/`unix-block` or `nic` with `nictype=physical|sriov` is attached. The workload cannot start elsewhere unchanged.
3. **Needs restore.** The root disk is on a pool that is not `shared` (dir, btrfs, zfs, lvm on `F`). The data lives on the dead host. This row shows the backup age, last run status and last drill result from the recovery projection.
4. **Relocatable.** The root disk is on a shared pool (ceph, cephfs, linstor, …), so the workload is a candidate for placement on a survivor.

Stopped workloads are listed separately as "not running, not displaced". They are
still shown under *needs restore* when they sit on local storage, because the data
is still lost.

### 2. Place relocatable workloads (memory first-fit-decreasing)

- **Demand** is `memoryAllocated` when `limits.memory` is set. Otherwise it is `memoryUsed × 1.25` and the row is labelled *unbounded*. With neither value, the row moves to **Unknown**.
- **Free memory per survivor** is `memoryTotal − memoryUsed − reserve`. The reserve defaults to 10% of `memoryTotal` and can be set per request (0–50%).
- Workloads are sorted by demand (largest first) and each goes to the survivor with the most free memory that fits. This is first-fit-decreasing and is deterministic.
- A workload that fits nowhere is **relocatable, no capacity**.
- CPU is reported but never blocks placement. The result shows each survivor's projected vCPU allocation ratio and warns above 4:1.
- Storage capacity matters only for shared pools, which already hold the data, so placement does not check it.

Survivors' storage pressure (for example a shared pool above 85%) is shown as context.

### 3. Cluster quorum

Incus keeps its database on members with the `database` role (up to three
voters). The simulation reports:

- **Quorum kept:** more than half of the `database` members survive.
- **Quorum lost:** the cluster API becomes unavailable on survivors. Every workload outcome is then qualified with "until quorum is restored". This is shown as the top finding.
- **Unknown:** roles are unavailable. This needs `roles` in the member projection (see "Required Control change").

A standalone server gives a degenerate result: every running workload *needs
restore* and the finding recommends off-host backups and drills.

### 4. Service impact

For every declared service reachable from `host:F` via `topologyDependencies`, the
worst outcome among the workloads it depends on decides the service outcome:

`needs restore` > `pinned` > `no capacity` > `unknown` > `relocatable` > `unaffected`

Inferred (IP-matched) paths follow the same opt-in toggle as the maintenance
preview.

## Output

`GET /api/workspace/servers/:serverId/topology/failure-simulation?member=<name>&reservePercent=10&includeInferred=false`

```jsonc
{
  "schemaVersion": 1, "readOnly": true, "generatedAt": "…", "snapshotAt": "…", "monitoringAt": "…",
  "complete": false, "incompleteSources": [{ "name": "monitoring", "status": "unavailable" }],
  "member": "lab03", "survivors": ["lab02", "lab04"],
  "quorum": { "status": "kept", "databaseMembers": 3, "surviving": 2 },
  "summary": { "displaced": 9, "relocatable": 3, "noCapacity": 1, "needsRestore": 4, "pinned": 0, "unknown": 1,
               "services": { "total": 6, "down": 2, "degraded": 1, "unaffected": 3 } },
  "workloads": [{ "name": "web01", "outcome": "needs-restore", "pool": "local", "demandBytes": 2147483648,
                  "unbounded": false, "placement": null,
                  "recovery": { "latestBackupAt": "…", "lastRunStatus": "success", "lastDrill": null } }],
  "survivorLoad": [{ "name": "lab02", "memoryFreeBefore": 0, "memoryFreeAfter": 0, "vcpuRatioAfter": 2.5 }],
  "services": [{ "id": "…", "label": "Git", "outcome": "needs-restore", "via": ["web01"] }],
  "uncertainties": ["…"]
}
```

The endpoint is administrator-only, sends `Cache-Control: no-store`, validates
inputs before reading, and rejects plans above the same 2,000 path-step limit as
the maintenance preview.

**N-1 readiness:** `GET …/topology/failure-readiness` runs the simulation for each
online member (at most 16) from one pair of snapshots. It returns a per-member
summary and the worst member.

## UI

- **Topology → host inspector:** a **Simulate failure** button next to *Preview maintenance*. The result panel has a summary strip (displaced / relocatable / needs restore / services down), workload and service tables, a quorum banner, survivor load bars before and after, and uncertainties. *Needs restore* rows link to the Protection recovery points for that instance (and later to *Run drill*).
- **Overview → N-1 readiness card:** "If any one host fails: worst case **lab03**, 4 workloads need restore, 2 services down." This is a read-only card refreshed with the overview poll, at most once per 5 minutes.
- The same request lifecycle as the maintenance preview: changing the selection aborts the old request, and late responses cannot replace the current context.

## Uncertainties stated in every result

- This is a model, not a test. Live migration, device compatibility, image/architecture constraints and application start-up are not exercised.
- Incus does not restart workloads automatically when a member fails. *Relocatable* means an operator could move and start the workload, for example with an evacuation or move once the member is marked offline.
- Memory demand without `limits.memory` is an estimate from current use.
- Services and dependencies outside the declarations may be missing.

## Testing

- Unit (`test/failure-simulation.test.js`), using synthetic fixtures only:
  - Each classification rule and the rule order.
  - First-fit-decreasing placement, including determinism, ties and the reserve.
  - Unbounded demand.
  - Quorum kept, lost and unknown.
  - The standalone case.
  - Service worst-outcome propagation, including inferred paths on and off.
  - Snapshot skew and partial sources giving `complete: false`.
  - Input and role rejection.
- Browser test: the inspector panel and the N-1 card at 320, 390 and 1440 px; cancelled reads.
- Live: compare the result for one lab member with a manual review of its workloads and pools.

## Out of scope (v1)

- Any automatic action, including an opt-in "HA-lite" restart policy. That is a later spec, which would build on this model and use the existing evacuation review.
- Multi-member failure, network or uplink failure, and shared-pool (Ceph) failure.
- Placement constraints beyond memory (CPU pinning, NUMA, architecture differences between members).

## Required Control change (small, backward compatible)

`incus-control/lib/topologySnapshot.js` currently projects members as only
`{name, status}` and instances with only `storage` and `addresses`. Add:

- `instances[].devices`: a bounded list (≤ 64 entries) of `{type, nictype}`, taken from the expanded devices, with no other properties. The *pinned* rule needs it.
- `members[].roles`: a filtered list of known Incus role strings. Quorum needs it.

Until the Dashboard reads a Control version that includes these fields, *pinned* is evaluated as **unknown** and quorum as **unknown**. Deploying Control first is then safe.

## As built (2026-11-17)

These differences from the design above were made during implementation:

- **The model runs in Control, not the Dashboard.** Control is where one fresh read can combine the inventory, per-host `/1.0/resources` and Anvilonix recovery metadata under the signed-in user's session. The Monitoring snapshot was not used: it is optional, uses a service account, and polls on its own schedule, which would cause snapshot skew. Control routes: `GET /api/servers/:id/topology/failure-simulation` and `…/failure-readiness`. Dashboard proxies them at `/api/workspace/servers/:id/topology/failure-*`.
- **Capacity data is opt-in on the topology snapshot** (`includeCapacity`): instance `capacity {memoryLimit, memoryUsed, cpuAllocated, devices[{type,nictype}]}`, member `roles` and `hostResources[]`. The public `GET …/topology` response is unchanged.
- **Rule order:** *needs restore* (local pool, or standalone) is decided before *pinned*, because the data is lost either way. The pinned set also includes `pci`, `infiniband` and `unix-hotplug`.
- **A workload that fits no survivor while some survivors have no readings** is *unknown*, not *no capacity*.
- **A service outcome of `direct`** ("Down with host") is used when a service depends on the host without going through a displaced workload.
- **The N-1 card sits inside Overview → Infrastructure confidence** and shares its connection selector.
- **Browser specs:** `browser-tests/failure-simulation.spec.mjs` covers the panel at 320, 390 and 1440 px, the error state, and the N-1 card. Restore-drill results are not shown yet; they will be once drills exist.
