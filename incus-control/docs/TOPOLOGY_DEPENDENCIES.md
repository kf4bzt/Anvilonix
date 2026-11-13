# Dependency-aware topology

Open **Topology → Map** for the selected Incus environment. Overview contains
the summary; the Map tab holds the graph and all its controls. Select a resource on the
map or in the Resource selector. The details pane lists its prerequisites
(**Depends on**) and transitive consumers (**Potentially affected**), including
path length and evidence. **Show potential impact** highlights the selected
resource and its consumers, and dims unrelated resources. Selecting, hovering,
and toggling impact preserve node positions. Fit all, Focus selected, scoped
wheel zoom, spacing, and fullscreen remain available.

Arrows point **prerequisite → consumer**. This is a read-only dependency preview;
it does not stop workloads, change routing, or run a fault simulation. Potential
impact is reachability through known relationships, not an outage prediction.
Redundancy, failover, replication, and application health are not evaluated.
A shared cluster storage pool is not modelled as depending on an individual
cluster member.

Select a host or workload and choose **Plan maintenance** for a fresh, read-only
impact/readiness preview and checklist. See [Maintenance planning](MAINTENANCE_PLANNING.md).

The **Health** tab and optional **Show alert signals** map badges connect existing
alerts to exact resources and prerequisite paths. See
[Dependency-aware alert context](TOPOLOGY_ALERT_CONTEXT.md) for freshness and limits.

## Evidence and discovery

- **Observed (solid):** Incus instance placement, expanded NIC network/parent and
  disk pool references (including inherited profile devices), OVN uplink network
  references, and configured network forwards. A parent-only NIC is scoped to
  its hosting member; separate hosts' same-named interfaces are not merged.
- **Declared (dashed):** saved load balancer network, backing instance and backend
  configuration, plus administrator-declared service dependencies. Configuration
  does not establish that a service is reachable.
- **Inferred (dotted):** an exact target IP matches exactly one loaded workload
  on the same named network. Ambiguous matches are reported and excluded.
  Inferred paths are excluded from dependency traversal and impact by default;
  **Include inferred paths** explicitly includes them. Any path containing an
  inferred edge remains labelled inferred.

Configured addresses with no verified workload mapping remain endpoint nodes.
Missing pool, member, network, and declared resource references remain visible
as unknown resources. Unknown placement is excluded from host-impact paths.
Unavailable discovery sources are identified above the map; successful sources
are preserved. An empty result from an unavailable source does not prove that
there are no dependencies. The snapshot time describes collection, not a
continuous availability check. Use Refresh to collect again.

The map covers one registered Incus environment (standalone server or cluster).
It does not automatically discover Nginx Proxy Manager, public DNS, public URL
routes, cross-environment dependencies, or backup/recovery relationships. These
external service relationships can be documented with declarations.

## Service declarations

Administrators can choose **Declare service**, enter a name and optional public
HTTP(S) URL, and select one or more dependency resources. Selecting a resource
before opening the form preselects it. For example, declare “Public portal” as
depending on both the application VM and the NPM VM, or declare a gateway
service first and have public services depend on it.

Declarations can be edited or removed from their node details. Removing a
declaration changes only the map; remaining references to it become explicit
unknown nodes. Service URLs are links only: the server does not resolve, fetch,
or probe them. Credentials, query strings and fragments are rejected. URL links
open in a separate tab with `noopener noreferrer`.

Declarations persist in `topology-declarations.json` within the application's
existing data directory/volume. Include that file in application data backups.
Writes are serialized and replaced atomically, and a corrupt file is preserved
rather than overwritten. Each declaration belongs to one registered server ID.
All signed-in roles can view topology; only administrators can create, update,
or remove declarations. Limits are 500 declarations per environment, 50
prerequisites per declaration, and 80 characters per service name.

## API and validation

`GET /api/servers/:serverId/topology` returns a versioned (`schemaVersion: 1`),
non-cacheable snapshot with source status and collection timestamps. Independent
sources have eight-second deadlines. The snapshot projects relationship data;
it does not return raw Incus configuration, host bind-mount paths, load balancer
environment variables, certificate material, or upstream error messages.

Declaration CRUD uses POST `/api/servers/:serverId/topology/services` and
PUT/DELETE `/api/servers/:serverId/topology/services/:id`. The API enforces role,
server scope, URL and dependency validation and rejects direct self-dependencies.
Transitive cycles are safe to traverse and never include the selected resource
in its own potential impact set.

The Node suite covers graph direction, confidence propagation, cycles, unknown
resources, source failures/deadlines, safe projection, persistence, role checks,
and server isolation. Browser tests run the real app through the synthetic
reverse-proxy fixture and cover member impact, opt-in IP inference, stable map
positions, partial discovery, and service declaration CRUD/persistence. The
release image requires both Node and browser suites to pass.
