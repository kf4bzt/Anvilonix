# Incus Control parity audit — baseline 2026-10-26, status updated 2026-11-17

Question: what can Incus Control do that the Dashboard cannot, and which of those gaps should the next Dashboard build close? Method: every route declared in Control (`incus-control/routes/*.js` and `server.js`, 156 in total) was matched against the Control paths the Dashboard's server code calls, then the unmatched ones were checked by hand and against Control's own UI headings. Usage was judged from counts in Control's live data (never contents).

The route counts below are the original audit baseline, not a current recount. The delivered statuses and next-step notes were updated on 2026-11-17.

## Automated audit (2026-11-17)

`node deploy/ci/parity-audit.mjs` now replaces manual recounts. It reads every
route declared in `incus-control/routes/*.js` and `server.js`, then looks for
Dashboard server code that calls each one. With `--check` (CI job
`test:control-dashboard-parity`), it fails when a Control route has no Dashboard
evidence and no reviewed reason in `deploy/ci/parity-allowlist.json`, or when an
allowlist entry is stale.

Evidence is a path-fragment match that ignores HTTP methods. It guards against
new Control routes being missed; it does not prove complete coverage.

| | Routes |
|---|---|
| Declared by Control | 168 |
| Dashboard evidence | 113 |
| Port planned: GitOps (Phase C) | 11 |
| Superseded by a newer route the Dashboard uses | 11 |
| Control UI feed or form schema (retired with Control's UI) | 9 |
| Called through a computed path (checked by hand) | 7 |
| Machine endpoint (`/metrics`, `/readyz`, monitoring integration) | 3 |
| Not ported on purpose: refresh fingerprint | 1 |

**Phase B (Jarvis) is ported (2026-11-17):** see [Jarvis](jarvis.md). Approve and reject are called through a computed path.

**Phase A is complete (2026-11-17).** Network forwards and load balancers were
fixed or redesigned and ported. The Dashboard now also provides:
- Connection Doctor: **Diagnose** on each connection.
- Ceph health: in Resources, when a Ceph pool exists.
- Reviewed **Enable clustering** for standalone servers.
- **Send digest now** in alert settings.

Not ported:
- **Refresh fingerprint** re-pins whatever certificate the server presents.
  Use Edit connection with an independently verified fingerprint instead.
- **Connection Doctor's WebSocket tickets** test the browser → Control path,
  which the Dashboard does not use.
- **Control's guided maintenance review**: the Dashboard's maintenance preview
  hands off to its own reviewed migration and evacuation flows instead.
- **Template from an existing instance** is replaced by [golden images](golden-images.md)
  (2026-11-19). Control's version copied only settings, so copies started from the plain
  base image; Create image publishes the instance's disk, with its packages and files.

Run the script for the current list.

## Dashboard calls with no Control route (found 2026-11-17)

The script also checks the reverse direction: every static path fragment the
Dashboard's server code sends must appear in Control's route or WebSocket code,
or have a reviewed reason under `dashboardCalls` in the allowlist.

That check found Dashboard features whose Control routes were never committed.
They existed only in hand-built images that are no longer available, and no
Control release built from `main` has had them:
- **All restored on 2026-11-17** from the helpers and tests left on `wip/unwired-features`, with the missing routes and Incus client methods added (ETag reads and `If-Match` writes):
  - managed bridges (`routes/networkBridges.js`)
  - network addresses, profile limits, resource profiles, network interfaces, root disk and VM state quota, and startup settings (`routes/reviewedResources.js`)
  - the SPICE graphical console (`lib/spiceGateway.js`, mounted with its WebSocket handler)

No Dashboard call is currently missing from Control; CI fails if one appears.
These routes ship in Incus Control 0.2.0-alpha.56. They are rebuilt from the
original helpers and tests, but have not yet been exercised against a live Incus
server.

## Historical baseline

| | Routes | Meaning |
|---|---|---|
| Covered by Dashboard | 86 | Dashboard calls them (instances, power, consoles, create/delete/rename, resources, root disk, network interfaces, profiles, bridges, pools, checkpoints, guest network/storage, startup, readings, backups trigger, alerts, users, servers, cluster read, remote images) |
| Superseded or internal | 22 | Older routes replaced by reviewed ones (`disk`, `nics`, `net-config`, generic `snapshots`), form schemas, Control's own UI feeds (`overview`, `dashboard-snapshot`), Monitoring/Backups feeds the Dashboard reads from those apps directly, `metrics`, `readyz`, and Control's legacy template store (empty) |
| Real gaps | 48 | Grouped and ranked below |

## Enhancement status

**Tier 1: quick wins (small, low risk, high daily value)**

1. **Acknowledge alerts — delivered**. Administrators can acknowledge current alerts from Overview and Monitoring. See [alerts, updates and password](tier1-alerts-updates-password.md).
2. **Change your own password — delivered**. Every signed-in role can change its own Control password. See [alerts, updates and password](tier1-alerts-updates-password.md).
3. **Update visibility — delivered**. Administrators can inspect Incus/image/guest updates, rescan and request per-instance checks. See [alerts, updates and password](tier1-alerts-updates-password.md).

**Tier 2: host maintenance (high value, needs the reviewed-change pattern)**

4. **Evacuate and restore a cluster member — delivered**. Existing member workflows use current-state reviews, exact-name confirmation, session/connection-bound review identifiers and durable operations. The topology preview can open an evacuation review for a loaded online cluster member.
5. **Move an instance to another member — delivered**. Migration has destination/mode selection, instance UUID confirmation and a session/connection-bound review. The topology maintenance preview can open this workflow for workloads in scope.

**Tier 3: day-two instance operations (medium value, moderate size)**

6. **Proxy ports after deployment — delivered**. Instance settings provide proxy-port inventory and reviewed add/remove workflows; these are no longer a Dashboard gap.
7. **Live log follow — delivered** (`POST …/instances/:name/logs/follow`, a WebSocket). Dashboard now provides console follow/pause/resume, local search, and captured-tail download through a session-bound read-only gateway. Container/QEMU files remain snapshots. See [live logs](live-logs.md).
8. **Automatic snapshot schedules and snapshot expiry — delivered** (`PUT …/snapshot-schedule`, `PUT …/snapshots/:snap/metadata`). Dashboard now provides reviewed automatic schedule and future-expiry policy overrides under Snapshots → Schedule & retention. Retained snapshots also offer reviewed expiry-date editing and Keep indefinitely through conditional Incus updates. See [local snapshots](local-snapshots.md).
9. **Local images and prune — delivered** (`GET …/images/local`, `POST …/images/prune`). Dashboard connection controls now provide local image inventory and reviewed cleanup of cached, unaliased images without reported all-project instance base-image references. Exact fingerprints, connection confirmation, stale-inventory checks and durable operation history are included. See [local images](local-images.md).

**Tier 4: insight (read-only, small to medium)**

10. **Infrastructure confidence, recommendations and health — delivered** (`GET …/confidence`, `GET/PUT /api/operations/recommendations`, `GET …/health`). Overview now provides per-connection confidence, all eight signal scores and evidence coverage, placement risk, endpoint health/storage and advice. Recommendation dismissal/reopening changes only the signed-in user’s visibility preference. See [infrastructure confidence](infrastructure-confidence.md).

11. **Infrastructure topology — read-only view delivered**. Dashboard’s Topology module uses Control’s existing snapshot and alert-context APIs, with synchronized graph semantics, source coverage, dependency evidence and potential impact exploration. Service declarations and maintenance actions remain in Control. See [Infrastructure topology](infrastructure-topology.md).

12. **Topology maintenance preview — delivered**. Hosts, workloads, networks and pools have a fresh read-only impact preview with dependency evidence, source gaps, alert freshness and a prepare/perform/verify checklist. Recovery and migration readiness remain unassessed. Existing action reviews remain separate. See [maintenance preview](maintenance-preview.md).

13. **Service dependency management — delivered**. Topology now provides a filtered prerequisite picker, before/after review, exact-label confirmation, incoming-reference deletion warnings and atomic environment revision checks in Control. See [service declarations](service-declarations.md).

14. **Maintenance runs and post-maintenance verification — delivered**. Administrators can record fresh metadata-only baselines, save preparation and manual follow-up checks, and compare captured state/placement with identity and endpoint guards. Existing infrastructure actions remain separate. See [maintenance runs](maintenance-runs.md).

**Keep in Control, or drop (not recommended for the Dashboard now)**

- **Jarvis assistant** (13 routes: chat, actions, config, policy, usage). Configured with OpenRouter and used 3 times. It holds an LLM provider key and its own approval flow; porting it is large and security-sensitive for little use. Keep it in Control, or decide to retire it.
- **GitOps config and drift** (9 routes). No GitOps state exists in Control's data, so it has never been set up. Candidate to remove from Control rather than port.
- **Cluster setup** (enable clustering, add or remove members, refresh a server fingerprint; 4 routes). Rare, one-time and high-risk; fine to keep in Control.
- **Ceph health and configuration** (1 route plus UI). Only relevant if Ceph pools are used; the pools seen so far are Btrfs.
- **Send digest now** (1 route). Deliberately left in Control in the alert work.

## Next candidates

The original Tier 1–4 items above are delivered. The topology maintenance preview is also delivered; it does not execute a maintenance plan or persist approval.

Service declaration management and maintenance-run follow-up are now delivered in Dashboard using Control’s persistence and APIs. Further work requires a fresh prioritization of the remaining deferred features and operational feedback; this audit does not identify another unimplemented daily workflow as already approved.

The deferred features above remain product decisions; this update does not claim a fresh audit of all Control routes.

## Not covered by this audit

Control features reached only through WebSockets beyond the console, terminal and log follow; the Monitoring, Deploy and Backups UIs (separate apps, partially audited by earlier work); and whether each Tier 3/4 item is wanted. That last one is a product decision, not a code fact.
