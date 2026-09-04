# Anvilonix Backups Phase 2 — Scheduler + Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatic, unattended backups on a cadence (hourly/daily/weekly), with
retention that prunes old ones — no admin needs to click "Back up now" by hand.
Builds directly on Phase 1's working create/list/download/delete loop, already
verified against the real Incus Cluster in production.

**Architecture:** Direct generalization of incus-control's existing
`backupSchedule.js`/`backupRetention.js`/`backupScheduler.js` (read in full this
session) — the pure scheduling/retention math is essentially unchanged, only
re-keyed from `serverId/instance` to `sourceId/instance` (Anvilonix's own
vocabulary; ready to widen to `sourceId/resourceType/resource` when the Docker
collector lands in Phase 5, but that widening isn't needed yet — YAGNI). What's
new: a shared `performBackup()` helper extracted from Phase 1's POST route, so
the scheduler and the HTTP route run the exact same code path rather than two
copies that can drift.

**Tech Stack:** Same as Phase 1 — Node/Express ESM, `node --test` + `supertest`.

## Global Constraints

- No `targetId`/remote-target concept yet — Phase 3 hasn't landed multi-target
  support, so retention only ever prunes Anvilonix's own local storage. Adding
  an unused `targetId` field now would be exactly the kind of premature
  generality this project's own design spec already argues against.
- Single in-pod scheduler, no leader election — safe because the deployment is
  `replicas: 1` with `strategy: Recreate`, same reasoning as incus-control's.
- Scheduler runs due backups **serialized** (one at a time) — a slow multi-GB
  export must never overlap another tick.
- A failed scheduled run still advances `nextDueAt` (so one bad run doesn't wedge
  the schedule forever) and is recorded with `status: 'failed'`.
- Injectable seams for tests: `clock` and `runBackup` on the scheduler (no real
  timers or real Incus calls in the assertion path); `scheduleStorePath`
  threaded through `createApp` like every other `*Path` param.
- Deploy target image: `192.168.1.156:5000/anvilonix-backups:vN` (next unused
  tag); manifest `k8s/anvilonix-backups/deployment.yaml`.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Pure schedule logic (`lib/backupSchedule.js`)

**Files:** Create `lib/backupSchedule.js`; Test: `test/backupSchedule.test.js`

Adapted from incus-control's version (same function shapes; drops the
`targetId` field per the constraint above).

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedule, nextDue, dueSchedules } from '../lib/backupSchedule.js';

test('parseSchedule clamps fields and defaults kind to daily', () => {
  const s = parseSchedule({ enabled: true, kind: 'bogus', hour: 99, minute: -5, keepLast: 3, keepDays: 7 });
  assert.equal(s.kind, 'daily');
  assert.equal(s.hour, 23); // clamped to max
  assert.equal(s.minute, 0); // clamped to min
  assert.deepEqual(s.retention, { keepLast: 3, keepDays: 7 });
});

test('nextDue: hourly rolls to the next hour once the minute has passed', () => {
  const s = parseSchedule({ enabled: true, kind: 'hourly', minute: 30 });
  const from = Date.UTC(2026, 0, 1, 10, 45); // 10:45, past :30
  assert.equal(nextDue(s, from), Date.UTC(2026, 0, 1, 11, 30));
});

test('nextDue: daily rolls to tomorrow once today\'s time has passed', () => {
  const s = parseSchedule({ enabled: true, kind: 'daily', hour: 2, minute: 0 });
  const from = Date.UTC(2026, 0, 1, 5, 0);
  assert.equal(nextDue(s, from), Date.UTC(2026, 0, 2, 2, 0));
});

test('nextDue: weekly picks the next matching weekday', () => {
  const s = parseSchedule({ enabled: true, kind: 'weekly', weekday: 3, hour: 4, minute: 0 }); // Wednesday
  const from = Date.UTC(2026, 0, 1, 0, 0); // Thursday 2026-01-01
  const due = new Date(nextDue(s, from));
  assert.equal(due.getUTCDay(), 3);
  assert.ok(due.getTime() > from);
});

test('dueSchedules returns only enabled entries whose nextDueAt has arrived, split by key', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0);
  const schedules = {
    'src-1 web-01': { enabled: true, nextDueAt: now - 1000 },
    'src-1 web-02': { enabled: true, nextDueAt: now + 1000 },
    'src-2 db-01': { enabled: false, nextDueAt: now - 1000 },
  };
  const due = dueSchedules(schedules, now);
  assert.deepEqual(due.map((d) => `${d.sourceId} ${d.instance}`), ['src-1 web-01']);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement**

```js
// Pure backup-schedule logic. Times are UTC. No I/O.

function clampInt(value, min, max, dflt) {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

export function parseSchedule(body = {}) {
  const kind = ['hourly', 'daily', 'weekly'].includes(body.kind) ? body.kind : 'daily';
  return {
    enabled: !!body.enabled,
    kind,
    minute: clampInt(body.minute, 0, 59, 0),
    hour: clampInt(body.hour, 0, 23, 0),
    weekday: clampInt(body.weekday, 0, 6, 0),
    retention: { keepLast: clampInt(body.keepLast, 0, 1000, 0), keepDays: clampInt(body.keepDays, 0, 3650, 0) },
  };
}

const HOUR = 3600000;
const DAY = 86400000;

export function nextDue(schedule, fromEpoch) {
  const f = new Date(fromEpoch);
  const y = f.getUTCFullYear(); const mo = f.getUTCMonth(); const day = f.getUTCDate();
  if (schedule.kind === 'hourly') {
    let t = Date.UTC(y, mo, day, f.getUTCHours(), schedule.minute, 0, 0);
    if (t <= fromEpoch) t += HOUR;
    return t;
  }
  if (schedule.kind === 'daily') {
    let t = Date.UTC(y, mo, day, schedule.hour, schedule.minute, 0, 0);
    if (t <= fromEpoch) t += DAY;
    return t;
  }
  // weekly
  const t = Date.UTC(y, mo, day, schedule.hour, schedule.minute, 0, 0);
  let delta = (schedule.weekday - new Date(t).getUTCDay() + 7) % 7;
  if (delta === 0 && t <= fromEpoch) delta = 7;
  return t + delta * DAY;
}

export function dueSchedules(schedules = {}, nowEpoch) {
  const out = [];
  for (const [key, entry] of Object.entries(schedules)) {
    if (!entry || !entry.enabled || entry.nextDueAt == null) continue;
    if (entry.nextDueAt <= nowEpoch) {
      const [sourceId, instance] = key.split(' ');
      out.push({ sourceId, instance, schedule: entry });
    }
  }
  return out;
}
```

- [ ] **Step 4: Run to verify it passes, commit.**

---

### Task 2: Pure retention logic (`lib/backupRetention.js`)

**Files:** Create `lib/backupRetention.js`; Test: `test/backupRetention.test.js`

Verbatim port of incus-control's `toPrune()` — the input shape (`{name,
createdAt}`) already matches what Phase 1's list route returns.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { toPrune } from '../lib/backupRetention.js';

const DAY = 86400000;
const now = Date.UTC(2026, 0, 10);
const backups = [
  { name: 'b5', createdAt: new Date(now - 1 * DAY).toISOString() },
  { name: 'b4', createdAt: new Date(now - 3 * DAY).toISOString() },
  { name: 'b3', createdAt: new Date(now - 10 * DAY).toISOString() },
  { name: 'b2', createdAt: new Date(now - 20 * DAY).toISOString() },
  { name: 'b1', createdAt: new Date(now - 40 * DAY).toISOString() },
];

test('retention disabled (both zero) prunes nothing', () => {
  assert.deepEqual(toPrune(backups, { keepLast: 0, keepDays: 0 }, now), []);
});

test('keepLast keeps the N newest, prunes the rest', () => {
  assert.deepEqual(toPrune(backups, { keepLast: 2, keepDays: 0 }, now), ['b3', 'b2', 'b1']);
});

test('keepDays keeps anything newer than the cutoff', () => {
  assert.deepEqual(toPrune(backups, { keepLast: 0, keepDays: 5 }, now), ['b3', 'b2', 'b1']);
});

test('keepLast and keepDays combine (kept if either rule keeps it)', () => {
  assert.deepEqual(toPrune(backups, { keepLast: 1, keepDays: 5 }, now), ['b3', 'b2', 'b1']);
});

test('a backup with no createdAt yet (still creating) is never pruned', () => {
  const withPending = [{ name: 'pending', createdAt: '' }, ...backups];
  assert.ok(!toPrune(withPending, { keepLast: 1, keepDays: 0 }, now).includes('pending'));
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement** (identical to incus-control's `lib/backupRetention.js`,
read in full this session — copy unchanged).

- [ ] **Step 4: Run to verify it passes, commit.**

---

### Task 3: Schedule/run store (`lib/backupStore.js`)

**Files:** Create `lib/backupStore.js`; Test: `test/backupStore.test.js`

Same atomic-JSON pattern as `sourceStore.js`/incus-control's `backupStore.js`,
trimmed: no `targets` (Phase 3).

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupStore } from '../lib/backupStore.js';

test('get/set/list schedules; markRun updates nextDueAt/lastRunAt in place', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));

  assert.equal(await store.getSchedule('src-1', 'web-01'), null);
  const saved = await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'daily', nextDueAt: 1000 });
  assert.equal(saved.enabled, true);
  assert.ok(saved.updatedAt);

  const marked = await store.markRun('src-1', 'web-01', { nextDueAt: 2000, lastRunAt: 'now' });
  assert.equal(marked.nextDueAt, 2000);
  assert.equal(marked.lastRunAt, 'now');

  assert.deepEqual(Object.keys(await store.listSchedules()), ['src-1 web-01']);
});

test('recordRun appends, newest first, capped at 500', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success' });
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'failed' });
  const runs = await store.listRuns();
  assert.equal(runs.length, 2);
  assert.equal(runs[0].status, 'failed'); // most recent first
  assert.ok(runs[0].id);
  assert.ok(runs[0].timestamp);
});

test('listRuns filters by sourceId/instance and respects limit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success' });
  await store.recordRun({ sourceId: 'src-2', instance: 'db-01', status: 'success' });
  assert.equal((await store.listRuns({ sourceId: 'src-1' })).length, 1);
  assert.equal((await store.listRuns({ limit: 1 })).length, 1);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/backupStore.js`** (same atomic-write/mutate-queue
shape as `lib/sourceStore.js`, Phase 1 — Task 4 there is the direct template):

```js
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createBackupStore(path) {
  let queue = Promise.resolve();
  const key = (sourceId, instance) => `${sourceId} ${instance}`;

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, schedules: {}, runs: [] }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); const result = await fn(data); await write(data); return result; });
    queue = run.catch(() => {});
    return run;
  }

  return {
    async getSchedule(sourceId, instance) { const d = await read(); return (d.schedules || {})[key(sourceId, instance)] || null; },
    async listSchedules() { const d = await read(); return d.schedules || {}; },
    async setSchedule(sourceId, instance, entry) {
      return mutate((data) => {
        data.schemaVersion = 1; data.schedules ||= {};
        const k = key(sourceId, instance);
        const merged = { ...(data.schedules[k] || {}), ...entry, updatedAt: new Date().toISOString() };
        data.schedules[k] = merged;
        return merged;
      });
    },
    async markRun(sourceId, instance, { nextDueAt, lastRunAt } = {}) {
      return mutate((data) => {
        const k = key(sourceId, instance);
        if (!data.schedules || !data.schedules[k]) return null;
        if (nextDueAt !== undefined) data.schedules[k].nextDueAt = nextDueAt;
        if (lastRunAt !== undefined) data.schedules[k].lastRunAt = lastRunAt;
        return data.schedules[k];
      });
    },
    async recordRun(run) {
      return mutate((data) => {
        data.runs ||= [];
        const entry = { id: randomUUID(), timestamp: new Date().toISOString(), ...run };
        data.runs.unshift(entry);
        data.runs = data.runs.slice(0, 500);
        return entry;
      });
    },
    async listRuns({ limit = 100, sourceId, instance } = {}) {
      const d = await read();
      return (d.runs || []).filter((r) => (!sourceId || r.sourceId === sourceId) && (!instance || r.instance === instance)).slice(0, Math.min(Number(limit) || 100, 500));
    },
  };
}
```

- [ ] **Step 4: Run to verify it passes, commit.**

---

### Task 4: Extract shared `performBackup()` helper

**Files:** Modify `routes/backups.js`; Create `lib/performBackup.js`; Test:
`test/performBackup.test.js`

Phase 1's POST route inlines "create on source → stream export → upload to
storage → delete on-source copy". The scheduler (Task 5) needs the exact same
sequence — extracting it now means the HTTP route and the scheduler share one
implementation instead of two that can silently drift.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { performBackup } from '../lib/performBackup.js';

test('creates on the source, uploads to storage, deletes the on-source copy, returns the name', async () => {
  const calls = [];
  const client = {
    createBackup: async (name, spec) => { calls.push(`create ${name} ${spec.name}`); },
    deleteBackup: async (name, backupName) => { calls.push(`delete ${name} ${backupName}`); },
  };
  const uploaded = [];
  const storageTarget = { upload: async (stream, key) => { uploaded.push(key); for await (const _ of stream); } };
  const result = await performBackup({
    source: { id: 'src-1' }, instance: 'web-01', client, storageTarget,
    openBackupStream: async () => Readable.from(['bytes']),
  });
  assert.match(result.name, /^backup-\d{8}-\d{6}$/);
  assert.deepEqual(uploaded, [`src-1/web-01/${result.name}.tar.gz`]);
  assert.deepEqual(calls, [`create web-01 ${result.name}`, `delete web-01 ${result.name}`]);
});

test('a failed on-source delete does not fail the overall backup (best-effort cleanup)', async () => {
  const client = { createBackup: async () => {}, deleteBackup: async () => { throw new Error('already gone'); } };
  const storageTarget = { upload: async (stream) => { for await (const _ of stream); } };
  const result = await performBackup({ source: { id: 'src-1' }, instance: 'web-01', client, storageTarget, openBackupStream: async () => Readable.from(['bytes']) });
  assert.ok(result.name);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/performBackup.js`**

```js
import { buildBackupSpec, backupName } from './backup.js';

const remoteKey = (sourceId, instance, backup) => `${sourceId}/${instance}/${backup}.tar.gz`;

export async function performBackup({ source, instance, client, storageTarget, openBackupStream }) {
  const spec = buildBackupSpec({ name: backupName() });
  await client.createBackup(instance, spec);
  const stream = await openBackupStream({ source, instance, backup: spec.name });
  await storageTarget.upload(stream, remoteKey(source.id, instance, spec.name));
  // The copy on the source itself was only needed to produce the export —
  // Anvilonix's durable copy is the one just written to storageTarget. Best-
  // effort: a failure here must never fail a backup that already succeeded.
  await client.deleteBackup(instance, spec.name).catch(() => {});
  return { name: spec.name };
}
```

- [ ] **Step 4: Run to verify it passes.**

- [ ] **Step 5: Update `routes/backups.js`'s POST route to call it**

```js
router.post('/api/sources/:sourceId/instances/:name/backups', operator, asyncHandler(async (req, res) => {
  const ctx = await clientFor(req, res); if (!ctx) return;
  const result = await performBackup({ source: ctx.sourceWithCred, instance: req.params.name, client: ctx.client, storageTarget, openBackupStream });
  res.json({ ok: true, name: result.name });
}));
```

Remove the now-unused direct `buildBackupSpec`/`backupName` imports from
`routes/backups.js` if nothing else there uses them (`backupFileName`/
`isValidBackupName` stay — the download/delete routes still need them).

- [ ] **Step 6: Run the existing route tests to confirm this is a pure
extraction (no behavior change)** — `test/routes-backups.test.js` from Phase 1
must still pass unmodified.

- [ ] **Step 7: Commit.**

---

### Task 5: Scheduler (`lib/backupScheduler.js`)

**Files:** Create `lib/backupScheduler.js`; Test: `test/backupScheduler.test.js`

Adapted from incus-control's version: the injected `runBackup({sourceId,
instance, schedule})` now also applies local-storage retention after a
successful run (incus-control's version did this inline in `server.js`'s
`runScheduledBackup`; here it's cleaner to keep the scheduler itself agnostic
of *how* a backup runs and let `server.js` compose `runBackup` from
`performBackup` + retention pruning — see Task 6).

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupStore } from '../lib/backupStore.js';
import { createBackupScheduler } from '../lib/backupScheduler.js';

async function withStore(t) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-sched-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return createBackupStore(join(dir, 'backups.json'));
}

test('tick runs due schedules, advances nextDueAt, records a success run', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, retention: { keepLast: 0, keepDays: 0 }, nextDueAt: 1000 });
  let clock = 1000;
  const calls = [];
  const scheduler = createBackupScheduler({
    store, clock: () => clock,
    runBackup: async ({ sourceId, instance }) => { calls.push(`${sourceId} ${instance}`); return { name: 'backup-x', bytes: 42 }; },
  });
  await scheduler.tick();
  assert.deepEqual(calls, ['src-1 web-01']);
  const updated = await store.getSchedule('src-1', 'web-01');
  assert.ok(updated.nextDueAt > 1000);
  const runs = await store.listRuns();
  assert.equal(runs[0].status, 'success');
  assert.equal(runs[0].name, 'backup-x');
});

test('a failing run still advances nextDueAt and records a failed run — never wedges the schedule', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  const scheduler = createBackupScheduler({ store, clock: () => 1000, runBackup: async () => { throw new Error('incus unreachable'); } });
  await scheduler.tick();
  const updated = await store.getSchedule('src-1', 'web-01');
  assert.ok(updated.nextDueAt > 1000);
  const runs = await store.listRuns();
  assert.equal(runs[0].status, 'failed');
  assert.match(runs[0].error, /incus unreachable/);
});

test('due runs are serialized, never overlapping', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'a', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  await store.setSchedule('src-1', 'b', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  let concurrent = 0; let maxConcurrent = 0;
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async () => { concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent); await new Promise((r) => setTimeout(r, 5)); concurrent--; return { name: 'x' }; },
  });
  await scheduler.tick();
  assert.equal(maxConcurrent, 1);
});

test('an overlapping tick() call is a no-op while one is already running', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'a', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  let running = 0;
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async () => { running++; await new Promise((r) => setTimeout(r, 20)); return { name: 'x' }; },
  });
  const p1 = scheduler.tick();
  const p2 = scheduler.tick(); // should return immediately, doing nothing
  await Promise.all([p1, p2]);
  assert.equal(running, 1);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement** (near-verbatim port of incus-control's
`lib/backupScheduler.js`, re-keyed `serverId`→`sourceId`, `targetId` dropped):

```js
import { nextDue, dueSchedules } from './backupSchedule.js';

// Single in-process scheduler. Runs due backups serialized (one at a time),
// records each outcome, and advances nextDueAt — even on failure, so one bad
// run doesn't wedge the schedule. Missed runs (pod was down) fire once on the
// next tick.
export function createBackupScheduler({ store, runBackup, clock = () => Date.now(), intervalMs = 60000 }) {
  let timer = null;
  let ticking = false;

  async function tick() {
    if (ticking) return; // never overlap ticks
    ticking = true;
    try {
      const due = dueSchedules(await store.listSchedules(), clock());
      for (const { sourceId, instance, schedule } of due) {
        const startedAt = new Date(clock()).toISOString();
        let status = 'success'; let bytes = 0; let name = ''; let error = '';
        try { const r = await runBackup({ sourceId, instance, schedule }); name = (r && r.name) || ''; bytes = (r && r.bytes) || 0; }
        catch (e) { status = 'failed'; error = e.message || String(e); }
        await store.markRun(sourceId, instance, { nextDueAt: nextDue(schedule, clock()), lastRunAt: startedAt });
        await store.recordRun({ sourceId, instance, startedAt, finishedAt: new Date(clock()).toISOString(), status, bytes, name, error });
      }
    } finally { ticking = false; }
  }

  return {
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
      if (timer.unref) timer.unref();
      tick().catch(() => {}); // immediate catch-up
    },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
```

- [ ] **Step 4: Run to verify it passes, commit.**

---

### Task 6: Schedule + run-history routes, wire the scheduler into `server.js`

**Files:** Modify `routes/backups.js`, `server.js`; Test: extend
`test/routes-backups.test.js`, new `test/server-scheduler.test.js`

- [ ] **Step 1: Write the failing route tests**

```js
// appended to test/routes-backups.test.js

test('GET/PUT backup-schedule round-trips; only operator+ can set it', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-sched-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x',
    incusClientFactory: () => ({}), users: [{ username: 'val', role: 'viewer' }],
  });
  const admin = await loggedInAgent(app);
  const src = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.put(`/api/sources/${src.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3 })).status, 403);

  const put = await admin.put(`/api/sources/${src.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, keepLast: 5 });
  assert.equal(put.status, 200);
  assert.equal(put.body.schedule.kind, 'daily');
  assert.ok(put.body.schedule.nextDueAt);

  const got = await viewer.get(`/api/sources/${src.id}/instances/web-01/backup-schedule`);
  assert.equal(got.body.schedule.retention.keepLast, 5);
});

test('GET /api/backup-runs returns recorded runs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-runs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app, appLocals } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}),
  });
  const agent = await loggedInAgent(app);
  await appLocals.backupStore.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success' });
  const res = await agent.get('/api/backup-runs');
  assert.equal(res.status, 200);
  assert.equal(res.body.runs.length, 1);
});
```

(`makeApp` in `test/_agent.js` needs to return `appLocals: app.locals` alongside
`app` — a small addition, since this is the first test needing direct store
access after app creation.)

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Add the routes to `routes/backups.js`**

```js
import { parseSchedule, nextDue } from './backupSchedule.js';
// ...
router.get('/api/sources/:sourceId/instances/:name/backup-schedule', asyncHandler(async (req, res) => {
  res.json({ schedule: await getBackupStore().getSchedule(req.params.sourceId, req.params.name) });
}));

router.put('/api/sources/:sourceId/instances/:name/backup-schedule', operator, asyncHandler(async (req, res) => {
  const parsed = parseSchedule(req.body || {});
  const nextDueAt = parsed.enabled ? nextDue(parsed, Date.now()) : null;
  const saved = await getBackupStore().setSchedule(req.params.sourceId, req.params.name, { ...parsed, nextDueAt });
  res.json({ ok: true, schedule: saved });
}));

router.get('/api/backup-runs', asyncHandler(async (req, res) => {
  res.json({ runs: await getBackupStore().listRuns({ limit: Number(req.query.limit) || 100, sourceId: req.query.sourceId, instance: req.query.instance }) });
}));
```

(`backupRoutes({...})` gains a `getBackupStore` param, threaded the same way
`getSourceStore` already is.)

- [ ] **Step 4: Wire into `server.js`** — create the store, compose `runBackup`
from `performBackup` + retention pruning, start the scheduler outside tests:

```js
import { createBackupStore } from './lib/backupStore.js';
import { createBackupScheduler } from './lib/backupScheduler.js';
import { performBackup } from './lib/performBackup.js';
import { toPrune } from './lib/backupRetention.js';

// ...inside createApp, after sourceStore/storageTarget are defined:
const backupStore = createBackupStore(backupStorePath || process.env.BACKUP_STORE_PATH || join(__dirname, 'data', 'backups.json'));
const getBackupStore = () => backupStore;
app.locals.backupStore = backupStore;

const runScheduledBackup = async ({ sourceId, instance, schedule }) => {
  const source = await sourceStore.get(sourceId);
  if (!source) throw new Error('unknown source');
  const raw = await sourceStore.getRaw(sourceId);
  const cred = decryptSecret(raw.credEnc, anvilonixSecret);
  const client = incusClientFactory({ ...source, ...cred });
  const result = await performBackup({ source: { ...source, ...cred }, instance, client, storageTarget, openBackupStream: resolvedOpenBackupStream });
  const prefix = `${sourceId}/${instance}/`;
  const keys = await storageTarget.list(prefix);
  const existing = await Promise.all(keys.map(async (k) => ({ name: k.slice(prefix.length).replace(/\.tar\.gz$/, ''), createdAt: (await storageTarget.stat(k)).mtime })));
  const prune = toPrune(existing, schedule.retention || {}, Date.now());
  for (const name of prune) await storageTarget.remove(`${prefix}${name}.tar.gz`).catch(() => {});
  return result;
};
const backupScheduler = createBackupScheduler({ store: backupStore, runBackup: runScheduledBackup });
app.locals.backupScheduler = backupScheduler;
if (process.env.NODE_ENV !== 'test') backupScheduler.start();

app.use(backupRoutes({ getSourceStore, incusClientFactory, openBackupStream: resolvedOpenBackupStream, storageTarget, getAnvilonixSecret, getBackupStore }));
```

- [ ] **Step 5: Run the full suite, commit.**

---

### Task 7: UI — schedule form + run history

**Files:** Modify `public/index.html`, `public/app.js`; Test: extend
`test/public-app.test.js`

- [ ] **Step 1: Add to `public/index.html`**, inside `#backups-section`: a
compact schedule form (`enabled` checkbox, `kind` select
hourly/daily/weekly, `hour`/`minute`/`weekday` number inputs, `keepLast`/
`keepDays` retention inputs, Save button) and a **Recent runs** table
(sourceId, instance, status, started, name) fed by `GET /api/backup-runs`.

- [ ] **Step 2: Add to `public/app.js`**: load the schedule when a source is
selected (`GET .../backup-schedule`), populate the form; on submit, `PUT` it
back and show a saved confirmation via `withBusy`; a **Runs** nav item or
inline table populated on load from `GET /api/backup-runs`.

- [ ] **Step 3: String-assertion tests, run, commit.**

```js
test('app.js drives the schedule and run-history routes', () => {
  assert.match(js, /backup-schedule/);
  assert.match(js, /\/api\/backup-runs/);
});
```

---

### Task 8: Deploy

**Files:** none (operational)

- [ ] **Step 1: Full suite green** — `npm test`.
- [ ] **Step 2: Build, push, deploy** — same pattern as every Phase 1 release:
  next `anvilonix-backups:vN`, push to `192.168.1.156:5000`, bump
  `k8s/anvilonix-backups/deployment.yaml` (3 occurrences), commit, push `main`,
  ArgoCD hard-refresh, poll until `1/1 Running` on the new tag.
- [ ] **Step 3: Live check** — against the real, already-registered "Incus
  Cluster" source: set a short-interval schedule on a throwaway/non-critical
  instance (e.g. hourly, so it's realistically observable within the session),
  confirm `nextDueAt` is set, wait for or manually trigger a tick, confirm a
  run appears in `/api/backup-runs` and the backup appears in storage exactly
  like Phase 1's manual "Back up now" did. Set retention low enough (e.g.
  `keepLast: 1`) to also observe a prune actually happening on a second run.
- [ ] **Step 4: Update memory** — Phase 2 (scheduler + retention) shipped at
  `vN`; note the `performBackup()` extraction as the shared path Phase 4
  (restore) and Phase 5 (Docker collector) should also build on rather than
  re-deriving.
