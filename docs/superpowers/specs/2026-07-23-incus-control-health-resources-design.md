# Incus Control — Phase 4: Health + Resources Design Spec

**Date:** 2026-07-23
**Status:** Approved design → ready for implementation plan
**App:** `incus-control/` (Phase 4; current image `:v14`)
**Base:** `docs/superpowers/specs/2026-07-22-incus-control-panel-design.md` (Phase 4)

## Context

Phase 4 adds the "health/resources" layer: a host-health dashboard, per-instance memory on tiles, and read-only views of networks / storage pools / profiles.

**Validated against the live server (Incus 7.0.1):**
- `GET /1.0/resources` → `cpu.total` (threads, e.g. 12), `memory.used`/`memory.total` (bytes), `storage`.
- `GET /1.0/storage-pools?recursion=1` → `[{ name, driver, … }]`; `GET /1.0/storage-pools/<pool>/resources` → `{ space: { used, total } }` (bytes).
- `GET /1.0/instances/<n>/state` → `memory.usage` (bytes; 0 when stopped) — already present in the `recursion=2` list the app fetches.
- `GET /1.0/networks?recursion=1` → `[{ name, type, managed, … }]`.
- `GET /1.0/profiles?recursion=1` → `[{ name, description, used_by, … }]`.

**Deferred:** live CPU% (Incus gives cumulative `cpu.usage` nanoseconds; a percentage needs delta sampling — a focused follow-up).

## Goals

- **Host Health** dashboard: Memory used/total (bar + %), each storage pool used/total (bar + %), CPU thread count; auto-refreshing while open.
- **Per-instance memory** shown on running-instance tiles.
- **Resources** read-only views: networks, storage pools, profiles.
- All read-only; any authenticated user.

## Non-Goals

- No CPU% (deferred). No writes/edits to networks/pools/profiles. No Prometheus/Grafana. No per-instance CPU/disk graphs.

## Architecture

### Backend

**`lib/incusClient.js`** — add:
- `getResources()` → `GET /1.0/resources`
- `listNetworks()` → `GET /1.0/networks?recursion=1`
- `listStoragePools()` → `GET /1.0/storage-pools?recursion=1`
- `storagePoolResources(pool)` → `GET /1.0/storage-pools/<pool>/resources`
- `listProfiles()` → `GET /1.0/profiles?recursion=1`

**`lib/health.js`** — **pure, unit-tested**:
- `normalizeHostResources(r)` → `{ cpuThreads: r.cpu?.total||0, memoryUsed: r.memory?.used||0, memoryTotal: r.memory?.total||0 }`.
- `normalizeNetwork(n)` → `{ name, type, managed: !!n.managed, description: n.description||'' }`.
- `normalizeProfile(p)` → `{ name, description: p.description||'', usedBy: (p.used_by||[]).length }`.
- `normalizePool(p, space)` → `{ name: p.name, driver: p.driver||'', used: space?.used||0, total: space?.total||0 }`.

**`lib/instanceView.js`** — `projectInstance` gains `memory: (inst.state && inst.state.memory && inst.state.memory.usage) || 0`.

**`routes/health.js`** (read-only; resolve via the shared `clientFor` 404-sentinel):
- `GET /api/servers/:serverId/health` → `{ cpuThreads, memoryUsed, memoryTotal, pools: [normalizePool…] }`.
- `GET /api/servers/:serverId/resources` → `{ networks: [normalizeNetwork…], pools: [normalizePool…], profiles: [normalizeProfile…] }`.
- Shared `async assemblePools(client)`: `listStoragePools()` → for each, `storagePoolResources(name)` (guarded; missing → zeros) → `normalizePool`.
- Wired into `createApp` (mount after `snapshotRoutes`), reusing the injected `clientFactory`.

### Frontend (`public/`)

- **Header buttons** (visible to all): **Health** and **Resources**.
- **`#health-dialog`**: CPU line ("N threads"); a Memory `.bar` (used/total, % label); one `.bar` per storage pool. `openHealth()` fetches `…/health`, renders bars; **auto-refresh every 5s** while open (interval cleared on the dialog's `close` event).
- **`#resources-dialog`**: tabs **Networks / Storage / Profiles**; tables — Networks `{name,type,managed}`; Storage `{name,driver, used/total bar}`; Profiles `{name,description,usedBy}`. One `GET …/resources` fills all three.
- **Tile**: add a **Memory** field (formatted via a client `fmtBytes`), shown only when `inst.memory > 0` (running).
- Bars: a reusable `bar(used, total)` DOM helper (neon fill width = used/total; label `fmtBytes(used) / fmtBytes(total) (P%)`). All text via `textContent`.

## Security & Testing

- All new routes are `GET`, read-only, any authed (no role gate); no writes. All rendering via `textContent`.
- **Tests** (`node --test`):
  - `health.js`: `normalizeHostResources` (missing fields → 0), `normalizeNetwork` (managed bool, description default), `normalizeProfile` (usedBy count), `normalizePool` (space missing → 0).
  - `instanceView.js`: `projectInstance` now includes `memory` from `state.memory.usage` (and 0 when absent).
  - `incusClient`: the 5 new methods hit the right paths (fake transport).
  - `routes/health.js`: `GET …/health` shape (fake client incl. per-pool resources → assembled pools); `GET …/resources` shape; unknown server → 404.
  - Static test asserts `health-dialog` + `resources-dialog` markup.

## Deployment

- No new k8s resources. Rebuild, bump `:v14 → :v15`, ArgoCD sync (Recreate).

## Open questions / follow-ups

- Live CPU% (host + per-instance) via delta sampling; per-instance disk usage where the driver reports it; network address detail; profile config drill-down; historical graphs.
