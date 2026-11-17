# Incus Control parity audit — 2026-10-26

Question: what can Incus Control do that the Dashboard cannot, and which of those gaps should the next Dashboard build close? Method: every route declared in Control (`incus-control/routes/*.js` and `server.js`, 156 in total) was matched against the Control paths the Dashboard's server code calls, then the unmatched ones were checked by hand and against Control's own UI headings. Usage was judged from counts in Control's live data (never contents).

## Summary

| | Routes | Meaning |
|---|---|---|
| Covered by Dashboard | 86 | Dashboard calls them (instances, power, consoles, create/delete/rename, resources, root disk, network interfaces, profiles, bridges, pools, checkpoints, guest network/storage, startup, readings, backups trigger, alerts, users, servers, cluster read, remote images) |
| Superseded or internal | 22 | Older routes replaced by reviewed ones (`disk`, `nics`, `net-config`, generic `snapshots`), form schemas, Control's own UI feeds (`overview`, `dashboard-snapshot`), Monitoring/Backups feeds the Dashboard reads from those apps directly, `metrics`, `readyz`, and Control's legacy template store (empty) |
| Real gaps | 48 | Grouped and ranked below |

## Ranked gaps

**Tier 1: quick wins (small, low risk, high daily value)**

1. **Acknowledge alerts** (`POST /api/alerts/:key/ack`). Dashboard shows alerts but cannot acknowledge them; Control has 3 active alerts, none acknowledged. One button on each alert row.
2. **Change your own password** (`PUT /api/me/password`). Today only an administrator can reset a password (Administration → Users). Every signed-in user, including the new viewer and operator accounts, should be able to change their own. Uses the user's own Control session.
3. **Update visibility** (`GET /api/updates`, `POST /api/updates/rescan`, `POST …/instances/:name/check-updates`). Control already tracks the latest Incus version, daemon versions, image freshness and guest updates (its update store is populated), and two alert rules depend on it. Show it read-only on Overview/Infrastructure, with a rescan button.

**Tier 2: host maintenance (high value, needs the reviewed-change pattern)**

4. **Evacuate and restore a cluster member** (`POST …/cluster/members/:member/evacuate|restore`). This is what you do before rebooting or upgrading an Incus host, and the cluster has three members. Needs a review showing which instances will move or stop, exact-name confirmation and a durable operation (it is long-running, so it also benefits from reconciliation).
5. **Move an instance to another member** (`POST …/instances/:name/move`). Balancing and targeted maintenance. Same review pattern; stopped versus live migration must be explicit.

**Tier 3: day-two instance operations (medium value, moderate size)**

6. **Proxy ports after deployment** (`GET/POST/DELETE …/instances/:name/ports`). Deploy sets published ports at creation, but they cannot be listed, added or removed afterwards in Dashboard. Relevant to the Gateway work as well.
7. **Live log follow — delivered** (`POST …/instances/:name/logs/follow`, a WebSocket). Dashboard now provides console follow/pause/resume, local search, and captured-tail download through a session-bound read-only gateway. Container/QEMU files remain snapshots. See [live logs](live-logs.md).
8. **Automatic snapshot schedules and snapshot expiry — delivered** (`PUT …/snapshot-schedule`, `PUT …/snapshots/:snap/metadata`). Dashboard now provides reviewed automatic schedule and future-expiry policy overrides under Snapshots → Schedule & retention. Retained snapshots also offer reviewed expiry-date editing and Keep indefinitely through conditional Incus updates. See [local snapshots](local-snapshots.md).
9. **Local images and prune — delivered** (`GET …/images/local`, `POST …/images/prune`). Dashboard connection controls now provide local image inventory and reviewed cleanup of cached, unaliased images without reported all-project instance base-image references. Exact fingerprints, connection confirmation, stale-inventory checks and durable operation history are included. See [local images](local-images.md).

**Tier 4: insight (read-only, small to medium)**

10. **Infrastructure confidence, recommendations and health — delivered** (`GET …/confidence`, `GET/PUT /api/operations/recommendations`, `GET …/health`). Overview now provides per-connection confidence, all eight signal scores and evidence coverage, placement risk, endpoint health/storage and advice. Recommendation dismissal/reopening changes only the signed-in user’s visibility preference. See [infrastructure confidence](infrastructure-confidence.md).

11. **Infrastructure topology — read-only view delivered**. Dashboard’s Topology module uses Control’s existing snapshot and alert-context APIs, with synchronized graph semantics, source coverage, dependency evidence and potential impact exploration. Service declarations and maintenance actions remain in Control. See [Infrastructure topology](infrastructure-topology.md).

**Keep in Control, or drop (not recommended for the Dashboard now)**

- **Jarvis assistant** (13 routes: chat, actions, config, policy, usage). Configured with OpenRouter and used 3 times. It holds an LLM provider key and its own approval flow; porting it is large and security-sensitive for little use. Keep it in Control, or decide to retire it.
- **GitOps config and drift** (9 routes). No GitOps state exists in Control's data, so it has never been set up. Candidate to remove from Control rather than port.
- **Cluster setup** (enable clustering, add or remove members, refresh a server fingerprint; 4 routes). Rare, one-time and high-risk; fine to keep in Control.
- **Ceph health and configuration** (1 route plus UI). Only relevant if Ceph pools are used; the pools seen so far are Btrfs.
- **Send digest now** (1 route). Deliberately left in Control in the alert work.

## Recommended next Dashboard milestone

Tier 1 (all three) plus Tier 2 (evacuate/restore and move). Together they cover the daily signals you cannot act on today (alerts, updates, your own password) and the one maintenance task that still forces you into Control (taking a host out for a reboot). Tier 1 is Dashboard and Control-route reuse only; Tier 2 follows the same review, exact-name, durable-operation and reconciliation pattern as the rest of the native tools, and gets two new reconciliation verifiers (member state, instance location).

After that milestone, the remaining daily reasons to open Control's own UI would be Tier 3 and Jarvis. Closing Tier 3 makes it realistic to keep Control's UI only as a fallback.

## Not covered by this audit

Control features reached only through WebSockets beyond the console, terminal and log follow; the Monitoring, Deploy and Backups UIs (separate apps, partially audited by earlier work); and whether each Tier 3/4 item is wanted. That last one is a product decision, not a code fact.
