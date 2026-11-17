# Host failure simulation and N-1 readiness

Administrators open **Topology**, select a host, choose a memory reserve and then
**Simulate failure**. The panel models an *unplanned* loss of that host right now.
It moves, restarts and queues nothing.

For each workload placed on the host, it shows one outcome:

| Outcome | Meaning |
|---|---|
| **Needs restore** | The root disk is on a pool local to the failed host (dir, btrfs, zfs, lvm, …), or the server is standalone. The data returns only with the host or from backup. The row shows the latest reported backup and run status. Restore success is not verified. |
| **Pinned device** | A GPU, USB, PCI, `unix-*` or physical/SR-IOV NIC device is attached, so the workload cannot start elsewhere unchanged. |
| **No capacity** | Shared storage, but no surviving member has enough free memory after the reserve. |
| **Unknown** | Devices, pool, memory demand or survivor readings are unavailable. Unknown is never treated as safe. |
| **Relocatable** | Shared storage (ceph, cephfs, linstor, truenas, lvmcluster) and a survivor with room. Incus does not restart workloads automatically: an operator would move and start it. |

Placement packs running relocatable workloads by memory, largest first, each onto
the survivor with the most free memory. Demand is `limits.memory`, with percentages
resolved against the failed host. Without a limit, demand is 125% of current use,
marked *estimated*. CPU never blocks placement. The panel shows each survivor's
projected vCPU ratio and warns above 4:1.

Declared services that depend on the host take the worst outcome of the
displaced workloads they depend on. They show as *Down with host* when they depend
on the host itself. Quorum is assessed from members with the `database` role. It is
*lost* when half or fewer of them would survive, and *unknown* when roles are not
reported. Inferred (IP-matched) paths follow the topology's inference toggle.

**N-1 readiness** appears in Overview → Infrastructure confidence. It runs the same
model for every online member (at most 16) and names the worst single-host failure.
It refreshes at most every five minutes, or when you choose **Refresh signals**.

## Implementation

The model runs in Control:
- `lib/failureSimulation.js`
- `GET /api/servers/:serverId/topology/failure-simulation?member=&reservePercent=&includeInferred=`
- `GET …/failure-readiness`

Both routes make one fresh topology read with the opt-in capacity data
(`buildTopologySnapshot({ includeCapacity: true })`):
- per-instance memory/CPU limits, memory use and device types (`type`/`nictype` only)
- member database roles
- per-host `/1.0/resources`

They also read reported recovery metadata from Anvilonix Backups. Neither route
writes anything, and the public topology response is unchanged.

The Dashboard proxies both routes, for administrators only and with no caching:
- `lib/failureSimulation.js` validates and bounds the response.
- `public/workspace/failure-ui.js` renders the inspector panel.
- `renderReadiness` in `insights-ui.js` renders the Overview card.

A Dashboard paired with an older Control reports that Control needs an update.
**Deploy Control first**, then Dashboard.

Not modelled: migration itself, device or architecture compatibility, application
start-up, multi-host or network/shared-pool failures, and any automatic recovery.

Tests: Control `test/failure-simulation.test.js`; Dashboard `test/failure-simulation.test.js`.
