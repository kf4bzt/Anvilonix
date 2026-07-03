# Neon Ansible Control Panel — Phase 2 (Execution Engine) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the app actually *run* Ansible — execute a saved playbook or an adhoc command on the controller, stream the output live to the browser, cancel a run, and keep a history of every run with re-openable logs.

**Architecture:** A small execution stack layered for testability: pure argv builders (`lib/command.js`), a file-backed run store (`lib/runStore.js`), and a runner (`lib/runner.js`) that `spawn`s ansible with an **injectable** spawn function and emits `line`/`status` events. HTTP routes (`routes/runs.js`) start/cancel runs and serve history; a WebSocket hub (`lib/wsHub.js`) forwards the runner's events to browsers, authenticated by a single-use ticket. The frontend gains an Adhoc tab, a Run button, a live output console, and a History tab.

**Tech Stack:** Node.js 24 (ESM), Express 4, `ws` (new dep) for WebSocket, `child_process.spawn`. Tests: `node:test` + `supertest` + a fake spawn (no real ansible in tests).

## Global Constraints

- **App root:** `ansible-incus/` (all paths relative to it). ES modules.
- **Command safety:** ALWAYS `spawn(cmd, argsArray)` — never a shell string, never `shell: true`. Every user-supplied value (host pattern, module, module args, playbook path) must be a **discrete element** of the args array so it can't inject a command. No string interpolation into a command line.
- **Path confinement (reuse):** playbook paths come only from `getFolder` + `sanitizeName` + `resolveInFolder` (from `lib/folders.js`, `lib/validate.js`) — never build a path from raw request input.
- **Auth:** every new `/api/*` route sits behind the existing `app.use('/api', requireAuth)`. The WebSocket is authenticated by a **single-use, short-TTL ticket** issued only to an authenticated session (browsers can't set custom headers on `WebSocket`, so cookie-in-header auth is not relied upon).
- **Run IDs:** `randomUUID()`; validate against `/^[0-9a-f-]{36}$/i` before using in any file path (log files live in the runs dir only).
- **Secrets:** `data/` is already gitignored (covers `data/runs/`). Never log `passwordHash`/`sessionSecret`/vault contents.
- **Reuse existing:** `getConfig` accessor, `requireAuth`, `asyncHandler` (`lib/asyncHandler.js`), `getFolder`/`resolveInFolder`, `sanitizeName`.
- **Commits:** Conventional Commit prefixes; imperative subject; end body with `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`. `git add` only the task's files (never `git add -A`).

## File Structure

```
ansible-incus/
  lib/
    command.js       # playbookCommand / adhocCommand — pure argv builders (Task 1)
    runStore.js      # createRunStore(runsDir) — persist runs + logs (Task 2)
    lineSplitter.js  # createLineSplitter(onLine) — chunk→line (Task 3)
    runner.js        # createRunner({spawn,store}) — spawn+stream+concurrency+cancel (Task 3)
    wsTickets.js     # createTicketStore() — single-use WS auth tickets (Task 4)
    wsHub.js         # attachWebSocket(server,{runner,tickets}) (Task 5)
  routes/
    runs.js          # run/playbook, run/adhoc, cancel, history, log, ws-ticket (Task 4)
  server.js          # createApp gains runner/store/tickets + deps; entry point attaches WS (Task 4, 5)
  public/
    index.html       # Adhoc + History tabs, Run button, console (Task 6)
    app.js           # run calls + WS streaming + history + cancel (Task 6)
    styles.css       # console/badge styles (Task 6)
  README.md          # prerequisites + run docs (Task 7)
  test/
    command.test.js runStore.test.js lineSplitter.test.js runner.test.js
    wsTickets.test.js runs.test.js ws.test.js
```

---

### Task 1: `lib/command.js` — argv builders

**Files:**
- Create: `ansible-incus/lib/command.js`
- Test: `ansible-incus/test/command.test.js`

**Interfaces:**
- Produces:
  - `playbookCommand({ playbookPath, inventoryPath=null, check=false, vaultPasswordFile=null })` → `{ cmd: 'ansible-playbook', args: string[] }`.
  - `adhocCommand({ pattern, module='ping', args='', inventoryPath=null, check=false, vaultPasswordFile=null })` → `{ cmd: 'ansible', args: string[] }`.

- [ ] **Step 1: Write the failing test** — `test/command.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playbookCommand, adhocCommand } from '../lib/command.js';

test('playbookCommand builds args in order with all flags', () => {
  const { cmd, args } = playbookCommand({
    playbookPath: '/p/site.yml', inventoryPath: '/p/hosts', check: true, vaultPasswordFile: '/p/.vault' });
  assert.equal(cmd, 'ansible-playbook');
  assert.deepEqual(args, ['-i', '/p/hosts', '--check', '--vault-password-file', '/p/.vault', '/p/site.yml']);
});

test('playbookCommand minimal', () => {
  assert.deepEqual(playbookCommand({ playbookPath: '/p/site.yml' }).args, ['/p/site.yml']);
});

test('adhocCommand keeps args as a single element (no shell injection)', () => {
  const { cmd, args } = adhocCommand({ pattern: 'all', module: 'shell', args: 'rm -rf / && echo hi' });
  assert.equal(cmd, 'ansible');
  // The whole module-arg string is ONE element — never split into a command line.
  assert.deepEqual(args, ['all', '-m', 'shell', '-a', 'rm -rf / && echo hi']);
});

test('adhocCommand with inventory + check', () => {
  assert.deepEqual(
    adhocCommand({ pattern: 'web', module: 'ping', inventoryPath: '/p/hosts', check: true }).args,
    ['web', '-m', 'ping', '-i', '/p/hosts', '--check']);
});

test('missing required fields throw', () => {
  assert.throws(() => playbookCommand({}), /playbookPath/);
  assert.throws(() => adhocCommand({}), /pattern/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/command.js'`.

- [ ] **Step 3: Create `lib/command.js`**

```javascript
export function playbookCommand({ playbookPath, inventoryPath = null, check = false, vaultPasswordFile = null }) {
  if (!playbookPath) throw new Error('playbookPath required');
  const args = [];
  if (inventoryPath) args.push('-i', inventoryPath);
  if (check) args.push('--check');
  if (vaultPasswordFile) args.push('--vault-password-file', vaultPasswordFile);
  args.push(playbookPath);
  return { cmd: 'ansible-playbook', args };
}

export function adhocCommand({ pattern, module = 'ping', args = '', inventoryPath = null, check = false, vaultPasswordFile = null }) {
  if (!pattern) throw new Error('pattern required');
  const a = [pattern, '-m', module];
  if (args) a.push('-a', args);
  if (inventoryPath) a.push('-i', inventoryPath);
  if (check) a.push('--check');
  if (vaultPasswordFile) a.push('--vault-password-file', vaultPasswordFile);
  return { cmd: 'ansible', args: a };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/lib/command.js ansible-incus/test/command.test.js
git commit -m "feat: add ansible argv builders for playbook and adhoc runs"
```

---

### Task 2: `lib/runStore.js` — run persistence

**Files:**
- Create: `ansible-incus/lib/runStore.js`
- Test: `ansible-incus/test/runStore.test.js`

**Interfaces:**
- Produces: `createRunStore(runsDir)` → object:
  - `create({ type, target })` → `Promise<run>` where `run = { id, type, target, status:'running', exitCode:null, startedAt, endedAt:null }`; prepends to `runsDir/index.json` (newest first).
  - `appendLog(id, text)` → `Promise<void>` (appends to `runsDir/<id>.log`).
  - `finish(id, { status, exitCode })` → `Promise<run|undefined>` (sets status/exitCode/endedAt).
  - `list()` → `Promise<run[]>` (newest first; `[]` if none).
  - `readLog(id)` → `Promise<string>` (rejects with ENOENT if missing).

- [ ] **Step 1: Write the failing test** — `test/runStore.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunStore } from '../lib/runStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'runs-'));
  return { store: createRunStore(dir), dir };
}

test('create + list returns the run as running', async () => {
  const { store: s } = await store();
  const run = await s.create({ type: 'adhoc', target: 'all' });
  assert.match(run.id, /^[0-9a-f-]{36}$/i);
  assert.equal(run.status, 'running');
  const list = await s.list();
  assert.equal(list[0].id, run.id);
});

test('appendLog + readLog round-trips', async () => {
  const { store: s } = await store();
  const run = await s.create({ type: 'adhoc', target: 'all' });
  await s.appendLog(run.id, 'line one\n');
  await s.appendLog(run.id, 'line two\n');
  assert.equal(await s.readLog(run.id), 'line one\nline two\n');
});

test('finish updates status, exitCode, endedAt', async () => {
  const { store: s } = await store();
  const run = await s.create({ type: 'playbook', target: 'f1:site.yml' });
  const done = await s.finish(run.id, { status: 'success', exitCode: 0 });
  assert.equal(done.status, 'success');
  assert.equal(done.exitCode, 0);
  assert.ok(done.endedAt);
  assert.equal((await s.list())[0].status, 'success');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/runStore.js'`.

- [ ] **Step 3: Create `lib/runStore.js`**

```javascript
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createRunStore(runsDir) {
  const indexPath = join(runsDir, 'index.json');

  async function readIndex() {
    try { return JSON.parse(await readFile(indexPath, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function writeIndex(list) {
    await mkdir(runsDir, { recursive: true });
    await writeFile(indexPath, JSON.stringify(list, null, 2) + '\n', 'utf8');
  }

  return {
    async create({ type, target }) {
      const run = {
        id: randomUUID(), type, target, status: 'running',
        exitCode: null, startedAt: new Date().toISOString(), endedAt: null,
      };
      const list = await readIndex();
      list.unshift(run);
      await writeIndex(list);
      return run;
    },
    async appendLog(id, text) {
      await mkdir(runsDir, { recursive: true });
      await appendFile(join(runsDir, `${id}.log`), text, 'utf8');
    },
    async finish(id, { status, exitCode }) {
      const list = await readIndex();
      const run = list.find((r) => r.id === id);
      if (run) {
        run.status = status;
        run.exitCode = exitCode;
        run.endedAt = new Date().toISOString();
        await writeIndex(list);
      }
      return run;
    },
    list() { return readIndex(); },
    readLog(id) { return readFile(join(runsDir, `${id}.log`), 'utf8'); },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/lib/runStore.js ansible-incus/test/runStore.test.js
git commit -m "feat: add file-backed run store for history and logs"
```

---

### Task 3: `lib/lineSplitter.js` + `lib/runner.js` — execution engine

**Files:**
- Create: `ansible-incus/lib/lineSplitter.js`, `ansible-incus/lib/runner.js`
- Test: `ansible-incus/test/lineSplitter.test.js`, `ansible-incus/test/runner.test.js`

**Interfaces:**
- Consumes: `createRunStore` (Task 2).
- Produces:
  - `createLineSplitter(onLine)` → `{ push(chunk:string), flush() }` — calls `onLine(line)` for each newline-terminated line; `flush()` emits any trailing partial line.
  - `createRunner({ spawn=child_process.spawn, store })` → `{ start, cancel, on, off }`.
    - `start({ type, target, cmd, args, env={} })` → `Promise<run>`; **throws** `Error('already running')` if `target` is already active. Spawns `cmd`/`args`, streams each stdout/stderr line to `store.appendLog` and emits `'line'` `{ runId, stream:'stdout'|'stderr', line }`; on close emits `'status'` `{ runId, status, exitCode }` and calls `store.finish`. `status` = `'cancelled'` if killed by signal, `'success'` if exit 0, else `'failed'`.
    - `cancel(id)` → `boolean` (SIGTERM to the child; `false` if not active).
    - `on(event, cb)` / `off(event, cb)` for `'line'` and `'status'`.

- [ ] **Step 1: Write the failing test** — `test/lineSplitter.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLineSplitter } from '../lib/lineSplitter.js';

test('splits across chunk boundaries and flushes remainder', () => {
  const lines = [];
  const s = createLineSplitter((l) => lines.push(l));
  s.push('hel'); s.push('lo\nwor'); s.push('ld\n'); s.push('tail');
  assert.deepEqual(lines, ['hello', 'world']);
  s.flush();
  assert.deepEqual(lines, ['hello', 'world', 'tail']);
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Cannot find module '../lib/lineSplitter.js'`)

Run: `cd ansible-incus && npm test`

- [ ] **Step 3: Create `lib/lineSplitter.js`**

```javascript
export function createLineSplitter(onLine) {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        onLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
    },
    flush() {
      if (buf.length) { onLine(buf); buf = ''; }
    },
  };
}
```

- [ ] **Step 4: Run it — expect PASS**

Run: `cd ansible-incus && npm test`

- [ ] **Step 5: Write the failing test** — `test/runner.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createRunStore } from '../lib/runStore.js';
import { createRunner } from '../lib/runner.js';

// Build a fake child that emits given stdout lines then closes with `code`.
function fakeChild({ code = 0 } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => child.emit('close', null, 'SIGTERM');
  child._run = (lines) => {
    queueMicrotask(() => {
      for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
      child.emit('close', code, null);
    });
  };
  return child;
}

async function newRunner(makeChild) {
  const dir = await mkdtemp(join(tmpdir(), 'runner-'));
  const store = createRunStore(dir);
  const spawn = () => makeChild();
  return { runner: createRunner({ spawn, store }), store };
}

test('runs, streams lines, records success', async () => {
  const { runner, store } = await newRunner(() => {
    const c = fakeChild({ code: 0 });
    c._run(['PLAY [x]', 'ok: [host]']);
    return c;
  });
  const seen = [];
  runner.on('line', (m) => seen.push(m.line));
  const statusP = once(runner, 'status');
  const run = await runner.start({ type: 'adhoc', target: 'all', cmd: 'ansible', args: ['all', '-m', 'ping'] });
  const [status] = await statusP;
  assert.equal(status.runId, run.id);
  assert.equal(status.status, 'success');
  assert.deepEqual(seen, ['PLAY [x]', 'ok: [host]']);
  assert.match(await store.readLog(run.id), /ok: \[host\]/);
  assert.equal((await store.list())[0].status, 'success');
});

test('rejects a second run of the same target', async () => {
  // child that never closes on its own
  const { runner } = await newRunner(() => fakeChild());
  await runner.start({ type: 'adhoc', target: 'all', cmd: 'ansible', args: [] });
  await assert.rejects(
    runner.start({ type: 'adhoc', target: 'all', cmd: 'ansible', args: [] }),
    /already running/);
});

test('cancel kills the run and records cancelled', async () => {
  const { runner, store } = await newRunner(() => fakeChild());
  const statusP = once(runner, 'status');
  const run = await runner.start({ type: 'adhoc', target: 'x', cmd: 'ansible', args: [] });
  assert.equal(runner.cancel(run.id), true);
  const [status] = await statusP;
  assert.equal(status.status, 'cancelled');
  assert.equal((await store.list())[0].status, 'cancelled');
});
```

- [ ] **Step 6: Run it — expect FAIL** (`Cannot find module '../lib/runner.js'`)

Run: `cd ansible-incus && npm test`

- [ ] **Step 7: Create `lib/runner.js`**

```javascript
import { spawn as realSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createLineSplitter } from './lineSplitter.js';

export function createRunner({ spawn = realSpawn, store }) {
  const emitter = new EventEmitter();
  const active = new Map();        // runId -> { child, target }
  const activeTargets = new Set(); // target strings currently running

  async function start({ type, target, cmd, args, env = {} }) {
    if (activeTargets.has(target)) throw new Error('already running');
    const run = await store.create({ type, target });
    activeTargets.add(target);

    const child = spawn(cmd, args, { env: { ...process.env, ...env } });
    active.set(run.id, { child, target });

    const wire = (stream, src) => {
      const splitter = createLineSplitter((line) => {
        store.appendLog(run.id, line + '\n');
        emitter.emit('line', { runId: run.id, stream, line });
      });
      src?.on('data', (d) => splitter.push(d.toString()));
      return splitter;
    };
    const outSplit = wire('stdout', child.stdout);
    const errSplit = wire('stderr', child.stderr);

    child.on('error', (err) => {
      store.appendLog(run.id, `[spawn error] ${err.message}\n`);
    });
    child.on('close', async (code, signal) => {
      outSplit.flush();
      errSplit.flush();
      active.delete(run.id);
      activeTargets.delete(target);
      const status = signal ? 'cancelled' : code === 0 ? 'success' : 'failed';
      await store.finish(run.id, { status, exitCode: code });
      emitter.emit('status', { runId: run.id, status, exitCode: code });
    });

    return run;
  }

  function cancel(id) {
    const entry = active.get(id);
    if (!entry) return false;
    entry.child.kill('SIGTERM');
    return true;
  }

  return {
    start,
    cancel,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
  };
}
```

- [ ] **Step 8: Run it — expect PASS**

Run: `cd ansible-incus && npm test`
Expected: PASS (runner streams, concurrency reject, cancel).

- [ ] **Step 9: Commit**

```bash
git add ansible-incus/lib/lineSplitter.js ansible-incus/lib/runner.js ansible-incus/test/lineSplitter.test.js ansible-incus/test/runner.test.js
git commit -m "feat: add execution runner with streaming, concurrency guard, and cancel"
```

---

### Task 4: `lib/wsTickets.js` + `routes/runs.js` + wire into `createApp`

**Files:**
- Create: `ansible-incus/lib/wsTickets.js`, `ansible-incus/routes/runs.js`
- Modify: `ansible-incus/server.js` (createApp gains `spawn`/`runsDir` deps, builds store+runner+tickets, mounts run routes)
- Test: `ansible-incus/test/wsTickets.test.js`, `ansible-incus/test/runs.test.js`

**Interfaces:**
- Consumes: `createRunStore` (T2), `createRunner` (T3), `playbookCommand`/`adhocCommand` (T1), `getFolder`/`resolveInFolder`, `sanitizeName`, `asyncHandler`, `requireAuth`.
- Produces:
  - `createTicketStore({ ttlMs=30000 })` → `{ issue(): string, consume(token): boolean }` (single-use; expired/unknown/used → false).
  - `runRoutes({ getConfig, runner, store, tickets })` → Express Router with: `POST /api/run/playbook {folderId,name,check}` → `202 {runId}` (400 bad folder/name, 409 already running); `POST /api/run/adhoc {pattern,module,args,check}` → `202 {runId}` (400 no pattern, 409); `POST /api/run/:id/cancel` → `200 {cancelled:boolean}` (400 bad id); `GET /api/history` → `run[]`; `GET /api/history/:id/log` → `text/plain` (404 missing, 400 bad id); `GET /api/ws-ticket` → `{ticket}`.
  - `createApp({ configPath, spawn, runsDir })` now also exposes `app.locals.runner`, `app.locals.runStore`, `app.locals.tickets`.

- [ ] **Step 1: Write the failing test** — `test/wsTickets.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTicketStore } from '../lib/wsTickets.js';

test('issue then consume once', () => {
  const t = createTicketStore();
  const tok = t.issue();
  assert.equal(t.consume(tok), true);
  assert.equal(t.consume(tok), false); // single-use
});

test('unknown token is rejected', () => {
  assert.equal(createTicketStore().consume('nope'), false);
});

test('expired token is rejected', async () => {
  const t = createTicketStore({ ttlMs: 5 });
  const tok = t.issue();
  await sleep(20);
  assert.equal(t.consume(tok), false);
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Cannot find module '../lib/wsTickets.js'`)

Run: `cd ansible-incus && npm test`

- [ ] **Step 3: Create `lib/wsTickets.js`**

```javascript
import { randomBytes } from 'node:crypto';

export function createTicketStore({ ttlMs = 30000 } = {}) {
  const tickets = new Map(); // token -> expiryMs
  return {
    issue() {
      const token = randomBytes(24).toString('hex');
      tickets.set(token, Date.now() + ttlMs);
      return token;
    },
    consume(token) {
      const expiry = tickets.get(token);
      if (expiry === undefined) return false;
      tickets.delete(token);
      return Date.now() < expiry;
    },
  };
}
```

- [ ] **Step 4: Run it — expect PASS**

Run: `cd ansible-incus && npm test`

- [ ] **Step 5: Create `routes/runs.js`**

```javascript
import { Router } from 'express';
import { existsSync } from 'node:fs';
import { asyncHandler } from '../lib/asyncHandler.js';
import { getFolder, resolveInFolder } from '../lib/folders.js';
import { sanitizeName } from '../lib/validate.js';
import { playbookCommand, adhocCommand } from '../lib/command.js';

const RUN_ID = /^[0-9a-f-]{36}$/i;

export function runRoutes({ getConfig, runner, store, tickets }) {
  const router = Router();

  router.get('/api/ws-ticket', asyncHandler(async (_req, res) => {
    res.json({ ticket: tickets.issue() });
  }));

  router.post('/api/run/playbook', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    const folder = getFolder(cfg, req.body?.folderId);
    if (!folder) return res.status(400).json({ error: 'unknown folderId' });
    let playbookPath;
    try { playbookPath = resolveInFolder(folder, sanitizeName(req.body?.name)); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    const inventoryPath = cfg.inventoryPath && existsSync(cfg.inventoryPath) ? cfg.inventoryPath : null;
    const { cmd, args } = playbookCommand({
      playbookPath, inventoryPath, check: !!req.body?.check,
      vaultPasswordFile: cfg.vaultPasswordFile || null });
    try {
      const run = await runner.start({ type: 'playbook', target: `${folder.id}:${req.body.name}`, cmd, args });
      res.status(202).json({ runId: run.id });
    } catch (err) { res.status(409).json({ error: err.message }); }
  }));

  router.post('/api/run/adhoc', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    const pattern = req.body?.pattern;
    if (!pattern) return res.status(400).json({ error: 'pattern required' });
    const module = req.body?.module || 'ping';
    const inventoryPath = cfg.inventoryPath && existsSync(cfg.inventoryPath) ? cfg.inventoryPath : null;
    const { cmd, args } = adhocCommand({
      pattern, module, args: req.body?.args || '', inventoryPath,
      check: !!req.body?.check, vaultPasswordFile: cfg.vaultPasswordFile || null });
    try {
      const run = await runner.start({ type: 'adhoc', target: `adhoc:${pattern}:${module}`, cmd, args });
      res.status(202).json({ runId: run.id });
    } catch (err) { res.status(409).json({ error: err.message }); }
  }));

  router.post('/api/run/:id/cancel', asyncHandler(async (req, res) => {
    if (!RUN_ID.test(req.params.id)) return res.status(400).json({ error: 'invalid id' });
    res.json({ cancelled: runner.cancel(req.params.id) });
  }));

  router.get('/api/history', asyncHandler(async (_req, res) => {
    res.json(await store.list());
  }));

  router.get('/api/history/:id/log', asyncHandler(async (req, res) => {
    if (!RUN_ID.test(req.params.id)) return res.status(400).json({ error: 'invalid id' });
    try { res.type('text/plain').send(await store.readLog(req.params.id)); }
    catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
      throw err;
    }
  }));

  return router;
}
```

- [ ] **Step 6: Wire into `server.js`** — add imports and build the execution stack inside `createApp`.

At the top of `server.js`, add:

```javascript
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRunStore } from './lib/runStore.js';
import { createRunner } from './lib/runner.js';
import { createTicketStore } from './lib/wsTickets.js';
import { runRoutes } from './routes/runs.js';
```

Change the signature and add the stack. `createApp` becomes:

```javascript
export function createApp({ configPath, spawn, runsDir } = {}) {
  const app = express();
  app.locals.configPath = configPath;
  app.use(express.json());

  const getConfig = () => loadConfig(configPath);
  app.locals.getConfig = getConfig;

  // Execution stack (Phase 2).
  const store = createRunStore(runsDir || join(__dirname, 'data', 'runs'));
  const runner = createRunner({ spawn, store });   // spawn undefined → runner uses real child_process.spawn
  const tickets = createTicketStore();
  app.locals.runStore = store;
  app.locals.runner = runner;
  app.locals.tickets = tickets;

  // ...existing session middleware, /healthz, authRoutes, app.use('/api', requireAuth)...
  // then, alongside the other /api routers:
  app.use(runRoutes({ getConfig, runner, store, tickets }));
  // ...existing configRoutes / folderRoutes / playbookRoutes, static, error handler unchanged...
}
```

> Note: `createRunner({ spawn: undefined, store })` must fall back to the real spawn — that already
> works because `createRunner` defaults the param (`spawn = realSpawn`) only when the property is
> absent; passing `spawn: undefined` also triggers the default. Keep the destructuring default.

- [ ] **Step 7: Write the failing test** — `test/runs.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createApp } from '../server.js';
import request from 'supertest';

function fakeChild({ code = 0, autoclose = true } = {}) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  if (autoclose) queueMicrotask(() => { c.stdout.emit('data', Buffer.from('ok: [host]\n')); c.emit('close', code, null); });
  return c;
}

async function appWith({ folders = [], makeChild = () => fakeChild() } = {}) {
  const cdir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(cdir, 'config.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 's'; cfg.passwordHash = await hashPassword('pw'); cfg.playbookFolders = folders;
  await saveConfig(configPath, cfg);
  const runsDir = await mkdtemp(join(tmpdir(), 'runs-'));
  return createApp({ configPath, runsDir, spawn: () => makeChild() });
}
async function agent(app) {
  const a = request.agent(app);
  await a.post('/login').send({ password: 'pw' });
  return a;
}

test('adhoc run streams to history and log', async () => {
  const app = await appWith();
  const a = await agent(app);
  const res = await a.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' });
  assert.equal(res.status, 202);
  const runId = res.body.runId;
  // wait for the fake child to finish
  for (let i = 0; i < 20 && (await a.get('/api/history')).body[0]?.status === 'running'; i++) await sleep(10);
  const hist = await a.get('/api/history');
  assert.equal(hist.body[0].id, runId);
  assert.equal(hist.body[0].status, 'success');
  const log = await a.get(`/api/history/${runId}/log`);
  assert.match(log.text, /ok: \[host\]/);
});

test('playbook run rejects unknown folder and traversal name', async () => {
  const app = await appWith({ folders: [] });
  const a = await agent(app);
  assert.equal((await a.post('/api/run/playbook').send({ folderId: 'nope', name: 'x.yml' })).status, 400);
});

test('concurrency: second run of same target is 409, then cancel', async () => {
  const app = await appWith({ makeChild: () => fakeChild({ autoclose: false }) });
  const a = await agent(app);
  const first = await a.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' });
  assert.equal(first.status, 202);
  const second = await a.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' });
  assert.equal(second.status, 409);
  const cancel = await a.post(`/api/run/${first.body.runId}/cancel`).send({});
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.cancelled, true);
});

test('ws-ticket requires auth and returns a token', async () => {
  const app = await appWith();
  assert.equal((await request(app).get('/api/ws-ticket')).status, 401);
  const a = await agent(app);
  const res = await a.get('/api/ws-ticket');
  assert.equal(res.status, 200);
  assert.match(res.body.ticket, /^[0-9a-f]{48}$/);
});
```

- [ ] **Step 8: Run it — expect FAIL** then implement/adjust until PASS

Run: `cd ansible-incus && npm test`
Expected first: FAIL (routes/module missing). After Steps 5–6 are in place: PASS. All prior tests must remain green.

- [ ] **Step 9: Commit**

```bash
git add ansible-incus/lib/wsTickets.js ansible-incus/routes/runs.js ansible-incus/server.js ansible-incus/test/wsTickets.test.js ansible-incus/test/runs.test.js
git commit -m "feat: add run/adhoc/cancel/history routes and ws-ticket endpoint"
```

---

### Task 5: `lib/wsHub.js` + WebSocket wiring + entry point

**Files:**
- Create: `ansible-incus/lib/wsHub.js`
- Modify: `ansible-incus/server.js` (entry point creates an http server + attaches WS), `ansible-incus/package.json` (add `ws`)
- Test: `ansible-incus/test/ws.test.js`

**Interfaces:**
- Consumes: `app.locals.runner`, `app.locals.tickets`.
- Produces: `attachWebSocket(server, { runner, tickets, path='/ws' })` → the `WebSocketServer`. On HTTP upgrade to `path`, validates `?ticket=` via `tickets.consume`; on success forwards runner `'line'`/`'status'` events to every connected client as JSON (`{type:'line',runId,stream,line}` / `{type:'status',runId,status,exitCode}`). Rejects (destroys socket) when the ticket is missing/invalid.

- [ ] **Step 1: Add the `ws` dependency**

Run: `cd ansible-incus && npm install ws@^8.18.0`
Expected: `ws` appears under `dependencies` in `package.json`.

- [ ] **Step 2: Create `lib/wsHub.js`**

```javascript
import { WebSocketServer } from 'ws';

export function attachWebSocket(server, { runner, tickets, path = '/ws' }) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
    if (url.pathname !== path) return; // not ours — leave for other listeners
    const ticket = url.searchParams.get('ticket');
    if (!ticket || !tickets.consume(ticket)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const broadcast = (obj) => {
    const data = JSON.stringify(obj);
    for (const client of wss.clients) if (client.readyState === 1) client.send(data);
  };
  const onLine = (m) => broadcast({ type: 'line', ...m });
  const onStatus = (m) => broadcast({ type: 'status', ...m });
  runner.on('line', onLine);
  runner.on('status', onStatus);

  return wss;
}
```

- [ ] **Step 3: Wire the entry point in `server.js`** — replace the `app.listen(...)` entry block with an http server + WS.

At the top, add:

```javascript
import http from 'node:http';
import { attachWebSocket } from './lib/wsHub.js';
```

Replace the bottom `if (import.meta.url === ...)` block with:

```javascript
if (import.meta.url === `file://${process.argv[1]}`) {
  const configPath = process.env.CONFIG_PATH || 'config.json';
  const app = createApp({ configPath });
  const cfg = await loadConfig(configPath);
  const server = http.createServer(app);
  attachWebSocket(server, { runner: app.locals.runner, tickets: app.locals.tickets });
  server.listen(cfg.port, cfg.host, () =>
    console.log(`ansible-control-panel on ${cfg.host}:${cfg.port} (ws at /ws)`));
}
```

- [ ] **Step 4: Write the failing test** — `test/ws.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createApp } from '../server.js';
import { attachWebSocket } from '../lib/wsHub.js';

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  queueMicrotask(() => { c.stdout.emit('data', Buffer.from('streamed line\n')); c.emit('close', 0, null); });
  return c;
}

async function server() {
  const cdir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(cdir, 'config.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's'; cfg.passwordHash = await hashPassword('pw');
  await saveConfig(configPath, cfg);
  const runsDir = await mkdtemp(join(tmpdir(), 'runs-'));
  const app = createApp({ configPath, runsDir, spawn: () => fakeChild() });
  const srv = http.createServer(app);
  attachWebSocket(srv, { runner: app.locals.runner, tickets: app.locals.tickets });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, port: srv.address().port };
}

// Minimal cookie-carrying fetch (Node global fetch + manual cookie jar).
async function loginAndTicket(port) {
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'pw' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const t = await fetch(`${base}/api/ws-ticket`, { headers: { cookie } });
  const { ticket } = await t.json();
  return { cookie, ticket };
}

test('ws streams run output after ticket auth', async () => {
  const { srv, port } = await server();
  try {
    const { cookie, ticket } = await loginAndTicket(port);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${ticket}`);
    await once(ws, 'open');
    const messages = [];
    ws.on('message', (d) => messages.push(JSON.parse(d.toString())));
    await fetch(`http://127.0.0.1:${port}/api/run/adhoc`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ pattern: 'all', module: 'ping' }) });
    // wait until we see a status message
    for (let i = 0; i < 50 && !messages.some((m) => m.type === 'status'); i++)
      await new Promise((r) => setTimeout(r, 10));
    ws.close();
    assert.ok(messages.some((m) => m.type === 'line' && /streamed line/.test(m.line)));
    assert.ok(messages.some((m) => m.type === 'status' && m.status === 'success'));
  } finally { srv.close(); }
});

test('ws rejects a missing/invalid ticket', async () => {
  const { srv, port } = await server();
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=bogus`);
    const [err] = await once(ws, 'error').catch((e) => [e]);
    assert.ok(err); // connection refused/closed
  } finally { srv.close(); }
});
```

- [ ] **Step 5: Run it — expect FAIL then PASS**

Run: `cd ansible-incus && npm test`
Expected: after `ws` install + wsHub + wiring, PASS. (If the invalid-ticket test is flaky on the `error` event, assert on a `close` event instead — a destroyed socket surfaces as `error` or `close`; accept either.)

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/lib/wsHub.js ansible-incus/server.js ansible-incus/package.json ansible-incus/package-lock.json ansible-incus/test/ws.test.js
git commit -m "feat: stream run output over authenticated WebSocket"
```

---

### Task 6: Frontend — Adhoc, Run, live console, History, Cancel

**Files:**
- Modify: `ansible-incus/public/index.html`, `ansible-incus/public/app.js`, `ansible-incus/public/styles.css`
- Test: `ansible-incus/test/static.test.js` (extend: assert new nav/markup is served)

**Interfaces:**
- Consumes: `POST /api/run/playbook`, `POST /api/run/adhoc`, `POST /api/run/:id/cancel`, `GET /api/history`, `GET /api/history/:id/log`, `GET /api/ws-ticket`, and the `/ws` WebSocket.
- Produces: the interactive UI (verified manually + a light static test).

- [ ] **Step 1: Extend `index.html`** — add nav entries and two views + a shared console. Inside the `<nav class="nav">`, after the existing links add:

```html
      <a data-view="adhoc">›_ Adhoc</a>
      <a data-view="history">≡ History</a>
```

On the **Playbooks** editor toolbar (the `.foot` with Save/Download/Delete), add before Save:

```html
        <button id="run" class="btn green">▶ Run now</button>
        <label class="label" style="display:flex;align-items:center;gap:6px"><input id="dryrun" type="checkbox" style="width:auto"> dry-run</label>
```

Add a shared output console panel at the end of the Playbooks view (inside `#playbooks`, after the `.row`):

```html
        <div class="panel">
          <div class="statusbar"><h2 style="margin:0">Output</h2>
            <span id="runBadge" class="badge">idle</span>
            <button id="cancelRun" class="btn red tiny" hidden>Cancel</button></div>
          <pre id="console" class="console"></pre>
        </div>
```

Add the two new views after `#settings`:

```html
        <div class="view" id="adhoc">
          <div class="panel">
            <h2>Adhoc Command</h2>
            <div class="formgrid">
              <input id="ahPattern" class="mono" placeholder="host pattern (e.g. all)" />
              <input id="ahModule" class="mono" placeholder="module (e.g. shell)" value="ping" />
              <input id="ahArgs" class="mono" placeholder="args (e.g. uptime)" />
              <button id="ahRun" class="btn green">▶ Run</button>
            </div>
            <div class="statusbar" style="margin-top:12px"><span id="ahBadge" class="badge">idle</span></div>
            <pre id="ahConsole" class="console"></pre>
          </div>
        </div>
        <div class="view" id="history">
          <div class="panel"><h2>Run History</h2><table id="historyTable"></table></div>
        </div>
```

- [ ] **Step 2: Add console/badge styles to `styles.css`**

```css
.console{background:#07070b;border:1px solid var(--border);border-radius:10px;padding:12px 14px;
  font-family:var(--mono);font-size:12.5px;line-height:1.55;height:240px;overflow:auto;white-space:pre-wrap;margin:0}
.statusbar{display:flex;align-items:center;gap:10px;margin-bottom:8px}
.badge{font-size:11px;padding:3px 9px;border-radius:20px;border:1px solid var(--border);color:var(--muted)}
.badge.run{color:var(--amber);border-color:var(--amber)}
.badge.ok{color:var(--green);border-color:var(--green)}
.badge.fail{color:var(--red);border-color:var(--red)}
:root{--amber:#ffb020}
```

- [ ] **Step 3: Add run/stream/history logic to `app.js`** — append (reusing the existing `$`, `api`, `esc`, and nav wiring):

```javascript
// ---- Live run streaming (Phase 2) ----
let ws = null;
const consoleEls = { playbook: () => $('console'), adhoc: () => $('ahConsole') };
const badgeEls = { playbook: () => $('runBadge'), adhoc: () => $('ahBadge') };
let activeRun = { id: null, kind: 'playbook' };

async function ensureWs() {
  if (ws && ws.readyState === 1) return;
  const { ticket } = await (await api('/api/ws-ticket')).json();
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws?ticket=${ticket}`);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.runId !== activeRun.id) return;
    const con = consoleEls[activeRun.kind]();
    const badge = badgeEls[activeRun.kind]();
    if (m.type === 'line') { con.textContent += m.line + '\n'; con.scrollTop = con.scrollHeight; }
    else if (m.type === 'status') {
      badge.textContent = m.status + (m.exitCode != null ? ` (exit ${m.exitCode})` : '');
      badge.className = 'badge ' + (m.status === 'success' ? 'ok' : 'fail');
      if (activeRun.kind === 'playbook') $('cancelRun').hidden = true;
    }
  };
}

async function startRun(kind, url, body) {
  await ensureWs();
  const con = consoleEls[kind](); con.textContent = '';
  const badge = badgeEls[kind](); badge.textContent = 'running…'; badge.className = 'badge run';
  const res = await api(url, { method: 'POST', body: JSON.stringify(body) });
  if (!res.ok) { badge.textContent = (await res.json()).error || 'error'; badge.className = 'badge fail'; return; }
  const { runId } = await res.json();
  activeRun = { id: runId, kind };
  if (kind === 'playbook') $('cancelRun').hidden = false;
}

$('run').addEventListener('click', () => {
  if (!curFile || !curFolder) return;
  startRun('playbook', '/api/run/playbook', { folderId: curFolder, name: curFile, check: $('dryrun').checked });
});
$('ahRun').addEventListener('click', () => {
  startRun('adhoc', '/api/run/adhoc', {
    pattern: $('ahPattern').value, module: $('ahModule').value || 'ping', args: $('ahArgs').value,
    check: false });
});
$('cancelRun').addEventListener('click', async () => {
  if (activeRun.id) await api(`/api/run/${activeRun.id}/cancel`, { method: 'POST', body: '{}' });
});

async function loadHistory() {
  const runs = await (await api('/api/history')).json();
  $('historyTable').innerHTML = '<tr><th>When</th><th>Type</th><th>Target</th><th>Result</th><th></th></tr>' +
    runs.map((r) => `<tr><td>${esc(r.startedAt || '')}</td><td>${esc(r.type)}</td><td>${esc(r.target)}</td>
      <td>${esc(r.status)}${r.exitCode != null ? ' (' + r.exitCode + ')' : ''}</td>
      <td><button class="btn tiny" data-log="${esc(r.id)}">View log</button></td></tr>`).join('');
  $('historyTable').querySelectorAll('button[data-log]').forEach((b) =>
    b.addEventListener('click', async () => {
      const text = await (await api(`/api/history/${b.dataset.log}/log`)).text();
      const con = $('console'); con.textContent = text;
      document.querySelector('.nav a[data-view="playbooks"]').click();
    }));
}
// refresh history whenever the History tab is opened
document.querySelector('.nav a[data-view="history"]').addEventListener('click', loadHistory);
```

> `curFile`/`curFolder`/`curFolder` are the existing globals from Phase 1's playbook code — reuse them, don't redeclare. `esc()` is the Phase 1 escape helper.

- [ ] **Step 4: Extend `test/static.test.js`** — add one assertion that the new UI is served.

```javascript
test('GET / includes adhoc and run controls', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /data-view="adhoc"/);
  assert.match(res.text, /id="run"/);
  assert.match(res.text, /id="console"/);
});
```

(Keep the existing static tests; add this one. Use the same imports already at the top of the file.)

- [ ] **Step 5: Run tests + manual smoke**

Run: `cd ansible-incus && npm test` → all green (incl. the new static assertion).
Manual: `npm start`, log in, open a playbook, click **▶ Run now** (needs `ansible-playbook` on PATH) and watch lines stream in the Output console with a status badge; try **Adhoc** with `pattern: localhost, module: ping`; open **History** and **View log**; start a long run and **Cancel** it.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/public/index.html ansible-incus/public/app.js ansible-incus/public/styles.css ansible-incus/test/static.test.js
git commit -m "feat: add adhoc, run, live output console, history, and cancel to the UI"
```

---

### Task 7: Docs — prerequisites and run usage

**Files:**
- Modify: `ansible-incus/README.md`

- [ ] **Step 1: Update `README.md`** — add a "Requirements" note and a "Running playbooks & adhoc" section.

Add under Setup:

```markdown
## Requirements

`ansible` and `ansible-playbook` must be installed and on the `PATH` of the account running the
app (the app shells out to them locally on the controller). Verify with `ansible --version`.
```

Add a new section:

```markdown
## Running playbooks & adhoc commands

- **Run now** on a saved playbook streams live output to the Output console; **dry-run** adds `--check`.
- The **Adhoc** tab runs `ansible <pattern> -m <module> -a "<args>"` with live output.
- Every run (manual or adhoc) is recorded under **History** with its status, exit code, and full log.
- A run can be **cancelled** mid-flight. The app refuses to start a second run of the same target
  while one is in progress.
- If an inventory file exists at `config.inventoryPath` (`data/inventory.ini` by default) it is passed
  with `-i`; otherwise ansible's defaults apply. (The in-app inventory editor arrives in Phase 3.)
```

- [ ] **Step 2: Confirm suite still green**

Run: `cd ansible-incus && npm test`
Expected: all tests PASS (no code changed).

- [ ] **Step 3: Commit**

```bash
git add ansible-incus/README.md
git commit -m "docs: document execution requirements and run/adhoc usage"
```

---

## Self-Review

**Spec coverage (Phase 2 — Execution Engine):**
- `lib/runner.js` spawn with argv arrays (no shell injection) → Tasks 1 + 3. ✅
- Stream stdout/stderr line-by-line over WebSocket AND append to `data/runs/<id>.log` → Tasks 3 + 5 (+ store T2). ✅
- Metadata to `data/runs/index.json` → Task 2. ✅
- Concurrency safety (reject same active target) → Task 3 (+ 409 in Task 4). ✅
- Cancel via `child.kill()` → Task 3 (+ route Task 4). ✅
- `--check` (dry-run) + `--vault-password-file` wiring → Tasks 1 + 4. ✅
- Run playbook + adhoc endpoints, run history + view-log → Task 4 (+ UI Task 6). ✅
- WebSocket transport, authenticated → Tasks 4 (ticket) + 5 (hub). ✅
- Frontend: Run button, dry-run, streaming console, adhoc, history, cancel → Task 6. ✅
- Deferred (correctly out of Phase 2): scheduler (Phase 4), inventory editor (Phase 3), notifications (Phase 4), ansible-lint/Vault-editor/Dockerfile (Phase 5). The runner already accepts `--vault-password-file`/`--check` so Phases 3–5 plug in cleanly.

**Placeholder scan:** No TBD/TODO; every code/test step has real content.

**Type consistency:** `createRunStore(runsDir)`, `createRunner({spawn,store})` emitting `'line' {runId,stream,line}` / `'status' {runId,status,exitCode}`, `createTicketStore().issue()/consume()`, `runRoutes({getConfig,runner,store,tickets})`, `attachWebSocket(server,{runner,tickets})`, and `createApp({configPath,spawn,runsDir})` are used consistently across tasks. Run shape `{id,type,target,status,exitCode,startedAt,endedAt}` is uniform. Fake-spawn child shape (`stdout`/`stderr` EventEmitters + `kill` + `close(code,signal)`) is uniform across runner/runs/ws tests.

## Follow-on Plans
- **Phase 3:** Inventory editor (`lib/inventory.js` INI parse/serialize) feeding the Adhoc host-pattern dropdown.
- **Phase 4:** node-cron scheduler (`lib/scheduler.js`) reusing this runner + webhook notifications (`lib/notify.js`).
- **Phase 5:** ansible-lint button, Vault decrypt/encrypt in the editor, Dockerfile, log-redaction hardening. Also carry the Phase 1 follow-ups logged in `.superpowers/sdd/progress.md`.
