# Incus Control — Backups & Retention (Milestone 4, sub-project 1)

**Date:** 2026-07-29
**Status:** Approved (design)
**App:** `incus-control/`
**Roadmap:** Milestone 4 — Operations (v0.5), first sub-project.

## Summary

Add instance **backups** (full, exportable Incus archives — distinct from on-host
snapshots), an in-pod **scheduler** that creates them automatically, **retention**
that prunes them, and **remote targets** (S3-compatible and SFTP) that receive an
off-host copy. Delivered in three sequential, independently shippable phases.

## Why (and how it differs from snapshots)

Snapshots (already shipped) are on-host, tied to the instance, and lost if the
host's storage is. A backup is a self-contained archive that can be exported off
the host and re-imported elsewhere. The recent cowsql incident underlined the
value of off-host, restorable copies. Incus exposes backups over the REST API
(`/1.0/instances/{name}/backups`), but — unlike snapshots — it has **no native
scheduling and no auto-prune**, so the panel must drive both itself.

## Architecture

- The panel drives the Incus backup API over the existing mTLS transport.
- A single **in-pod scheduler** runs backups on a cron-like cadence. Safe without
  leader election because the deployment is `replicas: 1` with `strategy: Recreate`.
- The panel persists its own scheduling/retention/run/target state as **atomic
  JSON on the data PVC**, following the existing `operationalStore` pattern.
- Remote target **credentials are encrypted at rest** (AES-256-GCM) with a key
  from a new env var `BACKUP_SECRET` (K8s Secret, exactly like `SESSION_SECRET`).
- Export tarballs are **streamed** (never buffered whole) both to the admin's
  browser (manual download) and to remote targets (scheduled push).

## Phases

Each phase is working, testable software on its own and gets its own plan,
review, and deploy — mirroring the cluster epic's Phase A/B.

### Phase 1 — Backup lifecycle (on-host)

- `incusClient` methods: `createBackup(instance, opts)`, `listBackups(instance)`,
  `getBackup(instance, name)`, `deleteBackup(instance, name)`,
  `exportBackup(instance, name)` (returns a readable stream).
- `POST /1.0/instances/{name}/backups` is an **async operation**; poll it like the
  existing long-running ops before returning.
- Creation defaults: include snapshots, `optimized_storage: true`,
  `compression_algorithm: 'gzip'`, `expires_at` derived from retention when set
  (Phase 1 uses a caller-supplied expiry or none).
- Routes (`routes/backups.js`):
  - `GET  /api/servers/:serverId/instances/:name/backups` — list (any authed).
  - `POST /api/servers/:serverId/instances/:name/backups` — create (operator).
  - `DELETE /api/servers/:serverId/instances/:name/backups/:backup` — delete (operator).
  - `GET  /api/servers/:serverId/instances/:name/backups/:backup/export` — stream
    download (operator); sets `Content-Disposition` to
    `<instance>-<backup>.tar.gz`.
- UI: a per-instance **Backups** panel (create-now, list with size/created/expiry,
  download, delete).
- Pure helper `lib/backup.js`: `normalizeBackup`, `backupFileName(instance, name)`,
  backup-name generation (`backup-<ts>`), validation.

### Phase 2 — Scheduler + retention

- New `lib/backupStore.js` (atomic JSON, `operationalStore` pattern):
  - `schedules[serverId/instance] = { enabled, schedule, retention:{keepLast,keepDays}, targetId|null, lastRunAt, nextDueAt }`
  - `runs[]` append-only: `{ id, serverId, instance, startedAt, finishedAt, status, bytes, targetId, error }` (capped length).
  - `targets` reserved here, populated in Phase 3.
- Pure schedule logic `lib/backupSchedule.js`:
  - `nextDue(schedule, fromEpoch)` for presets **hourly / daily@HH:MM /
    weekly@DOW,HH:MM** → next epoch ms.
  - `dueSchedules(schedules, nowEpoch)` → the entries to run now (nextDueAt ≤ now).
- Pure retention logic `lib/backupRetention.js`:
  - `toPrune(backups, { keepLast, keepDays }, nowEpoch)` → the backups to delete
    (keep the newest `keepLast`, and any newer than `keepDays`; delete the rest).
- **Scheduler** `lib/backupScheduler.js`: a `start({ intervalMs=60000, clock, runBackup })`
  loop. Each tick computes due schedules, runs them **serialized** (one job at a
  time), prunes per retention, records a run, advances `nextDueAt`. Missed runs
  (pod was down) fire once on the next tick. Started from `server.js` only when
  not under test; injectable clock + `runBackup` for tests.
- Routes: `PUT …/instances/:name/backup-schedule` (operator) to set
  enabled/schedule/retention; `GET /api/backup-runs` (any authed) run history.
- UI: schedule + retention form on the Backups panel; a fleet-wide **Backup runs**
  view (seeds the later Automation-run-history sub-project).

### Phase 3 — Remote targets (S3 + SFTP)

- `lib/secretBox.js`: `encrypt(plaintext, key)` / `decrypt(box, key)` AES-256-GCM;
  key from `BACKUP_SECRET`. Round-trip unit-tested.
- `backupStore.targets`: `{ id, name, type: 's3'|'sftp', config, secretEnc }`.
  Non-secret config is stored plain (endpoint, bucket, region, host, port, path,
  username); secrets (access key/secret, SSH key/password) live only in `secretEnc`.
- Uploaders behind a common interface `{ upload(stream, key), list(prefix), remove(key) }`:
  - `lib/backupTargets/s3.js` — S3 multipart PUT (SigV4). Prefer a minimal
    dependency or hand-rolled SigV4; decided at plan time to keep deps small.
  - `lib/backupTargets/sftp.js` — stream to `<path>/<key>` (adds an `ssh2`-based dep).
  - `remoteKey(instance, backupName)` → stable object/file key.
- Routes (admin): `GET/POST/PUT/DELETE /api/backup-targets`, and
  `POST /api/backup-targets/:id/test` (connectivity check). Secrets are
  **write-only**: never returned; responses show `{ configured: true }`.
- Scheduler: after a successful backup with a `targetId`, stream the export to the
  target; record remote bytes/status on the run; prune remote copies per retention.
- UI: admin **Backup targets** config (add/edit/test/delete, per-type fields);
  target picker on the schedule form.

## Security

- Remote credentials encrypted at rest; decrypted only in-process at upload time.
- Secrets never leave the server (write-only API; UI shows "configured").
- The unpinned-cert concern does not apply here — remote targets use their own TLS
  (S3 HTTPS) / SSH host keys; SFTP host-key handling decided at Phase 3 plan time
  (default: pin/accept-on-first-use recorded per target).
- Backup export/download and schedule mutation are operator-gated; targets +
  credentials are admin-gated.

## Data & deployment

- New PVC-backed file `data/backups.json` (via `backupStore`), same atomic-write
  discipline as `operations.json`.
- New K8s Secret key `BACKUP_SECRET` wired into the deployment env (like
  `SESSION_SECRET`); documented in the Phase 3 plan.
- Standard GitOps per phase: build/push a new `:vNN`, bump
  `k8s/incus-control/deployment.yaml`, push main.

## Testing

- Pure logic unit-tested with `node --test`: `nextDue`/`dueSchedules`,
  `toPrune`, `secretBox` round-trip, `remoteKey`/`backupFileName`, `normalizeBackup`.
- Routes via `supertest` with a fake `incusClient` and fake uploaders — no real
  Incus / S3 / SSH in tests.
- Scheduler tested with an injected clock and a fake `runBackup` (deterministic,
  no timers in the assertion path).
- Front-end via the established string-assertion pattern over `app.js`/`index.html`.

## Non-goals (YAGNI)

- No whole-host / multi-instance backup bundles.
- No restore-from-remote wizard (download + existing import path covers it).
- No encryption of backup *contents* (rely on the target).
- No multi-replica scheduler / distributed locking (replicas stays 1).
- No cron-expression UI in v1 (presets only).
