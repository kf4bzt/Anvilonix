# Neon Ansible Control Panel — Phase 4 (Scheduler + Notifications) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run saved playbooks on a cron schedule from inside the app (via node-cron, while the service runs), and POST a webhook notification (Discord-compatible) when a run finishes — so scheduled jobs are useful even when nobody is watching.

**Architecture:** A schedules store (`lib/scheduleStore.js`, `data/schedules.json`) + a scheduler (`lib/scheduler.js`) that (re)registers node-cron jobs for enabled schedules and, on firing, starts a `type:'scheduled'` run through the existing Phase 2 runner and records the result. Notifications (`lib/notify.js`) hang off the runner's `status` event **globally** (so both scheduled and manual runs notify, subject to `config.notify.on`). Playbook-run command building is extracted into `lib/playbookRunSpec.js` and shared by the run route and the scheduler (no duplicated path-confinement logic). New tabs: **Schedules**, plus a Notifications block in Settings.

**Tech Stack:** Node.js 24 (ESM), Express 4, `node-cron` (new dep). Tests: `node:test` + `supertest`, with injected fakes for `cron`, `spawn`, and `fetch` (no real timers, processes, or network in tests).

## Global Constraints

- **App root:** `ansible-incus/` (all paths relative to it). ES modules.
- **No real side-effects in tests:** `cron`, `spawn`, and `fetch` are injectable; tests pass fakes. `createApp` gains `cron`, `schedulesPath`, and `fetchFn` params (defaulting to `node-cron`, `data/schedules.json`, and `globalThis.fetch`) alongside the existing `spawn`/`runsDir`.
- **Reuse & don't duplicate:** the scheduler and the `POST /api/run/playbook` route both build their run spec via `playbookRunSpec(cfg, {folderId, name, check})` — path confinement (`getFolder`+`sanitizeName`+`resolveInFolder`) lives in ONE place.
- **Command safety (unchanged):** runs are started via `runner.start({type,target,cmd,args})`; argv arrays only.
- **Auth:** every new `/api/*` route is behind the existing `app.use('/api', requireAuth)`; wrap handlers with `asyncHandler`.
- **Notifications never break a run:** the notifier catches all its own errors; a webhook failure must not affect the run or crash the process.
- **Cron validation:** reject a schedule whose cron expression fails `node-cron`'s `validate()` with `400`.
- **Secrets/data:** `data/` is gitignored (covers `data/schedules.json`); never log the webhook URL body or secrets.
- **Commits:** Conventional Commit prefixes; imperative subject; end body with `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`. `git add` only the task's files (never `git add -A`).

## File Structure

```
ansible-incus/
  lib/
    notify.js            # shouldNotify / buildPayload / sendNotification / attachNotifier (Task 1)
    playbookRunSpec.js   # shared playbook run-spec builder (Task 2)
    scheduleStore.js     # data/schedules.json persistence (Task 3)
    scheduler.js         # node-cron registration + firing (Task 4)
  routes/
    runs.js              # refactor playbook route to use playbookRunSpec (Task 2)
    schedules.js         # GET/POST/PUT/DELETE /api/schedules (Task 5)
  server.js              # build scheduleStore/scheduler/notifier; inject cron/schedulesPath/fetchFn; entry-point reload (Tasks 5)
  public/                # Schedules tab + Notifications settings (Task 6)
  README.md              # scheduler + notifications docs (Task 7)
  test/
    notify.test.js scheduleStore.test.js scheduler.test.js schedules.test.js playbookRunSpec.test.js
```

---

### Task 1: `lib/notify.js` — webhook notifications

**Files:**
- Create: `ansible-incus/lib/notify.js`
- Test: `ansible-incus/test/notify.test.js`

**Interfaces:**
- Produces:
  - `shouldNotify(on: 'success'|'failure'|'both', status: string)` → boolean (`success`→status==='success'; `failure`→status!=='success'; `both`→true).
  - `buildPayload(run)` → `{ content: string }` (Discord-compatible) summarizing type/target/status/exitCode/duration/id.
  - `sendNotification({ webhookUrl, on, run, fetchFn=globalThis.fetch })` → `Promise<{sent:boolean, ok?, status?, error?}>` (no-op when `webhookUrl` falsy or `shouldNotify` false; catches network errors).
  - `attachNotifier({ runner, getConfig, store, fetchFn=globalThis.fetch })` → subscribes to runner `'status'`; on each completion looks up the run in `store`, reads `config.notify`, and calls `sendNotification`; never throws.

- [ ] **Step 1: Write the failing test** — `test/notify.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { shouldNotify, buildPayload, sendNotification, attachNotifier } from '../lib/notify.js';

test('shouldNotify matrix', () => {
  assert.equal(shouldNotify('both', 'success'), true);
  assert.equal(shouldNotify('both', 'failed'), true);
  assert.equal(shouldNotify('success', 'success'), true);
  assert.equal(shouldNotify('success', 'failed'), false);
  assert.equal(shouldNotify('failure', 'failed'), true);
  assert.equal(shouldNotify('failure', 'cancelled'), true);
  assert.equal(shouldNotify('failure', 'success'), false);
});

test('buildPayload summarizes the run', () => {
  const p = buildPayload({ id: 'abc', type: 'scheduled', target: 'f1:site.yml', status: 'failed',
    exitCode: 2, startedAt: '2026-07-05T00:00:00.000Z', endedAt: '2026-07-05T00:00:03.000Z' });
  assert.match(p.content, /f1:site\.yml/);
  assert.match(p.content, /failed/);
  assert.match(p.content, /exit 2/);
});

test('sendNotification no-ops without a webhook or when filtered out', async () => {
  assert.deepEqual(await sendNotification({ webhookUrl: null, on: 'both', run: { status: 'failed' } }), { sent: false });
  const r = await sendNotification({ webhookUrl: 'http://x', on: 'failure', run: { status: 'success' },
    fetchFn: () => { throw new Error('should not be called'); } });
  assert.equal(r.sent, false);
});

test('sendNotification POSTs the payload on a match', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 204 }; };
  const run = { id: 'abc', type: 'scheduled', target: 't', status: 'failed', exitCode: 1,
    startedAt: '2026-07-05T00:00:00.000Z', endedAt: '2026-07-05T00:00:01.000Z' };
  const r = await sendNotification({ webhookUrl: 'http://hook', on: 'failure', run, fetchFn });
  assert.equal(r.sent, true);
  assert.equal(calls[0].url, 'http://hook');
  assert.equal(calls[0].opts.method, 'POST');
  assert.match(calls[0].opts.body, /"content"/);
});

test('sendNotification swallows fetch errors', async () => {
  const r = await sendNotification({ webhookUrl: 'http://hook', on: 'both', run: { status: 'failed' },
    fetchFn: async () => { throw new Error('network down'); } });
  assert.equal(r.sent, false);
  assert.match(r.error, /network down/);
});

test('attachNotifier fires on a runner status event', async () => {
  const runner = new EventEmitter();
  const store = { list: async () => [{ id: 'abc', type: 'adhoc', target: 't', status: 'failed', exitCode: 1,
    startedAt: '2026-07-05T00:00:00.000Z', endedAt: '2026-07-05T00:00:01.000Z' }] };
  const getConfig = async () => ({ notify: { webhookUrl: 'http://hook', on: 'both' } });
  let called = false;
  attachNotifier({ runner, getConfig, store, fetchFn: async () => { called = true; return { ok: true, status: 204 }; } });
  runner.emit('status', { runId: 'abc', status: 'failed', exitCode: 1 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(called, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/notify.js'`.

- [ ] **Step 3: Create `lib/notify.js`**

```javascript
export function shouldNotify(on, status) {
  if (on === 'both') return true;
  if (on === 'success') return status === 'success';
  return status !== 'success'; // 'failure' (default): failed/cancelled/error
}

export function buildPayload(run) {
  const dur = run.startedAt && run.endedAt
    ? `${((new Date(run.endedAt) - new Date(run.startedAt)) / 1000).toFixed(1)}s`
    : '—';
  const emoji = run.status === 'success' ? '✅' : run.status === 'cancelled' ? '⛔' : '❌';
  const exit = run.exitCode != null ? ` (exit ${run.exitCode})` : '';
  return { content: `${emoji} Ansible ${run.type} run \`${run.target}\` — ${run.status}${exit} in ${dur} · run ${run.id}` };
}

export async function sendNotification({ webhookUrl, on, run, fetchFn = globalThis.fetch }) {
  if (!webhookUrl || !shouldNotify(on, run.status)) return { sent: false };
  try {
    const res = await fetchFn(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildPayload(run)),
    });
    return { sent: true, ok: res.ok, status: res.status };
  } catch (err) {
    return { sent: false, error: err.message };
  }
}

export function attachNotifier({ runner, getConfig, store, fetchFn = globalThis.fetch }) {
  runner.on('status', async ({ runId }) => {
    try {
      const cfg = await getConfig();
      if (!cfg.notify?.webhookUrl) return;
      const run = (await store.list()).find((r) => r.id === runId);
      if (!run) return;
      await sendNotification({ webhookUrl: cfg.notify.webhookUrl, on: cfg.notify.on || 'failure', run, fetchFn });
    } catch {
      // Notifications must never crash a run.
    }
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/lib/notify.js ansible-incus/test/notify.test.js
git commit -m "feat: add webhook run-result notifications"
```

---

### Task 2: `lib/playbookRunSpec.js` — shared run-spec builder + route refactor

**Files:**
- Create: `ansible-incus/lib/playbookRunSpec.js`
- Modify: `ansible-incus/routes/runs.js` (playbook route uses the helper)
- Test: `ansible-incus/test/playbookRunSpec.test.js`

**Interfaces:**
- Consumes: `getFolder`/`resolveInFolder`, `sanitizeName`, `playbookCommand`.
- Produces: `playbookRunSpec(cfg, { folderId, name, check=false })` → `{ cmd, args, target }`. **Throws** `Error('unknown folderId')` (folder not registered) or `Error('invalid name')` (bad playbook name). `target` is `` `${folderId}:${name}` ``.

- [ ] **Step 1: Write the failing test** — `test/playbookRunSpec.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playbookRunSpec } from '../lib/playbookRunSpec.js';

async function cfgWithFolder() {
  const dir = await mkdtemp(join(tmpdir(), 'prs-'));
  await writeFile(join(dir, 'site.yml'), '---\n[]\n');
  return { playbookFolders: [{ id: 'f1', label: 'T', path: dir }], inventoryPath: null, vaultPasswordFile: null };
}

test('builds cmd/args/target for a valid playbook', async () => {
  const cfg = await cfgWithFolder();
  const spec = playbookRunSpec(cfg, { folderId: 'f1', name: 'site.yml' });
  assert.equal(spec.cmd, 'ansible-playbook');
  assert.equal(spec.target, 'f1:site.yml');
  assert.ok(spec.args.some((a) => a.endsWith('site.yml')));
});

test('throws on unknown folder and on traversal name', async () => {
  const cfg = await cfgWithFolder();
  assert.throws(() => playbookRunSpec(cfg, { folderId: 'nope', name: 'site.yml' }), /unknown folderId/);
  assert.throws(() => playbookRunSpec(cfg, { folderId: 'f1', name: '../evil.yml' }), /invalid name/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/playbookRunSpec.js'`.

- [ ] **Step 3: Create `lib/playbookRunSpec.js`**

```javascript
import { existsSync } from 'node:fs';
import { getFolder, resolveInFolder } from './folders.js';
import { sanitizeName } from './validate.js';
import { playbookCommand } from './command.js';

export function playbookRunSpec(cfg, { folderId, name, check = false }) {
  const folder = getFolder(cfg, folderId);
  if (!folder) throw new Error('unknown folderId');
  const playbookPath = resolveInFolder(folder, sanitizeName(name));
  const inventoryPath = cfg.inventoryPath && existsSync(cfg.inventoryPath) ? cfg.inventoryPath : null;
  const { cmd, args } = playbookCommand({
    playbookPath, inventoryPath, check: !!check, vaultPasswordFile: cfg.vaultPasswordFile || null,
  });
  return { cmd, args, target: `${folderId}:${name}` };
}
```

- [ ] **Step 4: Refactor the playbook route in `routes/runs.js`** — replace the body of `POST /api/run/playbook` with the helper (behavior identical: 400 on bad folder/name, 409 on already-running). Add the import `import { playbookRunSpec } from '../lib/playbookRunSpec.js';` and:

```javascript
  router.post('/api/run/playbook', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let spec;
    try {
      spec = playbookRunSpec(cfg, { folderId: req.body?.folderId, name: req.body?.name, check: req.body?.check });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    try {
      const run = await runner.start({ type: 'playbook', ...spec });
      res.status(202).json({ runId: run.id });
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  }));
```

Remove the now-unused imports from `routes/runs.js` **only if** they are no longer referenced by the adhoc route (the adhoc route still uses `existsSync`, `adhocCommand`; `getFolder`/`resolveInFolder`/`sanitizeName`/`playbookCommand` may now be unused — delete an import only after confirming zero remaining references in the file).

- [ ] **Step 5: Run tests to verify pass**

Run: `cd ansible-incus && npm test`
Expected: PASS — the new unit tests plus all existing `runs.test.js` cases (unknown folder → 400, traversal name → 400, 202 + runId, 409 concurrency) still pass, proving the refactor preserved behavior.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/lib/playbookRunSpec.js ansible-incus/routes/runs.js ansible-incus/test/playbookRunSpec.test.js
git commit -m "refactor: extract shared playbookRunSpec used by the run route"
```

---

### Task 3: `lib/scheduleStore.js` — schedules persistence

**Files:**
- Create: `ansible-incus/lib/scheduleStore.js`
- Test: `ansible-incus/test/scheduleStore.test.js`

**Interfaces:**
- Produces: `createScheduleStore(path)` → `{ list(), add({folderId,playbook,cron,enabled=true}), update(id,patch), remove(id) }`.
  - `add` → the new entry `{ id (randomUUID), folderId, playbook, cron, enabled, lastRun:null, lastResult:null }`.
  - `update(id, patch)` → updated entry or `undefined`. `remove(id)` → `boolean`. `list()` → array (`[]` if file missing).

- [ ] **Step 1: Write the failing test** — `test/scheduleStore.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScheduleStore } from '../lib/scheduleStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'sched-'));
  return createScheduleStore(join(dir, 'schedules.json'));
}

test('add then list; defaults enabled true, lastRun/lastResult null', async () => {
  const s = await store();
  const e = await s.add({ folderId: 'f1', playbook: 'site.yml', cron: '0 2 * * *' });
  assert.match(e.id, /^[0-9a-f-]{36}$/i);
  assert.equal(e.enabled, true);
  assert.equal(e.lastRun, null);
  assert.deepEqual((await s.list())[0].playbook, 'site.yml');
});

test('update patches and persists; remove deletes', async () => {
  const s = await store();
  const e = await s.add({ folderId: 'f1', playbook: 'a.yml', cron: '* * * * *' });
  const upd = await s.update(e.id, { enabled: false, lastResult: 'success' });
  assert.equal(upd.enabled, false);
  assert.equal((await s.list())[0].lastResult, 'success');
  assert.equal(await s.update('nope', {}), undefined);
  assert.equal(await s.remove(e.id), true);
  assert.deepEqual(await s.list(), []);
  assert.equal(await s.remove('nope'), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/scheduleStore.js'`.

- [ ] **Step 3: Create `lib/scheduleStore.js`**

```javascript
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createScheduleStore(path) {
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function write(list) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(list, null, 2) + '\n', 'utf8');
  }
  return {
    list: read,
    async add({ folderId, playbook, cron, enabled = true }) {
      const entry = { id: randomUUID(), folderId, playbook, cron, enabled, lastRun: null, lastResult: null };
      const list = await read();
      list.push(entry);
      await write(list);
      return entry;
    },
    async update(id, patch) {
      const list = await read();
      const entry = list.find((s) => s.id === id);
      if (!entry) return undefined;
      Object.assign(entry, patch);
      await write(list);
      return entry;
    },
    async remove(id) {
      const list = await read();
      const i = list.findIndex((s) => s.id === id);
      if (i === -1) return false;
      list.splice(i, 1);
      await write(list);
      return true;
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/lib/scheduleStore.js ansible-incus/test/scheduleStore.test.js
git commit -m "feat: add schedules store"
```

---

### Task 4: `lib/scheduler.js` — node-cron scheduler

**Files:**
- Create: `ansible-incus/lib/scheduler.js`
- Modify: `ansible-incus/package.json` (add `node-cron`)
- Test: `ansible-incus/test/scheduler.test.js`

**Interfaces:**
- Consumes: a `scheduleStore` (Task 3); a `runPlaybook({folderId, playbook})` callback returning `Promise<{status}>` (throws `Error('already running')` when the target is busy).
- Produces: `createScheduler({ store, runPlaybook, cron=nodeCron })` → `{ reload(), stop(), fire(id) }`.
  - `reload()` stops existing jobs, then registers a cron job per **enabled** schedule with a valid cron expr.
  - Firing calls `runPlaybook`, then records `lastRun` (ISO now) + `lastResult` (`status`, or `'skipped'` when already-running, or `'error'`).
  - `fire(id)` is exposed for testing/manual trigger.

- [ ] **Step 1: Add the `node-cron` dependency**

Run: `cd ansible-incus && npm install node-cron@^3.0.3`
Expected: `node-cron` under `dependencies`.

- [ ] **Step 2: Write the failing test** — `test/scheduler.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler } from '../lib/scheduler.js';

function fakeCron() {
  const jobs = [];
  return {
    jobs,
    validate: () => true,
    schedule: (expr, fn) => { const job = { expr, fn, stopped: false, stop() { this.stopped = true; } }; jobs.push(job); return job; },
  };
}
function memStore(initial = []) {
  let list = [...initial];
  return {
    list: async () => list.map((s) => ({ ...s })),
    update: async (id, patch) => { const e = list.find((s) => s.id === id); if (e) Object.assign(e, patch); return e; },
    _raw: () => list,
  };
}

test('reload registers a job per enabled schedule only', async () => {
  const cron = fakeCron();
  const store = memStore([
    { id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true },
    { id: 'b', folderId: 'f', playbook: 'b.yml', cron: '* * * * *', enabled: false },
  ]);
  const scheduler = createScheduler({ store, runPlaybook: async () => ({ status: 'success' }), cron });
  await scheduler.reload();
  assert.equal(cron.jobs.length, 1);
});

test('firing runs the playbook and records lastRun/lastResult', async () => {
  const cron = fakeCron();
  const store = memStore([{ id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true }]);
  const seen = [];
  const scheduler = createScheduler({ store, runPlaybook: async (x) => { seen.push(x); return { status: 'success' }; }, cron });
  await scheduler.reload();
  await cron.jobs[0].fn(); // simulate a cron firing
  assert.deepEqual(seen[0], { folderId: 'f', playbook: 'a.yml' });
  assert.equal(store._raw()[0].lastResult, 'success');
  assert.ok(store._raw()[0].lastRun);
});

test('already-running run is recorded as skipped', async () => {
  const cron = fakeCron();
  const store = memStore([{ id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true }]);
  const scheduler = createScheduler({ store, runPlaybook: async () => { throw new Error('already running'); }, cron });
  await scheduler.reload();
  await scheduler.fire('a');
  assert.equal(store._raw()[0].lastResult, 'skipped');
});

test('reload stops previously registered jobs', async () => {
  const cron = fakeCron();
  const store = memStore([{ id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true }]);
  const scheduler = createScheduler({ store, runPlaybook: async () => ({ status: 'success' }), cron });
  await scheduler.reload();
  const first = cron.jobs[0];
  await scheduler.reload();
  assert.equal(first.stopped, true);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/scheduler.js'`.

- [ ] **Step 4: Create `lib/scheduler.js`**

```javascript
import nodeCron from 'node-cron';

export function createScheduler({ store, runPlaybook, cron = nodeCron }) {
  const tasks = new Map(); // scheduleId -> cron task

  function stop() {
    for (const t of tasks.values()) t.stop();
    tasks.clear();
  }

  async function reload() {
    stop();
    for (const s of await store.list()) {
      if (!s.enabled || !cron.validate(s.cron)) continue;
      tasks.set(s.id, cron.schedule(s.cron, () => fire(s.id)));
    }
  }

  async function fire(id) {
    const schedule = (await store.list()).find((s) => s.id === id);
    if (!schedule) return;
    let status;
    try {
      const result = await runPlaybook({ folderId: schedule.folderId, playbook: schedule.playbook });
      status = result?.status || 'unknown';
    } catch (err) {
      status = err.message === 'already running' ? 'skipped' : 'error';
    }
    await store.update(id, { lastRun: new Date().toISOString(), lastResult: status });
  }

  return { reload, stop, fire };
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/lib/scheduler.js ansible-incus/package.json ansible-incus/package-lock.json ansible-incus/test/scheduler.test.js
git commit -m "feat: add node-cron scheduler that runs and records scheduled playbooks"
```

---

### Task 5: `routes/schedules.js` + wire scheduler & notifier into `createApp`

**Files:**
- Create: `ansible-incus/routes/schedules.js`
- Modify: `ansible-incus/server.js` (build scheduleStore/scheduler/notifier; inject `cron`/`schedulesPath`/`fetchFn`; mount routes; entry-point `reload()`)
- Test: `ansible-incus/test/schedules.test.js`

**Interfaces:**
- Consumes: `createScheduleStore` (T3), `createScheduler` (T4), `attachNotifier` (T1), `playbookRunSpec` (T2), the runner (Phase 2).
- Produces:
  - `scheduleRoutes({ store, scheduler, cron=nodeCron })` → Router: `GET /api/schedules`; `POST /api/schedules {folderId,playbook,cron,enabled?}` → 201 (400 missing fields / invalid cron); `PUT /api/schedules/:id` → 200 (400 invalid cron, 404 missing); `DELETE /api/schedules/:id` → 200 (404 missing). POST/PUT/DELETE call `scheduler.reload()`.
  - `createApp({ configPath, spawn, runsDir, schedulesPath, cron, fetchFn })` builds the schedule stack, exposes `app.locals.scheduler` and `app.locals.scheduleStore`, mounts `scheduleRoutes`, and attaches the notifier to the runner.

- [ ] **Step 1: Create `routes/schedules.js`**

```javascript
import { Router } from 'express';
import nodeCron from 'node-cron';
import { asyncHandler } from '../lib/asyncHandler.js';

export function scheduleRoutes({ store, scheduler, cron = nodeCron }) {
  const router = Router();

  router.get('/api/schedules', asyncHandler(async (_req, res) => {
    res.json(await store.list());
  }));

  router.post('/api/schedules', asyncHandler(async (req, res) => {
    const { folderId, playbook, cron: expr, enabled } = req.body || {};
    if (!folderId || !playbook || !expr) return res.status(400).json({ error: 'folderId, playbook, cron required' });
    if (!cron.validate(expr)) return res.status(400).json({ error: 'invalid cron expression' });
    const entry = await store.add({ folderId, playbook, cron: expr, enabled: enabled !== false });
    await scheduler.reload();
    res.status(201).json(entry);
  }));

  router.put('/api/schedules/:id', asyncHandler(async (req, res) => {
    const patch = {};
    for (const k of ['folderId', 'playbook', 'cron', 'enabled']) {
      if (k in (req.body || {})) patch[k] = req.body[k];
    }
    if (patch.cron && !cron.validate(patch.cron)) return res.status(400).json({ error: 'invalid cron expression' });
    const updated = await store.update(req.params.id, patch);
    if (!updated) return res.status(404).json({ error: 'not found' });
    await scheduler.reload();
    res.json(updated);
  }));

  router.delete('/api/schedules/:id', asyncHandler(async (req, res) => {
    const ok = await store.remove(req.params.id);
    if (!ok) return res.status(404).json({ error: 'not found' });
    await scheduler.reload();
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 2: Wire into `server.js`** — add imports, build the stack inside `createApp`, and mount. Add:

```javascript
import { join } from 'node:path'; // already imported — reuse
import { createScheduleStore } from './lib/scheduleStore.js';
import { createScheduler } from './lib/scheduler.js';
import { attachNotifier } from './lib/notify.js';
import { playbookRunSpec } from './lib/playbookRunSpec.js';
import { scheduleRoutes } from './routes/schedules.js';
```

Change the signature to `createApp({ configPath, spawn, runsDir, schedulesPath, cron, fetchFn } = {})` and, after the runner/tickets are built, add:

```javascript
  // Scheduler + notifications (Phase 4).
  const scheduleStore = createScheduleStore(schedulesPath || join(__dirname, 'data', 'schedules.json'));
  // Start a scheduled playbook run and resolve to its final status.
  async function runScheduledPlaybook({ folderId, playbook }) {
    const cfg = await getConfig();
    const spec = playbookRunSpec(cfg, { folderId, name: playbook }); // throws unknown folderId / invalid name
    const run = await runner.start({ type: 'scheduled', ...spec });   // throws 'already running'
    const status = await new Promise((resolve) => {
      const onStatus = (m) => { if (m.runId === run.id) { runner.off('status', onStatus); resolve(m.status); } };
      runner.on('status', onStatus);
    });
    return { runId: run.id, status };
  }
  const scheduler = createScheduler({ store: scheduleStore, runPlaybook: runScheduledPlaybook, cron });
  app.locals.scheduleStore = scheduleStore;
  app.locals.scheduler = scheduler;
  attachNotifier({ runner, getConfig, store, fetchFn });
```

Then mount alongside the other `/api` routers (after `app.use('/api', requireAuth)`, before `express.static`):

```javascript
  app.use(scheduleRoutes({ store: scheduleStore, scheduler, cron }));
```

> Note: `createApp` does NOT call `scheduler.reload()` — so tests (and a bare import) never start real cron jobs. Only the entry point reloads (next step). When `cron`/`fetchFn` are undefined they default to `node-cron`/`globalThis.fetch` inside the respective modules.

- [ ] **Step 3: Reload schedules at startup** — in `server.js`'s entry-point block, after `attachWebSocket(...)`, add:

```javascript
  await app.locals.scheduler.reload();
```

- [ ] **Step 4: Write the failing test** — `test/schedules.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createApp } from '../server.js';

function fakeCron() {
  return { validate: (e) => e !== 'bad cron', schedule: () => ({ stop() {} }) };
}
function fakeChild() {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  queueMicrotask(() => { c.stdout.emit('data', Buffer.from('ok\n')); c.emit('close', 0, null); });
  return c;
}

async function appWith() {
  const dir = await mkdtemp(join(tmpdir(), 'sc-'));
  const pbdir = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pbdir, 'site.yml'), '---\n[]\n');
  const configPath = join(dir, 'config.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 's'; cfg.passwordHash = await hashPassword('pw');
  cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pbdir }];
  await saveConfig(configPath, cfg);
  return createApp({ configPath, cron: fakeCron(), schedulesPath: join(dir, 'schedules.json'), spawn: () => fakeChild() });
}
async function agent(app) { const a = request.agent(app); await a.post('/login').send({ password: 'pw' }); return a; }

test('schedules require auth', async () => {
  const app = await appWith();
  assert.equal((await request(app).get('/api/schedules')).status, 401);
});

test('CRUD + cron validation', async () => {
  const app = await appWith();
  const a = await agent(app);
  assert.equal((await a.post('/api/schedules').send({ folderId: 'f1', playbook: 'site.yml', cron: 'bad cron' })).status, 400);
  const created = await a.post('/api/schedules').send({ folderId: 'f1', playbook: 'site.yml', cron: '0 2 * * *' });
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.equal((await a.get('/api/schedules')).body.length, 1);
  assert.equal((await a.put(`/api/schedules/${id}`).send({ enabled: false })).body.enabled, false);
  assert.equal((await a.delete(`/api/schedules/${id}`)).status, 200);
  assert.equal((await a.get('/api/schedules')).body.length, 0);
});

test('firing a schedule runs the playbook and records the result', async () => {
  const app = await appWith();
  const a = await agent(app);
  const created = await a.post('/api/schedules').send({ folderId: 'f1', playbook: 'site.yml', cron: '0 2 * * *' });
  await app.locals.scheduler.fire(created.body.id);
  // wait for the fake run to complete and the schedule to be updated
  let last = null;
  for (let i = 0; i < 20; i++) {
    last = (await a.get('/api/schedules')).body[0]?.lastResult;
    if (last) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(last, 'success');
});
```

- [ ] **Step 5: Run tests to verify pass**

Run: `cd ansible-incus && npm test`
Expected: FAIL first (routes/module missing); after Steps 1–3, PASS (incl. the fire→run→record integration via a fake spawn). All prior tests remain green.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/routes/schedules.js ansible-incus/server.js ansible-incus/test/schedules.test.js
git commit -m "feat: add schedules API and wire scheduler + notifier into the app"
```

---

### Task 6: Frontend — Schedules tab + Notifications settings

**Files:**
- Modify: `ansible-incus/public/index.html`, `ansible-incus/public/app.js`, `ansible-incus/public/styles.css`
- Test: `ansible-incus/test/static.test.js` (extend)

**Interfaces:**
- Consumes: `GET/POST/PUT/DELETE /api/schedules`, `GET /api/folders`, `GET/PUT /api/config`; reuses `$`, `api`, `esc`.
- Produces: the Schedules tab + a Notifications settings block. Verified manually + a static assertion.

- [ ] **Step 1: `index.html`** — add the nav entry, the Schedules view, and a Notifications block in Settings.

Nav (after the `inventory` link):

```html
      <a data-view="schedules">◷ Schedules</a>
```

Schedules view (after the `#inventory` view):

```html
        <div class="view" id="schedules">
          <div class="panel">
            <h2>New Schedule</h2>
            <div class="formgrid" style="grid-template-columns:1.5fr 1.5fr 1.5fr auto">
              <select id="scFolder" class="mono"></select>
              <input id="scPlaybook" class="mono" placeholder="playbook.yml" />
              <input id="scCron" class="mono" placeholder="cron e.g. 0 2 * * *" />
              <button id="scAdd" class="btn magenta">+ Add</button>
            </div>
            <div id="scMsg" class="hint"></div>
          </div>
          <div class="panel">
            <h2>Active Schedules</h2>
            <table id="scTable"></table>
          </div>
        </div>
```

Notifications block inside the `#settings` view (append after the Playbook Folders panel):

```html
          <div class="panel">
            <h2>Notifications</h2>
            <div class="formgrid" style="grid-template-columns:2fr 1fr auto">
              <input id="ntUrl" class="mono" placeholder="Discord/webhook URL" />
              <select id="ntOn"><option value="failure">failure</option><option value="success">success</option><option value="both">both</option></select>
              <button id="ntSave" class="btn magenta">Save</button>
            </div>
            <div id="ntMsg" class="hint"></div>
          </div>
```

- [ ] **Step 2: `styles.css`** — no new rules required (reuses `.panel`/`.formgrid`/`table`/`.badge`). Skip.

- [ ] **Step 3: `app.js`** — append the schedules + notifications logic (reuses `$`, `api`, `esc`).

```javascript
// ---- Schedules (Phase 4) ----
async function loadSchedules() {
  // populate folder dropdown
  const folders = await (await api('/api/folders')).json();
  $('scFolder').innerHTML = folders.map((f) => `<option value="${esc(f.id)}">${esc(f.label)}</option>`).join('');
  const rows = await (await api('/api/schedules')).json();
  $('scTable').innerHTML = '<tr><th>Folder</th><th>Playbook</th><th>Cron</th><th>Enabled</th><th>Last</th><th></th></tr>' +
    rows.map((s) => `<tr>
      <td>${esc(s.folderId)}</td><td>${esc(s.playbook)}</td><td>${esc(s.cron)}</td>
      <td>${s.enabled ? 'yes' : 'no'}</td>
      <td>${esc(s.lastResult || '—')}</td>
      <td><button class="btn tiny" data-toggle="${esc(s.id)}" data-en="${s.enabled ? '0' : '1'}">${s.enabled ? 'Disable' : 'Enable'}</button>
          <button class="btn tiny red" data-del="${esc(s.id)}">Delete</button></td></tr>`).join('');
  $('scTable').querySelectorAll('button[data-toggle]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/schedules/${b.dataset.toggle}`, { method: 'PUT', body: JSON.stringify({ enabled: b.dataset.en === '1' }) });
    loadSchedules();
  }));
  $('scTable').querySelectorAll('button[data-del]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/schedules/${b.dataset.del}`, { method: 'DELETE' });
    loadSchedules();
  }));
}
$('scAdd').addEventListener('click', async () => {
  const body = { folderId: $('scFolder').value, playbook: $('scPlaybook').value.trim(), cron: $('scCron').value.trim() };
  const res = await api('/api/schedules', { method: 'POST', body: JSON.stringify(body) });
  if (res.ok) { $('scPlaybook').value = ''; $('scCron').value = ''; $('scMsg').textContent = 'Added'; loadSchedules(); }
  else $('scMsg').textContent = (await res.json()).error || 'error';
});
document.querySelector('.nav a[data-view="schedules"]').addEventListener('click', loadSchedules);

// ---- Notifications settings (Phase 4) ----
$('ntSave').addEventListener('click', async () => {
  const res = await api('/api/config', { method: 'PUT', body: JSON.stringify({ notify: { webhookUrl: $('ntUrl').value.trim() || null, on: $('ntOn').value } }) });
  $('ntMsg').textContent = res.ok ? 'Saved' : 'Save failed';
});
```

Also, inside the existing `boot()` (after the config is fetched), populate the notify fields from `cfg.notify`:

```javascript
  // in boot(), where cfg is available:
  if (cfg.notify) { $('ntUrl').value = cfg.notify.webhookUrl || ''; $('ntOn').value = cfg.notify.on || 'failure'; }
```

- [ ] **Step 4: Extend `test/static.test.js`**

```javascript
test('GET / includes the schedules tab and notifications settings', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /data-view="schedules"/);
  assert.match(res.text, /id="scTable"/);
  assert.match(res.text, /id="ntUrl"/);
});
```

- [ ] **Step 5: Run tests + manual smoke**

Run: `cd ansible-incus && npm test` → all green (prior + new static assertion).
Manual: `npm start`, log in, **Settings** → set a webhook URL + `both`, Save. **Schedules** → pick a folder, enter a playbook name + a near-future cron (e.g. `* * * * *` for every minute), **Add**; wait a minute and confirm the row's **Last** shows a result and (if a webhook is set) a message posts. Toggle **Disable** and **Delete**.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/public/index.html ansible-incus/public/app.js ansible-incus/test/static.test.js
git commit -m "feat: add schedules tab and notifications settings to the UI"
```

---

### Task 7: Docs — scheduler + notifications

**Files:**
- Modify: `ansible-incus/README.md`

- [ ] **Step 1: Add sections to `README.md`**

```markdown
## Schedules

The **Schedules** tab runs saved playbooks on a cron schedule (via `node-cron`, in-process). Add a
schedule (folder + playbook + cron expression), enable/disable it, or delete it; each entry records
its last result. Scheduling only fires **while the app is running** — pair it with the systemd unit
(see *Run as a service*) for always-on scheduling.

## Notifications

Set a webhook URL (Discord-compatible) and a trigger (`failure` / `success` / `both`) under
**Settings → Notifications**. When a run finishes (manual, adhoc, or scheduled) matching the trigger,
the app POSTs a short summary (type, target, exit code, duration, run id) to the webhook. Webhook
failures are swallowed and never affect the run.
```

- [ ] **Step 2: Confirm suite still green**

Run: `cd ansible-incus && npm test`
Expected: all tests PASS (no code changed).

- [ ] **Step 3: Commit**

```bash
git add ansible-incus/README.md
git commit -m "docs: document the scheduler and notifications"
```

---

## Self-Review

**Spec coverage (Phase 4 — Scheduler + Notifications):**
- `data/schedules.json` shape `[{id,folderId,playbook,cron,enabled,lastRun,lastResult}]` → Task 3. ✅
- On startup and on any change, (re)register node-cron jobs for enabled entries → Task 4 (`reload`) + Task 5 (routes call `reload`; entry-point reload). ✅
- A firing invokes the runner with `type:'scheduled'`, then triggers a notification → Task 5 (`runScheduledPlaybook` uses `type:'scheduled'`) + Task 1 (`attachNotifier` fires on the runner `status` globally). ✅
- Notifications: `notify.webhookUrl` + `notify.on` (`success|failure|both`), POST a JSON summary (type, target, exit code, duration, log ref) → Task 1. ✅
- In-app scheduling only while the service runs → documented (Task 7) + entry-point reload (Task 5). ✅
- Deferred (correctly out of Phase 4): ansible-lint, Vault editor, Dockerfile, log-redaction hardening (Phase 5). Email notifications remain out of scope (webhook only, per spec).

**Placeholder scan:** No TBD/TODO; every code/test step has real content.

**Type consistency:** `createScheduleStore(path)` → `{list,add,update,remove}`; `createScheduler({store,runPlaybook,cron})` → `{reload,stop,fire}`; `runPlaybook`/`runScheduledPlaybook` → `Promise<{status}>`; `shouldNotify`/`buildPayload`/`sendNotification`/`attachNotifier`; `playbookRunSpec(cfg,{folderId,name,check})` → `{cmd,args,target}`; `scheduleRoutes({store,scheduler,cron})`; and `createApp({configPath,spawn,runsDir,schedulesPath,cron,fetchFn})` are used consistently across tasks. The schedule shape is uniform across store/scheduler/routes/UI. The runner `status` event `{runId,status,exitCode}` (Phase 2) is consumed unchanged by both `attachNotifier` and `runScheduledPlaybook`.

## Follow-on Plans
- **Phase 5:** ansible-lint button, Vault decrypt/encrypt in the editor, Dockerfile, log-redaction hardening — plus the Phase 1–3 follow-ups logged in `.superpowers/sdd/progress.md` (incl. the Phase 3.1 UI cleanup).
```
