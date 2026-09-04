# Phase 6 — Status API + Incus Control integration

Spans two repos: `anvilonix-backups/` (new `GET /api/status`) and
`incus-control/` (a read-only panel that polls it, Prometheus metrics and
Jarvis's `get_backups` tool rewired to the same source, and full retirement
of incus-control's own now-superseded backup subsystem). Confirmed with the
user: full scope, including the retirement and both rewires — see
`docs/superpowers/specs/2026-09-04-anvilonix-backups-design.md`'s Phase 6
section for the original one-paragraph description this plan expands on.

Follow `superpowers:subagent-driven-development`/`superpowers:executing-plans`
conventions: one task at a time, write the failing test, verify it fails,
implement, verify it passes, run each repo's full suite, `node --check` every
touched file, commit, push — before moving to the next task.

## Design decisions this plan is built on

- **incus-control's own Incus servers and Anvilonix's own sources are
  separate registries with separate IDs** (a user can register the same
  physical Incus server independently in both apps). Correlation for the
  Jarvis/Prometheus rewires is by **`apiUrl` + `fingerprint`** (both already
  non-secret, already returned by both apps' stripped `list()`/`get()`), never
  by name or id.
- **Resource enumeration must not depend on a schedule existing.** Anvilonix's
  `backupStore.recordRun()` is only ever called by the scheduler
  (`lib/backupScheduler.js`) — an on-demand "Back up now" backup with no
  schedule never gets a recorded run. The status endpoint derives its
  authoritative resource list (which source/instance pairs actually have
  backups, their latest backup, size) by walking `storageTarget` directly,
  not from `backupStore.listSchedules()`/`listRuns()` alone. Schedule and
  last-scheduled-run data are then merged in on top, per resource, where they
  exist.
- **Storage-used is local-target-only.** Consistent with `local.js` already
  being "the durable, canonical copy" per its own file comment — remote S3/
  SFTP copies are best-effort extras, not counted.
- **Jarvis's `get_backups` tool loses per-backup browsing, gains accuracy.**
  Today it calls `client.listBackups(instance)` live against the Incus
  server — which, under Anvilonix's model, no longer holds any backups at all
  (Anvilonix deletes the on-source copy right after export), so that call is
  already silently wrong/empty for any Anvilonix-migrated server. The rewired
  tool returns latest-backup + schedule + recent run history from Anvilonix's
  status payload instead. Browsing full backup history is Anvilonix's own UI
  job now, not Jarvis's — a deliberate, small capability trade for
  correctness.
- **Metric names stay the same, label semantics change.** Existing
  `incus_control_backup_*` Prometheus metrics keep their names (existing
  dashboards keep working), but their labels change from `server`/`server_id`
  (incus-control's own registry) to `source`/`source_id` (Anvilonix's), since
  the data itself now comes from Anvilonix.

---

## Part A — Anvilonix Backups: the status API

### Task 1: `local.js` recursive `listAll()`

**Files:** Modify `anvilonix-backups/lib/storageTargets/local.js`; Test:
extend `test/storage-local.test.js` (or wherever `local.js` is tested today —
check first)

- [ ] **Step 1: Write the failing test.** Upload backups for two different
`sourceId/instance` pairs (including nested dirs), call `listAll()`, assert
it returns every key with `{key, size, mtime}` — not just top-level entries
(the existing `list(prefix)` only reads one directory level, which is why
this is a new method, not a change to `list()`'s contract).

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement.** Recursively walk `root` (skip the `.tmp` write-
in-progress files `upload()` produces), returning relative keys in the same
`sourceId/instance/name.tar.gz` shape `remoteKey()` produces elsewhere.

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

### Task 2: `GET /api/status`

**Files:** Create `anvilonix-backups/routes/status.js`; wire into
`server.js`; Test: `test/routes-status.test.js`

- [ ] **Step 1: Write the failing test** covering: 401 with no/wrong bearer
token, 501 when `ANVILONIX_STATUS_TOKEN` is unset, 200 with the right token;
response shape — `sources` (id/name/type/apiUrl+fingerprint for incus,
host+port for docker — same non-secret fields `sourceStore.list()` already
returns), `resources` (one entry per `{sourceId, instance}` pair actually
present in storage, each with `latestBackup:{name,bytes,createdAt}`,
`backupCount`, `schedule` if one exists, `lastRun` if the scheduler has ever
recorded one), `storage:{bytesUsed, backupCount}`.

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement.** Token check via `Authorization: Bearer <token>`
against `getAnvilonixStatusToken()` (new `createApp()` param, same
`process.env.ANVILONIX_STATUS_TOKEN || ''` default pattern as
`anvilonixSecret`). Build `resources` from `storageTarget.listAll()`, parsing
each key's `sourceId`/`instance`/`name` back out (reuse/extend
`backupName.js`'s parsing, don't hand-roll a second regex), grouping by
`{sourceId, instance}`, keeping the newest per group as `latestBackup`. Merge
in `backupStore.getSchedule()` and the newest `backupStore.listRuns({sourceId,
instance, limit:1})` entry per group, where present.

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

### Task 3: Deploy Anvilonix `vN+1`

- [ ] Full suite green, build/push image, bump all 3 places in
`k8s/anvilonix-backups/deployment.yaml`, create the
`anvilonix-backups-statustoken` k8s Secret (`kubectl create secret generic`,
not committed to git, same as the existing session/anvsecret ones — generate
a random token), wire `ANVILONIX_STATUS_TOKEN` into the deployment env, push
`main`, ArgoCD hard-refresh, poll for `1/1 Running`.
- [ ] Smoke-test `GET /api/status` with the real token via port-forward
before moving on to Part B, so Part B's integration work has a real,
reachable endpoint to develop against.

---

## Part B — incus-control integration

### Task 4: `lib/anvilonixStatus.js`

**Files:** Create `incus-control/lib/anvilonixStatus.js`; Test:
`test/anvilonix-status.test.js`

- [ ] **Step 1: Write the failing test** for two pure pieces: `fetchStatus({
url, token, fetchImpl })` (injectable, same error-swallowing shape as
`lib/updateCheck.js`'s `fetchLatestIncusVersion` — returns `null` on any
failure, never throws) and `matchSourceForServer(sources, server)` (pure —
finds the `sources` entry whose `apiUrl`+`fingerprint` match the given
server's, or `null`).

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement**, following `updateCheck.js`'s conventions
exactly (injectable fetch for testability, swallow-and-return-null on error
so an unreachable Anvilonix never breaks a Jarvis call or a metrics scrape).

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

### Task 5: Read-only "Backup Server" panel

**Files:** Modify `incus-control/server.js` (wire
`fetchAnvilonixStatus`/URL/token through), `public/index.html`,
`public/app.js`; Test: extend an existing UI test file (check
`backups-ui.test.js` — likely gets replaced by this task's own test rather
than extended, since the old backup dialog is going away in Task 8)

- [ ] **Step 1: Write the failing test** for a new `GET /api/backup-status`
route on incus-control (thin proxy: calls `fetchAnvilonixStatus`, maps each
resource's `sourceId` to a known local server via `matchSourceForServer`
where possible, passes the rest through) — 200 with a fake fetch, graceful
`{reachable:false}` shape when Anvilonix is unreachable (never a 500 — this
panel must never break the dashboard it lives on).

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement the route**, then add a small read-only panel to
the dashboard (`public/index.html`/`app.js`) — source name, instance,
last-run status/time, next scheduled run, sized/styled like the existing
Fleet Overview panel. No create/restore/delete actions here — link out to
Anvilonix's own UI for that (its URL is already known from config).

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

### Task 6: Rewire Prometheus `/metrics` backup gauges

**Files:** Modify `incus-control/server.js` (the `/metrics` handler),
`lib/prometheusMetrics.js`; Test: extend `test/prometheus-metrics.test.js`
(or wherever `formatPrometheusMetrics` is tested)

- [ ] **Step 1: Write the failing test.** `formatPrometheusMetrics` itself
is pure and already collector-agnostic (just consumes a `backupRuns` array
plus a name-lookup map) — the real change is what `server.js` feeds it.
Assert `incus_control_backup_last_run_success`/`_timestamp_seconds`/
`_runs_recorded` carry `source`/`source_id` labels (not `server`/
`server_id`) once fed from Anvilonix status data, and that an unreachable
Anvilonix degrades to those gauges being simply absent (not a broken scrape).

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement.** In `server.js`'s `/metrics` handler, replace
`backupStore.listRuns({limit:500})` with a call to `fetchAnvilonixStatus()`,
derive a `backupRuns`-shaped array from its `resources[].lastRun` entries
(map `sourceId`→`source_id`, `sourceName`→`source` — `formatPrometheusMetrics`
itself only needs a small param/label rename, not new logic, since it never
actually required `serverId` to resolve through incus-control's own
registry).

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

### Task 7: Rewire Jarvis's `get_backups` tool

**Files:** Modify `incus-control/routes/assistant.js`; Test: extend the
existing assistant/Jarvis test file covering `get_backups`

- [ ] **Step 1: Write the failing test.** `get_backups` for a known server/
instance now returns `{latestBackup, backupCount, schedule, lastRun}` sourced
from a fake `fetchAnvilonixStatus`+`matchSourceForServer`, not
`client.listBackups()`/`getBackupStore()`. Unreachable Anvilonix → a graceful
`{error: 'backup status unavailable'}`-shaped result, never a thrown error
that kills the whole Jarvis turn.

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement** — replace the `get_backups` branch in
`executeReadTool` (routes/assistant.js ~line 138) with the Anvilonix-status
lookup; drop the now-dead `getBackupStore` parameter from `executeReadTool`'s
signature only after this and Task 8 both land (still used elsewhere until
then — check call sites before removing).

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

### Task 8: Retire incus-control's own backup subsystem

**Files (delete):** `routes/backups.js`, `routes/backupTargets.js`,
`lib/backup.js`, `lib/backupStore.js`, `lib/backupRetention.js`,
`lib/backupSchedule.js`, `lib/backupScheduler.js`, `lib/backupTargets/`,
and their test files (`backup.test.js`, `backup-retention.test.js`,
`backup-schedule.test.js`, `backup-scheduler.test.js`, `backup-store.test.js`,
`backup-store-targets.test.js`, `backup-targets.test.js`,
`backup-targets-api.test.js`, `backups-api.test.js`,
`backups-schedule-api.test.js`, `backups-ui.test.js`).
**Files (modify):** `server.js` (drop all the wiring listed in the Phase 6
recon — `backupStore`, `backupScheduler`, `runScheduledBackup`,
`backupRoutes`/`backupTargetRoutes` registration, the `backupSecret`-adjacent
bits that are backup-specific — but **keep `backupSecret`/`BACKUP_SECRET`
itself**, since it's actually incus-control's shared secretBox key for
webhook/gitops/assistant-config secrets too, not backup-specific despite the
name), `lib/incusClient.js` (drop `createBackup`/`listBackups`/`getBackup`/
`deleteBackup` only if nothing else calls them — check first, Task 7 already
removed the one other call site), `public/index.html`/`app.js` (remove
`#backups-dialog`, `#backup-targets-dialog`, and their trigger buttons/JS).

- [ ] **Step 1:** Grep for every remaining reference to each file/symbol
being removed across the whole repo (not just the obvious call sites — this
phase's own recon already found `backupStore` reachable from `/metrics` and
`assistant.js` beyond the obvious `routes/backups.js`) before deleting
anything, since Tasks 6/7 only rewired the two call sites already known.
- [ ] **Step 2:** Delete the files, remove the `server.js` wiring, remove the
UI. Run the full suite — expect it to fail loudly everywhere something was
missed (imports of deleted files throw immediately at startup); fix forward
until green, don't leave orphaned imports.
- [ ] **Step 3:** `node --check` every modified file; run the full suite one
more time clean; commit; push.

### Task 9: Deploy incus-control `vN+1`

- [ ] Full suite green, build/push image, bump `k8s/incus-control/
deployment.yaml`, add `ANVILONIX_URL`/`ANVILONIX_STATUS_TOKEN` env vars
(reusing the same `anvilonix-backups-statustoken` Secret's value — one token
shared by both apps, not two), push `main`, ArgoCD hard-refresh, poll for
`1/1 Running`.
- [ ] Live check: confirm the new panel renders real data from the actually-
running Anvilonix instance, confirm `/metrics` emits the relabeled gauges,
and — if a live Jarvis check is feasible in this session the same way Phase
4/5's live checks were — ask a `get_backups`-triggering question and confirm
it answers from Anvilonix data.
