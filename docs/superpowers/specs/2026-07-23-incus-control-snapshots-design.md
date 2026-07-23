# Incus Control — Phase 3: Snapshots + Scheduling Design Spec

**Date:** 2026-07-23
**Status:** Approved design → ready for implementation plan
**App:** `incus-control/` (Phase 3; current image `:v11`)
**Base:** `docs/superpowers/specs/2026-07-22-incus-control-panel-design.md` (Phase 3)

## Context

Phase 3 of the original design was "on-demand + scheduled snapshots, retention, restore, optional export, reusing an app-side node-cron scheduler + notify." Validation against the live server (Incus 7.0.1) reshaped it: **Incus schedules and auto-expires snapshots natively** via instance config (`snapshots.schedule` + `snapshots.expiry`), which is more robust than an app-side cron (survives app downtime, no duplicate scheduler, retention built-in). So this phase uses native scheduling and drops the app-side cron/notify. **Backups/export are deferred** to a focused follow-up (the tarball download is the complex part).

**Validated mechanics:** `POST /1.0/instances/<n>/snapshots {name, stateful:false}` → async op; `GET …/snapshots?recursion=1` → objects with `{ name, created_at, stateful, expires_at, size, … }`; `DELETE …/snapshots/<snap>`; **restore** via `PUT /1.0/instances/<n> {restore:"<snap>"}` works on a **running** instance (200, no stop needed); `PATCH /1.0/instances/<n> {config:{"snapshots.schedule":"@daily","snapshots.expiry":"4w","snapshots.pattern":"auto-%d"}}` stored and honored.

## Goals

- Per-instance **snapshot management**: list, create (on-demand, named, stateless), delete, restore.
- **Scheduled snapshots + retention** via native Incus config (schedule / expiry / pattern).
- List viewable by any authenticated user; all mutations **operator+**.

## Non-Goals

- No backups/export (tarball create+download) — deferred.
- No stateful snapshots (CRIU-dependent for containers) — stateless only.
- No app-side cron or webhook notify (native scheduling owns it).

## Architecture

### Backend

**`lib/incusClient.js`** — add:
- `listSnapshots(name)` → `GET /1.0/instances/<name>/snapshots?recursion=1`
- `createSnapshot(name, snap, stateful=false)` → `POST /1.0/instances/<name>/snapshots {name:snap, stateful}`
- `deleteSnapshot(name, snap)` → `DELETE /1.0/instances/<name>/snapshots/<snap>`
- `restoreSnapshot(name, snap)` → `PUT /1.0/instances/<name> {restore:snap}`
- `patchInstance(name, patch)` → `PATCH /1.0/instances/<name>` (partial config merge; async op)

(All names URL-encoded, consistent with existing methods.)

**`lib/snapshot.js`** — **pure, unit-tested**:
- `normalizeSnapshot(s)` → `{ name, createdAt, stateful, expiresAt }` (`expiresAt` normalized to `null` for the Incus zero-value `0001-01-01T00:00:00Z`).
- `scheduleFromConfig(config)` → `{ schedule, expiry, pattern }` reading `config['snapshots.schedule'|'snapshots.expiry'|'snapshots.pattern']` (each `''` if absent).
- `buildScheduleConfig({ schedule, expiry, pattern })` → `{ 'snapshots.schedule': schedule||'', 'snapshots.expiry': expiry||'', 'snapshots.pattern': pattern||'' }` (empty `schedule` disables scheduling).
- `isValidSnapshotName(name)` → non-empty, no `/`, `\`, `..`, whitespace (Incus snapshot names).

**`routes/snapshots.js`** — resolve client via the shared `clientFor` 404-sentinel pattern:
- `GET /api/servers/:serverId/instances/:name/snapshots` (any authed) → `{ snapshots: [normalizeSnapshot…], schedule: scheduleFromConfig(getInstance(name).config) }`.
- `POST /api/servers/:serverId/instances/:name/snapshots` (**operator**) `{ name, stateful? }` → validate name (400), `createSnapshot`.
- `DELETE /api/servers/:serverId/instances/:name/snapshots/:snap` (**operator**) → `deleteSnapshot`.
- `POST /api/servers/:serverId/instances/:name/snapshots/:snap/restore` (**operator**) → `restoreSnapshot`.
- `PUT /api/servers/:serverId/instances/:name/snapshot-schedule` (**operator**) `{ schedule, expiry, pattern }` → `patchInstance(name, { config: buildScheduleConfig(body) })`.

Wired into `createApp` (mount after `instanceRoutes`), reusing the injected `clientFactory`.

### Frontend (`public/`)

- **Snapshots** button on each instance row (visible to all; the mutation controls inside are `op-only` + server-gated). Reuses the row action pattern.
- **`#snapshots-dialog`** modal:
  - Header: `Snapshots — <name>` + Close.
  - Create row (`op-only`): snapshot-name input + Create.
  - Snapshots table: Name / Created / Stateful / Expires / Actions (**Restore**, **Delete** — `op-only`, each with a confirm; restore warns "current state will be lost").
  - **Schedule** section (`op-only`): schedule (e.g. `@daily` or cron), expiry (e.g. `4w`), pattern inputs (prefilled from current config) + Save.
- `openSnapshots(name)`: `GET …/snapshots` → render list + schedule; create/delete/restore/saveSchedule call the routes then reload the list.

## Security & Testing

- List is read-only (any authed). Create/delete/restore/schedule are `requireRole('operator')` server-side; frontend `op-only` is cosmetic.
- Restore is destructive (reverts to the snapshot); confirmed dialog required in the UI.
- **Tests** (`node --test`):
  - `snapshot.js`: `normalizeSnapshot` (zero-value `expiresAt`→null, field mapping); `scheduleFromConfig` (present/absent keys); `buildScheduleConfig` (empty schedule → cleared); `isValidSnapshotName`.
  - `incusClient`: `createSnapshot`/`restoreSnapshot`/`patchInstance` hit the right method+path+body (fake transport).
  - `routes/snapshots.js`: GET returns `{snapshots,schedule}` (fake client); operator can create/delete/restore/schedule, viewer 403 on each; invalid snapshot name → 400; unknown server → 404.
  - Static test asserts the `snapshots-dialog` markup.

## Deployment

- No new k8s resources. Rebuild, bump `:v11 → :v12`, ArgoCD sync (Recreate).

## Open questions / follow-ups

- Later: backups/export (create + streamed tarball download); stateful snapshots where supported; a snapshot-size/disk-usage column; restore-to-new-instance (copy).
