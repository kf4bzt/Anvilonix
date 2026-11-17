# Infrastructure topology

Administrators open **Topology** in Dashboard’s sidebar, then select a shared Incus
connection. This read-only module uses the signed-in Control session through
`GET /api/workspace/servers/:serverId/topology`. Viewer/operator access to this
native administrator route remains denied. The underlying Control topology and
alert-context endpoints already exist; only Dashboard needs deployment.

The map includes hosts, storage pools, networks, instances, saved load balancers,
forward targets and declared services when those sources are available. Use the
resource picker or select a node with the mouse or Enter/Space to inspect details,
direct alerts, prerequisites, downstream consumers and direct edge evidence.
Zoom, drag to pan, Fit graph and Focus selected help navigate larger layouts.
Controls wrap on small screens and the inspector moves below the canvas.

All arrows point **prerequisite → consumer**:

| Treatment | Evidence |
| --- | --- |
| Cyan solid | Observed Incus configuration, such as placement or NIC attachments; does not establish live traffic or reachability |
| Cobalt dashed | Saved administrator declarations |
| Violet dotted | Address-based inference; hidden until Include inferred paths is enabled |
| Amber | Potential downstream impact for the selected node; dependency reachability, not an outage or failover prediction |
| Red numbered badge | Exact supported mapping of an alert signal to a node |
| Dashed node outline | Referenced resource with unconfirmed details |

Impact traversals preserve the weakest evidence on each path, exclude inferred
edges by default and handle cycles. Member storage alerts stay on the specific
member rather than asserting failure of an entire shared pool. Unsupported alert
subjects remain unmapped. Environment signals remain separate from node alerts.
Alerts predating an instance’s creation are not assigned to the replacement.

Source coverage, snapshot time and alert evaluation freshness stay visible.
Unavailable, partial, unknown or stale coverage must not be read as a healthy
fleet. No mapped alerts is not a health assertion. Refresh topology explicitly
reloads the snapshot; normal workspace polling also refreshes an active view
once its 30-second local cache expires. Refreshing retains the previous snapshot
with a loading label; a failed read clears the graph and offers a retry. Connection
changes and logout abort and invalidate pending browser results.

Dashboard projects a bounded allowlist of node details and omits raw configuration,
service URLs and upstream error text. Inventories over 300 entries per source,
2,000 nested references, 500 graph nodes or 2,000 graph edges are rejected with
an unavailable view rather than silently truncated. Alert inventories above
1,000 entries are explicitly marked partial. Responses use `Cache-Control: no-store`.

Control’s `public/topologyGraph.js` and `public/topologyAlertContext.js` are canonical.
After changing them, run `node deploy/ci/sync-topology.mjs` from the repository root.
CI checks the Dashboard copies with `--check` and gates both app images.
Graph building and alert mapping share these helpers; Dashboard owns its SVG
presentation and safe server response projection.

Graph and [maintenance preview](maintenance-preview.md) reads create no operations.
The maintenance preview can open existing migration and evacuation reviews;
submitting those separate confirmation forms creates their normal durable operations.
Administrators can manage [service declarations](service-declarations.md) through
separate reviewed changes. Recorded baselines and follow-up are available through [maintenance runs](maintenance-runs.md). Jarvis settings remain in Control.
