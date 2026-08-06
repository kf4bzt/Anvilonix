# Ceph Storage Overview — Design Spec

## Problem

Ceph is coming online alongside the Incus cluster nodes (co-located, one Ceph cluster per Incus server deployment). `incus-control` already supports `ceph` as a storage-pool *driver* when creating pools (`lib/storagePoolForm.js`), but has no visibility into the actual Ceph cluster's health — PG count, OSD status, replication state, per-pool capacity. Incus's own API (`lib/incusClient.js`) only exposes aggregate pool space usage (`storagePoolResources`) and Incus node online/offline status (`listClusterMembers`) — neither surfaces real Ceph internals. This is the foundational sub-project: get real Ceph health data into the app and surface it. A separate, later sub-project will use this data to gate Migrate/snapshot actions (deliberately out of scope here — see "Out of scope").

## Scope decisions (from brainstorming)

- **Decomposition**: this spec covers ONLY the Ceph health-data foundation and the read-only Storage Overview UI. Using this data to block/gate instance actions (live migration, snapshots) is a separate future sub-project, to be brainstormed once real Ceph health data is actually flowing and the gating thresholds can be a real decision instead of a guess.
- **Ceph deployment model**: Ceph runs alongside Incus on the same cluster's nodes — one Ceph cluster per registered Incus server entry, not a single global Ceph cluster shared across all servers.
- **Data source**: Ceph's mgr **restful module** (API-key auth, stateless — no session/login flow), not the dashboard module (which would need session/cookie handling).
- **Config location**: Ceph connection fields live on the existing per-server entry in `serverStore.js`, alongside `apiUrl`/`fingerprint` — not a separate global settings screen.
- **TLS**: fingerprint-pinning, identical model to how the app already pins Incus's self-signed cert (`lib/incusTransport.js`) — no CA requirement.
- **Endpoint-path risk**: the restful module's exact endpoint paths/field shapes can't be verified against a live cluster yet (Ceph isn't deployed). Best-effort implementation now, isolated in one file (`lib/cephClient.js`) for easy correction, with a live-verification pass once Ceph actually exists — same pattern already used this session for gaps that couldn't be tested live (e.g. no OCI instance available to verify the Contextual Logs feature's OCI tab).
- **UI placement**: a new panel inside the *existing* Storage resource tab (`rtab-storage`), not a new top-level nav item — keeps all storage-related information in one place.
- **Server config UI**: a new admin-only "Configure Ceph" per-row action wiring the already-existing-but-currently-unused `PUT /api/servers/:id` route, scoped to the four new Ceph fields — not new fields on the Add-server form (Ceph is added to an *already-registered* Incus server, not chosen at creation time).
- **Role visibility**: the Ceph health endpoint is open to any authenticated role (viewer included), matching the existing `/health` endpoint's convention — it's read-only operational status, not sensitive.

## Data model

`lib/serverStore.js`'s entry shape gains four optional fields, settable only via `update()` (the existing `add()` stays as-is — Ceph is configured after the fact):

- `cephUrl` (string, e.g. `https://10.0.0.5:8003`) — the restful module's base URL.
- `cephFingerprint` (string) — pinned SHA-256 fingerprint of the Ceph mgr endpoint's TLS cert, same format as the existing `fingerprint` field.
- `cephApiUser` (string, defaults to `admin`) — the restful-module user the API key was created for (`ceph restful create-key <user>`).
- `cephApiKey` (string) — the API key itself. **Never returned to the client** by `routes/servers.js`'s `strip()` projection.

`routes/servers.js`'s `strip()` is extended to also return `cephUrl`, `cephFingerprint`, `cephApiUser`, and a derived boolean `cephConfigured` (`!!s.cephApiKey`) — enough for the UI to know Ceph is set up and show its non-secret fields for editing, without ever exposing the key.

## `lib/cephTransport.js`

Mirrors `lib/incusTransport.js`'s `createHttpsTransport`: opens an HTTPS request, disables standard chain validation (`rejectUnauthorized: false`), and instead verifies the peer certificate's SHA-256 fingerprint matches the pinned `cephFingerprint` before trusting the response. Differs from the Incus transport in two ways: no client cert/key (Ceph's restful module doesn't require mTLS), and an `Authorization: Basic <base64(user:key)>` header carrying `cephApiUser`/`cephApiKey` (the restful module's documented auth scheme). A connection or fingerprint-mismatch error surfaces as `{statusCode: 502, expose: true}`, same convention as the Incus transport.

## `lib/cephClient.js`

A factory, `createCephClient({ request })`, taking the transport and exposing three read-only methods, each a thin `GET`:

- `getHealth()` → `GET /health` — overall status string plus a checks map.
- `getOsdStatus()` → `GET /osd` — array of OSDs with up/in state.
- `getPools()` → `GET /pool` — array of pools with `pg_num` and space usage.

These three endpoint paths are the best-effort part of this spec (see "Endpoint-path risk" above) — isolated entirely in this one file, nothing else in the app knows Ceph's raw response shape.

## `routes/ceph.js` — `GET /api/servers/:serverId/ceph/health`

Open to any authenticated role. Looks up the server; if `cephConfigured` is false, returns `{ configured: false }` immediately — no network call. Otherwise builds a `cephClient` via a `cephClientFactory` (mirroring `makeClientFactory` in `lib/clientFactory.js`, but simpler — no shared client cert to load) and calls all three methods, normalizing the combined result into:

```json
{
  "configured": true,
  "reachable": true,
  "overallStatus": "HEALTH_OK",
  "checks": [{ "code": "string", "severity": "string", "message": "string" }],
  "osds": { "up": 0, "in": 0, "total": 0 },
  "pgs": { "total": 0, "activeClean": 0 },
  "pools": [{ "name": "string", "pgNum": 0, "usedBytes": 0, "totalBytes": 0 }]
}
```

Any error from the Ceph client (network failure, auth rejection, fingerprint mismatch, malformed response) is caught and surfaces as `{ configured: true, reachable: false, error: "<message>" }` — a 200 response with a structured error, not an HTTP error status, since "Ceph unreachable" is an expected, displayable state rather than a request failure.

## Frontend

Within the existing Storage resource tab's render function (`renderResources`/the storage-pools section in `public/app.js`), a new "Ceph cluster health" panel is fetched and rendered above the existing pool list, once per tab open/refresh (no new polling loop — matches the rest of that tab's refresh model):

- `configured: false` → panel doesn't render at all.
- `configured: true, reachable: false` → panel shows an inline error state with the message.
- `configured: true, reachable: true` → a color-coded status badge (OK/WARN/ERR, same visual language as the existing fleet-status dots elsewhere in the app), OSD up/in/total counts, PG total/active-clean counts, and a small table of pools (name, PG count, used/total space, rendered as a percentage bar consistent with existing capacity displays elsewhere in the app).

A new admin-only "Configure Ceph" dialog, opened via a small button placed next to each server entry in the existing server picker/management UI (`.server-picker`/`#remove-server` area in `public/index.html`), has four fields — Ceph URL, cert fingerprint, API user (defaulting to `admin`), API key — and submits via `PUT /api/servers/:id`. Existing non-secret values (`cephUrl`, `cephFingerprint`, `cephApiUser`) pre-fill when re-opening the dialog on an already-configured server; the API key field is always blank (write-only, never round-tripped).

## Error handling

- Missing/incomplete Ceph fields on a `PUT`: validated server-side (all four fields required together, or all four absent — no partial configuration) — mirrors the existing `validatePatch` pattern in `routes/servers.js`.
- Ceph endpoint unreachable, auth failure, or fingerprint mismatch: surfaced as `reachable: false` with a message, never a raw stack trace or a 500.
- Malformed/unexpected response shape from Ceph (a real risk given the best-effort endpoint mapping): treated the same as unreachable — the health panel shows an error rather than partially-wrong data or a crash.

## Testing

- Unit tests for `lib/cephTransport.js`: fingerprint pinning succeeds/fails correctly, Basic-auth header is set correctly, connection errors surface with the right shape — mirrors the existing `incusTransport.test.js` structure.
- Unit tests for `lib/cephClient.js`: each method calls the right path and returns the right shape, using a fake transport (mirrors `incusClient.test.js`'s pattern).
- API tests for `routes/ceph.js`: `configured: false` short-circuit (no client call attempted), successful normalization from fake Ceph responses, `reachable: false` on a thrown/rejecting client, role-open access (any authenticated role, not just operator/admin).
- API tests for the extended `routes/servers.js`: `strip()` includes the new non-secret fields and `cephConfigured`, never `cephApiKey`; `PUT` validation requires all-four-or-none.
- No live Ceph cluster exists yet to verify against — this is an explicitly accepted, documented limitation of this spec (see "Endpoint-path risk"), not a blocker. A live-verification pass happens once Ceph is actually deployed, following this session's established pattern for features that couldn't be fully live-tested at implementation time.
