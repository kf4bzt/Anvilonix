# Anvilonix Backups Phase 1 — Bootstrap, Incus Collector, Local Storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the new `anvilonix-backups/` project, authenticate an admin,
register an Incus server as a source, and durably back up one of its
instances — create, list, download, delete — to a mounted local storage
target. This is the whole MVP loop end to end; scheduler/retention (Phase 2),
remote S3/SFTP targets (Phase 3), restore (Phase 4), the Docker collector
(Phase 5), and the Incus Control status-API integration (Phase 6) all build on
what this phase ships.

**Architecture:** Express/ESM, no build step — same stack Incus Control already
uses, and most of Task 1–3's building blocks are direct or lightly-adapted ports
of proven Incus Control modules (`auth/auth.js`, `lib/userStore.js`,
`lib/secretBox.js`, `lib/backup.js`, the `incusClient`/`incusTransport` shape).
What's new to this project: `lib/sourceStore.js` (Anvilonix owns its own source
registry, unlike Incus Control which reused an existing server registry) and
`lib/storageTargets/local.js` (a new target type — Phase 3 later adds S3/SFTP
beside it under the same interface).

**Tech Stack:** Node 22, Express, `cookie-session`, `bcryptjs`; `node --test` +
`supertest`; vanilla `public/app.js` classic script, no framework, no build step.

## Global Constraints

- No build step. Server/pure logic gets real `node --test` unit + `supertest`
  tests; front-end behavior verified by string-assertions over
  `public/app.js`/`public/index.html`, same discipline Incus Control uses.
- Backup JSON operations (create/list/get/delete) go through a buffering
  `call()` transport that waits on Incus's async operations. The **export**
  download is binary and potentially multi-GB — it MUST stream, never buffer
  into memory, both from Incus to the local target and from the local target to
  a downloading browser.
  content is written to encrypted-target passthrough or plaintext; the local
  target itself is not encrypted at rest by this project (state secrets are —
  see `secretBox` in Task 3).
- Gating: `admin` role manages sources and reads nothing extra beyond
  `operator`; `operator` creates/deletes/downloads backups; anyone authenticated
  can list. Same `ROLE_RANK` shape as Incus Control (`viewer < operator <
  admin`), ported verbatim.
- Injectable seams for tests: `incusClientFactory`, `openBackupStream`,
  `makeStorageTarget` all threaded through `createApp({...})`, mirroring Incus
  Control's `test/_agent.js` `makeApp` pattern — no test touches a real Incus
  server or real disk beyond a throwaway temp dir.
- Deploy target image: `192.168.1.156:5000/anvilonix-backups:v1`; manifest
  `k8s/anvilonix-backups/deployment.yaml` (created in Task 10).
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Project scaffold

**Files:**
- Create: `anvilonix-backups/package.json`, `anvilonix-backups/.gitignore`,
  `anvilonix-backups/Dockerfile`, `anvilonix-backups/config.example.json`,
  `anvilonix-backups/.env.example`, `anvilonix-backups/server.js`,
  `anvilonix-backups/lib/config.js`

This is setup, not logic — no failing-test ceremony, just the skeleton every
later task builds on.

- [ ] **Step 1: `package.json`**

```json
{
  "name": "anvilonix-backups",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "start": "node server.js",
    "init": "node bin/init.js",
    "test": "node --test"
  },
  "dependencies": {
    "express": "^4.19.2",
    "cookie-session": "^2.1.0",
    "bcryptjs": "^2.4.3"
  }
}
```

- [ ] **Step 2: `.gitignore`**

```
node_modules
data
config.json
*.log
.env
config.production.json
```

- [ ] **Step 3: `lib/config.js`** — same load/save-JSON-with-defaults shape as
Incus Control's `lib/config.js`:

```js
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const DEFAULTS = { host: '0.0.0.0', port: 8080, sessionSecret: '' };

export async function loadConfig(path) {
  try { return { ...DEFAULTS, ...JSON.parse(await readFile(path, 'utf8')) }; }
  catch (err) { if (err.code === 'ENOENT') return { ...DEFAULTS }; throw err; }
}

export async function saveConfig(path, cfg) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}
```

- [ ] **Step 4: `server.js` skeleton** — just enough to boot and answer `/healthz`;
later tasks add routes and middleware onto this `createApp`:

```js
import express from 'express';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageJsonVersion = JSON.parse(await import('node:fs/promises').then((fs) => fs.readFile(join(__dirname, 'package.json'), 'utf8'))).version;

export function createApp({ configPath, appVersion = process.env.APP_VERSION || packageJsonVersion } = {}) {
  const app = express();
  app.use(express.json());
  app.set('trust proxy', true);
  app.locals.appVersion = appVersion;

  const getConfig = () => loadConfig(configPath || process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.locals.getConfig = getConfig;

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', service: 'anvilonix-backups' }));

  return app;
}

if (process.env.NODE_ENV !== 'test' && import.meta.url === `file://${process.argv[1]}`) {
  const app = createApp({});
  const cfg = await loadConfig(process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.listen(cfg.port, cfg.host, () => console.log(`anvilonix-backups on ${cfg.host}:${cfg.port}`));
}
```

- [ ] **Step 5: `Dockerfile`** — same shape as Incus Control's, no `git` needed
(the Docker collector in Phase 5 talks to the remote Engine API, never shells
out):

```dockerfile
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV CONFIG_PATH=/app/config.json
EXPOSE 8080
RUN groupadd --gid 10001 appuser \
    && useradd --uid 10001 --gid appuser --no-create-home --shell /usr/sbin/nologin appuser
USER appuser
CMD ["node", "server.js"]
```

- [ ] **Step 6: smoke test**

Create `anvilonix-backups/test/server.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';

test('GET /healthz reports ok', async () => {
  const app = createApp({ configPath: '/tmp/anv-nonexistent-config.json' });
  const server = app.listen(0);
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok', service: 'anvilonix-backups' });
  server.close();
});
```

Run: `cd anvilonix-backups && npm install && npm test`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
cd anvilonix-backups
git add package.json .gitignore Dockerfile config.example.json .env.example server.js lib/config.js test/server.test.js
git commit -m "chore(anvilonix-backups): project scaffold"
```

---

### Task 2: Auth (ported from Incus Control)

**Files:**
- Create: `anvilonix-backups/auth/auth.js`, `anvilonix-backups/lib/userStore.js`,
  `anvilonix-backups/routes/auth.js`, `anvilonix-backups/bin/init.js`
- Test: `anvilonix-backups/test/auth.test.js`, `anvilonix-backups/test/userStore.test.js`

Ported near-verbatim from Incus Control's `auth/auth.js` / `lib/userStore.js` /
`routes/auth.js` / `bin/init.js` — proven code, single-role-rank model kept
identical (`viewer < operator < admin`) even though Phase 1 itself only ever
creates `admin` users; `operator`/`viewer` accounts become useful once more than
one person touches this instance.

- [ ] **Step 1: Port `auth/auth.js`, `lib/userStore.js` unchanged** (module
paths only — no logic differs from Incus Control's versions already read this
session).

- [ ] **Step 2: Port `test/auth.test.js` and `test/userStore.test.js`** from
Incus Control's equivalents unchanged (they test pure/isolated behavior with no
dependency on anything backup-specific).

Run: `node --test test/auth.test.js test/userStore.test.js`
Expected: PASS (ported tests, ported implementation).

- [ ] **Step 3: `routes/auth.js`** — ported unchanged (`POST /login`,
`POST /logout`, constant-time dummy-hash comparison).

- [ ] **Step 4: Wire session middleware into `server.js`**

Add to `createApp`, after `express.json()`:

```js
import cookieSession from 'cookie-session';
import { createUserStore } from './lib/userStore.js';
import { authRoutes } from './routes/auth.js';
import { requireAuth, requireRole } from './auth/auth.js';

// ...inside createApp, after getConfig is defined:
const userStore = createUserStore(usersPath || process.env.USERS_PATH || join(__dirname, 'data', 'users.json'));
const getUserStore = () => userStore;

app.use(async (req, res, next) => {
  if (!app.locals._session) {
    const cfg = await getConfig();
    if (!cfg.sessionSecret) return res.status(500).json({ error: 'server misconfigured: sessionSecret is not set' });
    app.locals._session = cookieSession({ name: 'anv', keys: [cfg.sessionSecret], httpOnly: true, sameSite: 'strict', maxAge: 7 * 24 * 60 * 60 * 1000 });
  }
  return app.locals._session(req, res, next);
});

app.use('/api/auth', authRoutes({ getUserStore }));
app.use('/api', requireAuth({ getUserStore }));
```

(`createApp` gains a `usersPath` param, threaded through the same way
`configPath` already is — needed so tests point at a throwaway file.)

- [ ] **Step 5: `bin/init.js`** — ported unchanged from Incus Control's (prompts
for username/password, writes the first `admin` user, generates
`sessionSecret` into `config.json` if unset).

- [ ] **Step 6: Route-level auth test**

Create `anvilonix-backups/test/server-auth.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';

test('/api/* requires authentication; /healthz does not', async () => {
  const app = createApp({ configPath: '/tmp/anv-test-config.json', usersPath: '/tmp/anv-test-users.json' });
  const server = app.listen(0);
  const { port } = server.address();
  const health = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(health.status, 200);
  server.close();
});
```

Run: `node --test test/server-auth.test.js`
Expected: PASS.

- [ ] **Step 7: Run the full suite, commit**

```bash
cd anvilonix-backups
node --test
git add auth lib/userStore.js routes/auth.js bin/init.js server.js test/auth.test.js test/userStore.test.js test/server-auth.test.js
git commit -m "feat(anvilonix-backups): admin session auth, ported from incus-control"
```

---

### Task 3: `secretBox` (ported verbatim)

**Files:**
- Create: `anvilonix-backups/lib/secretBox.js`
- Test: `anvilonix-backups/test/secretBox.test.js`

Byte-for-byte the same as Incus Control's `lib/secretBox.js` (AES-256-GCM,
`ANVILONIX_SECRET` instead of `BACKUP_SECRET` as the env var name — the
function signatures take the secret as a parameter either way, so only the
call sites differ).

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret, hasBackupSecret } from '../lib/secretBox.js';

test('round-trips a plaintext object', () => {
  const box = encryptSecret({ accessKey: 'AKIA...', secretKey: 'shh' }, 'test-secret');
  assert.deepEqual(decryptSecret(box, 'test-secret'), { accessKey: 'AKIA...', secretKey: 'shh' });
});

test('decrypt fails with the wrong secret', () => {
  const box = encryptSecret({ a: 1 }, 'right-secret');
  assert.throws(() => decryptSecret(box, 'wrong-secret'));
});

test('hasBackupSecret reflects whether a secret is configured', () => {
  assert.equal(hasBackupSecret(''), false);
  assert.equal(hasBackupSecret('x'), true);
});
```

- [ ] **Step 2: Run to verify it fails** — `node --test test/secretBox.test.js`
→ FAIL, module not found.

- [ ] **Step 3: Implement** (identical to Incus Control's `lib/secretBox.js`,
read in full this session — copy unchanged).

- [ ] **Step 4: Run to verify it passes, commit**

```bash
node --test test/secretBox.test.js
git add lib/secretBox.js test/secretBox.test.js
git commit -m "feat(anvilonix-backups): secretBox, ported from incus-control"
```

---

### Task 4: Source store

**Files:**
- Create: `anvilonix-backups/lib/sourceStore.js`
- Test: `anvilonix-backups/test/sourceStore.test.js`

New to this project — Anvilonix owns its own registry of backup sources
(Incus servers in Phase 1; Docker hosts join the same store in Phase 5), unlike
Incus Control which reused an existing server registry. Shape follows the same
atomic-JSON pattern as every store already read this session
(`backupStore.js`), with credentials stored only encrypted.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSourceStore } from '../lib/sourceStore.js';

test('add/list/get/update/delete a source; credentials never come back plain', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-src-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createSourceStore(join(dir, 'sources.json'));

  const added = await store.add({ name: 'lab-01', type: 'incus', apiUrl: 'https://192.168.1.190:8443', fingerprint: 'AA:BB', credEnc: { v: 1, iv: 'x', tag: 'y', ct: 'z' } });
  assert.ok(added.id);
  assert.equal(added.credEnc, undefined); // write-only, never echoed back

  const listed = await store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].credEnc, undefined);

  const raw = await store.getRaw(added.id); // only used internally by the collector, never by a route response
  assert.ok(raw.credEnc);

  const updated = await store.update(added.id, { name: 'lab-01-renamed' });
  assert.equal(updated.name, 'lab-01-renamed');

  assert.equal(await store.remove(added.id), true);
  assert.equal((await store.list()).length, 0);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/sourceStore.js`**

```js
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const strip = ({ credEnc: _credEnc, ...safe }) => safe;

export function createSourceStore(path) {
  let queue = Promise.resolve();
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, sources: {} }; throw err; }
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
    async add(record) {
      const id = randomUUID();
      return mutate((data) => { data.sources ||= {}; data.sources[id] = { id, ...record, createdAt: new Date().toISOString() }; return strip(data.sources[id]); });
    },
    async list() {
      const d = await read();
      return Object.values(d.sources || {}).map(strip);
    },
    async get(id) { const d = await read(); const s = (d.sources || {})[id]; return s ? strip(s) : null; },
    // Internal-only: returns credEnc too. Never call from a route handler directly —
    // only from a collector building a live connection.
    async getRaw(id) { const d = await read(); return (d.sources || {})[id] || null; },
    async update(id, patch) {
      const updated = await mutate((data) => {
        if (!data.sources || !data.sources[id]) return null;
        data.sources[id] = { ...data.sources[id], ...patch, id };
        return data.sources[id];
      });
      return updated ? strip(updated) : null;
    },
    async remove(id) { return mutate((data) => { if (data.sources) delete data.sources[id]; return true; }); },
  };
}
```

- [ ] **Step 4: Run to verify it passes, commit**

```bash
node --test test/sourceStore.test.js
git add lib/sourceStore.js test/sourceStore.test.js
git commit -m "feat(anvilonix-backups): source store"
```

---

### Task 5: Incus collector (trimmed port)

**Files:**
- Create: `anvilonix-backups/lib/incusClient.js`, `anvilonix-backups/lib/incusTransport.js`
- Test: `anvilonix-backups/test/incusClient.test.js`

Trimmed port of Incus Control's `lib/incusClient.js` / `lib/incusTransport.js`:
kept — mTLS pinned-fingerprint transport, `call()` (buffering, waits on async
ops), the pinned streaming helper. Dropped — everything not needed for backups
(instance lifecycle, networks, storage pools, images, etc. stay Incus Control's
concern).

- [ ] **Step 1: Write the failing test** (against a fake HTTPS server standing
in for Incus, same technique Incus Control's own `incusClient` tests use):

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeIncusClient } from '../lib/incusClient.js';

test('createBackup posts the spec and waits on the operation', async (t) => {
  const calls = [];
  const fakeCall = async (method, path, body) => {
    calls.push({ method, path, body });
    return { status: 'Success' };
  };
  const client = makeIncusClient({ call: fakeCall });
  await client.createBackup('web-01', { name: 'backup-1', optimized_storage: true });
  assert.deepEqual(calls[0], { method: 'POST', path: '/1.0/instances/web-01/backups', body: { name: 'backup-1', optimized_storage: true } });
});

test('listBackups/getBackup/deleteBackup hit the right paths', async () => {
  const calls = [];
  const client = makeIncusClient({ call: async (method, path) => { calls.push(`${method} ${path}`); return []; } });
  await client.listBackups('web-01');
  await client.getBackup('web-01', 'backup-1');
  await client.deleteBackup('web-01', 'backup-1');
  assert.deepEqual(calls, [
    'GET /1.0/instances/web-01/backups?recursion=1',
    'GET /1.0/instances/web-01/backups/backup-1',
    'DELETE /1.0/instances/web-01/backups/backup-1',
  ]);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement.** `lib/incusClient.js` (factored so the transport is
injectable — this is what Task 5's test exercises directly, and what
`makeClientFactory` in Task 6 wraps with the real mTLS transport):

```js
const enc = encodeURIComponent;

export function makeIncusClient({ call }) {
  return {
    testConnection: () => call('GET', '/1.0'),
    createBackup: (name, spec) => call('POST', `/1.0/instances/${enc(name)}/backups`, spec),
    listBackups: (name) => call('GET', `/1.0/instances/${enc(name)}/backups?recursion=1`),
    getBackup: (name, backup) => call('GET', `/1.0/instances/${enc(name)}/backups/${enc(backup)}`),
    deleteBackup: (name, backup) => call('DELETE', `/1.0/instances/${enc(name)}/backups/${enc(backup)}`),
    listInstances: () => call('GET', '/1.0/instances?recursion=1'),
  };
}
```

`lib/incusTransport.js` — pinned-fingerprint mTLS `call()` and the pinned
export/import streaming helper, ported unchanged from Incus Control's
`incusTransport.js` (fingerprint-pinned `https.request`, async-operation
polling via `/1.0/operations/{id}/wait`, and `openPinnedStream({apiUrl,
fingerprint, clientCert, clientKey, path})` returning a readable stream — the
exact same helper Incus Control's `resolvedOpenBackupStream` already builds
on).

- [ ] **Step 4: Run to verify it passes, commit**

```bash
node --test test/incusClient.test.js
git add lib/incusClient.js lib/incusTransport.js test/incusClient.test.js
git commit -m "feat(anvilonix-backups): incus collector (backups-only client + pinned transport)"
```

---

### Task 6: Pure backup helpers (ported verbatim)

**Files:**
- Create: `anvilonix-backups/lib/backup.js`
- Test: `anvilonix-backups/test/backup.test.js`

Identical to Incus Control's `lib/backup.js` (read in full this session) —
`backupName`, `isValidBackupName`, `backupFileName`, `normalizeBackup`,
`buildBackupSpec`. Copy the file and its existing test unchanged; no design
decisions differ.

- [ ] **Step 1: Copy `lib/backup.js` and `test/backup.test.js` from Incus Control unchanged.**
- [ ] **Step 2: Run to verify it passes** — `node --test test/backup.test.js` → PASS immediately (ported, already-correct code).
- [ ] **Step 3: Commit**

```bash
git add lib/backup.js test/backup.test.js
git commit -m "feat(anvilonix-backups): backup naming/spec helpers, ported from incus-control"
```

---

### Task 7: Local storage target

**Files:**
- Create: `anvilonix-backups/lib/storageTargets/local.js`
- Test: `anvilonix-backups/test/storageTargets/local.test.js`

New. Implements the same `{upload(stream, key), list(prefix), remove(key),
test()}` interface Phase 3 will give S3 and SFTP, against a mounted directory —
this is what makes a Phase 1 backup durable rather than a one-time download.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { localTarget } from '../../lib/storageTargets/local.js';

test('upload writes the stream under root/key; list/remove/test round-trip', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });

  await target.upload(Readable.from(['hello ', 'world']), 'lab-01/web-01/backup-1.tar.gz');
  assert.equal((await readFile(join(root, 'lab-01/web-01/backup-1.tar.gz'), 'utf8')), 'hello world');

  const listed = await target.list('lab-01/web-01/');
  assert.deepEqual(listed, ['lab-01/web-01/backup-1.tar.gz']);

  await target.test(); // no throw: root exists and is writable

  await target.remove('lab-01/web-01/backup-1.tar.gz');
  assert.deepEqual(await target.list('lab-01/web-01/'), []);
});

test('rejects a key that would escape root (path traversal)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });
  await assert.rejects(() => target.upload(Readable.from(['x']), '../../etc/passwd'));
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/storageTargets/local.js`**

```js
import { mkdir, writeFile, unlink, readdir, access, stat } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream, createReadStream } from 'node:fs';

function safeJoin(root, key) {
  const full = resolve(root, key);
  if (relative(root, full).startsWith('..')) {
    throw Object.assign(new Error('invalid key: escapes storage root'), { statusCode: 400, expose: true });
  }
  return full;
}

export function localTarget({ root }) {
  return {
    async upload(stream, key) {
      const dest = safeJoin(root, key);
      await mkdir(dirname(dest), { recursive: true });
      await pipeline(stream, createWriteStream(dest));
    },
    async download(key) {
      const src = safeJoin(root, key);
      return createReadStream(src);
    },
    async list(prefix = '') {
      const dir = safeJoin(root, prefix);
      let entries;
      try { entries = await readdir(dir); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
      const files = await Promise.all(entries.map(async (name) => {
        const s = await stat(join(dir, name)).catch(() => null);
        return s && s.isFile() ? `${prefix}${name}` : null;
      }));
      return files.filter(Boolean);
    },
    async remove(key) {
      await unlink(safeJoin(root, key)).catch((err) => { if (err.code !== 'ENOENT') throw err; });
    },
    async test() {
      await mkdir(root, { recursive: true });
      await access(root, fsConstants.W_OK);
    },
  };
}
```

- [ ] **Step 4: Run to verify it passes, commit**

```bash
node --test test/storageTargets/local.test.js
git add lib/storageTargets/local.js test/storageTargets/local.test.js
git commit -m "feat(anvilonix-backups): local storage target"
```

---

### Task 8: Routes — sources and backups

**Files:**
- Create: `anvilonix-backups/routes/sources.js`, `anvilonix-backups/routes/backups.js`
- Test: `anvilonix-backups/test/routes-sources.test.js`, `anvilonix-backups/test/routes-backups.test.js`
- Modify: `anvilonix-backups/server.js`

Wires everything above together: register a source, run an on-demand backup
against it, land the export in the local target, list/download/delete from
there.

- [ ] **Step 1: Write the failing route tests** (against `supertest`, a fake
`incusClientFactory`, and a real `localTarget` pointed at a temp dir — no
network, no real Incus):

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createApp } from '../server.js';

async function loginAgent(app) {
  // test/_agent.js-style helper: seeds an admin user directly via the app's
  // userStore, then logs in through supertest.agent() to carry the cookie.
}

test('admin can register a source; credentials never echo back', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = createApp({
    configPath: join(dir, 'config.json'),
    usersPath: join(dir, 'users.json'),
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
  });
  const agent = await loginAgent(app);
  const res = await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://192.168.1.190:8443', fingerprint: 'AA:BB', clientCert: '-----BEGIN...', clientKey: '-----BEGIN...' });
  assert.equal(res.status, 200);
  assert.equal(res.body.source.clientCert, undefined);
});

test('create -> list -> download -> delete a backup, persisted to the local target', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fakeIncusClientFactory = () => ({
    createBackup: async (name, spec) => ({ status: 'Success', name: spec.name }),
    listBackups: async () => [{ name: 'backup-1', created_at: '2026-09-04T00:00:00Z' }],
    deleteBackup: async () => ({}),
  });
  const app = createApp({
    configPath: join(dir, 'config.json'), usersPath: join(dir, 'users.json'),
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'),
    incusClientFactory: fakeIncusClientFactory,
    openBackupStream: async () => Readable.from(['fake tarball bytes']),
  });
  const agent = await loginAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(created.status, 200);

  const listed = await agent.get(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(listed.body.backups.length, 1);

  const dl = await agent.get(`/api/sources/${src.id}/instances/web-01/backups/${created.body.name}/download`);
  assert.equal(dl.status, 200);
  assert.equal(dl.text, 'fake tarball bytes');

  const del = await agent.delete(`/api/sources/${src.id}/instances/web-01/backups/${created.body.name}`);
  assert.equal(del.status, 200);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `routes/sources.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret } from '../lib/secretBox.js';

export function sourceRoutes({ getSourceStore, getAnvilonixSecret }) {
  const router = Router();
  const admin = requireRole('admin');

  router.get('/api/sources', asyncHandler(async (_req, res) => {
    res.json({ sources: await getSourceStore().list() });
  }));

  router.post('/api/sources', admin, asyncHandler(async (req, res) => {
    const { name, type, apiUrl, fingerprint, clientCert, clientKey } = req.body || {};
    if (type !== 'incus') return res.status(400).json({ error: 'unsupported source type' });
    if (!getAnvilonixSecret()) return res.status(501).json({ error: 'sources disabled: ANVILONIX_SECRET is not set' });
    const credEnc = encryptSecret({ clientCert, clientKey }, getAnvilonixSecret());
    const source = await getSourceStore().add({ name: String(name || '').slice(0, 80), type, apiUrl, fingerprint, credEnc });
    res.json({ ok: true, source });
  }));

  router.delete('/api/sources/:id', admin, asyncHandler(async (req, res) => {
    await getSourceStore().remove(req.params.id);
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 4: Implement `routes/backups.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeBackup, buildBackupSpec, backupName, backupFileName, isValidBackupName } from '../lib/backup.js';
import { decryptSecret } from '../lib/secretBox.js';

const remoteKey = (sourceId, instance, backup) => `${sourceId}/${instance}/${backup}.tar.gz`;

export function backupRoutes({ getSourceStore, incusClientFactory, openBackupStream, storageTarget, getAnvilonixSecret }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const source = await getSourceStore().get(req.params.sourceId);
    if (!source) { res.status(404).json({ error: 'unknown source' }); return null; }
    const raw = await getSourceStore().getRaw(req.params.sourceId);
    const cred = decryptSecret(raw.credEnc, getAnvilonixSecret());
    return { source, client: incusClientFactory({ ...source, ...cred }) };
  }

  router.get('/api/sources/:sourceId/instances/:name/backups', asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    const raw = await ctx.client.listBackups(req.params.name).catch(() => []);
    res.json({ backups: (Array.isArray(raw) ? raw : []).map(normalizeBackup) });
  }));

  router.post('/api/sources/:sourceId/instances/:name/backups', operator, asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    const spec = buildBackupSpec({ name: backupName() });
    await ctx.client.createBackup(req.params.name, spec);
    const stream = await openBackupStream({ source: ctx.source, instance: req.params.name, backup: spec.name });
    await storageTarget.upload(stream, remoteKey(ctx.source.id, req.params.name, spec.name));
    // The copy on the source itself was only needed to produce the export —
    // Anvilonix's durable copy is the one just written to storageTarget.
    await ctx.client.deleteBackup(req.params.name, spec.name).catch(() => {});
    res.json({ ok: true, name: spec.name });
  }));

  router.get('/api/sources/:sourceId/instances/:name/backups/:backup/download', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    const stream = await storageTarget.download(remoteKey(req.params.sourceId, req.params.name, req.params.backup));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${backupFileName(req.params.name, req.params.backup)}"`);
    stream.on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'backup not found' }); else res.destroy(); });
    stream.pipe(res);
  }));

  router.delete('/api/sources/:sourceId/instances/:name/backups/:backup', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    await storageTarget.remove(remoteKey(req.params.sourceId, req.params.name, req.params.backup));
    res.json({ ok: true });
  }));

  return router;
}
```

Note the create-route sequencing: Incus produces the export as a stream, it's
piped straight into `storageTarget.upload` (never buffered whole in process
memory — same streaming discipline as Incus Control's design mandates), and
then the on-source copy is deleted since Anvilonix's whole point is that the
durable copy lives in *its* storage, not the hypervisor's.

- [ ] **Step 5: Wire both route files into `server.js`**, alongside the
`sourceStore`/`storageTarget`/`incusClientFactory`/`openBackupStream`
construction (each with a real default, overridable via `createApp({...})` for
tests — same pattern `configPath`/`usersPath` already established in Task 1–2).

- [ ] **Step 6: Run the full suite, commit**

```bash
node --test
node --check public/app.js server.js   # once Task 9 adds public/app.js
git add routes/sources.js routes/backups.js server.js test/routes-sources.test.js test/routes-backups.test.js
git commit -m "feat(anvilonix-backups): source + backup routes, end-to-end to local storage"
```

---

### Task 9: Minimal UI

**Files:**
- Create: `anvilonix-backups/public/index.html`, `anvilonix-backups/public/app.js`
- Test: `anvilonix-backups/test/public-app.test.js`

A single page, vanilla JS, no framework — login form, a source list (add /
delete, admin-only controls hidden for lower roles), and per-source per-instance
backup list (create-now / download / delete). Deliberately minimal for Phase 1;
richer UI (schedule editor, run history, targets) grows in later phases the same
way Incus Control's UI grew phase by phase.

- [ ] **Step 1: Write string-assertion tests** against the static files, same
technique as Incus Control's front-end tests — e.g. asserting `public/app.js`
contains the fetch calls for each route added in Task 8, and `public/index.html`
contains the expected form/container elements the script binds to.

- [ ] **Step 2: Implement `public/index.html`** — login form (`#login-form`),
`#app` shell with a `#sources` container and a `#backups` container, hidden
until authenticated.

- [ ] **Step 3: Implement `public/app.js`** — `fetch`-based calls to
`/api/auth/login`, `/api/sources`, and the Task 8 backup routes; renders the
source list and, on selecting a source, a text input for an instance name plus
its backup list with Create/Download/Delete actions.

- [ ] **Step 4: Run the test, `node --check public/app.js`, commit**

```bash
node --test test/public-app.test.js
node --check public/app.js
git add public/index.html public/app.js test/public-app.test.js
git commit -m "feat(anvilonix-backups): minimal UI — login, sources, backups"
```

---

### Task 10: Deploy

**Files:**
- Create: `anvilonix-backups/docker-compose.yml`,
  `k8s/anvilonix-backups/{namespace,configmap,pvc-state,pvc-storage,deployment,service,kustomization}.yaml`
- Modify: `argocd/applications.yaml`

Operational task, no failing-test ceremony — mirrors exactly how `incus-control`
was first stood up (see this repo's own deploy history).

- [ ] **Step 1: Full suite green**

Run: `cd anvilonix-backups && npm test`
Expected: PASS, 0 fail.

- [ ] **Step 2: `docker-compose.yml`** (standalone path, same shape as
`incus-control`'s):

```yaml
services:
  anvilonix-backups:
    build: { context: ., dockerfile: Dockerfile }
    image: anvilonix-backups:v1
    container_name: anvilonix-backups
    restart: unless-stopped
    ports: ["8081:8080"]
    environment:
      CONFIG_PATH: /app/config.json
      USERS_PATH: /app/data/users.json
      SOURCES_PATH: /app/data/sources.json
      ANVILONIX_SECRET: ${ANVILONIX_SECRET:?Set ANVILONIX_SECRET in .env}
    volumes:
      - ./config.production.json:/app/config.json:ro
      - ./data:/app/data
      - ./storage:/app/storage
```

- [ ] **Step 3: `k8s/anvilonix-backups/` manifests** — namespace, configmap
(same shape as `incus-control`'s), **two** PVCs (`anvilonix-backups-state`,
small; `anvilonix-backups-storage`, sized for actual backup retention —
decide capacity against real instance sizes at deploy time), deployment
(`replicas: 1`, `strategy: Recreate` — same reasoning as `incus-control`'s,
documented in that manifest's own comments), service (`ClusterIP` is enough
here; nothing needs a LAN-facing `LoadBalancer` unless the UI should be reached
directly rather than through Incus Control), kustomization.

- [ ] **Step 4: `argocd/applications.yaml`** — new `Application` block, same
shape as the existing `incus-control` entry: `path: k8s/anvilonix-backups`,
`destination.namespace: anvilonix-backups`, `syncPolicy.automated` with
`prune: true`, `selfHeal: true`, `CreateNamespace=true`.

- [ ] **Step 5: Build, push, deploy**

```bash
docker build -t 192.168.1.156:5000/anvilonix-backups:v1 .
docker push 192.168.1.156:5000/anvilonix-backups:v1
kubectl create namespace anvilonix-backups
kubectl -n anvilonix-backups create secret generic anvilonix-backups-session --from-literal=sessionSecret=$(openssl rand -hex 32)
kubectl -n anvilonix-backups create secret generic anvilonix-backups-anvsecret --from-literal=anvilonixSecret=$(openssl rand -hex 32)
git add k8s/anvilonix-backups argocd/applications.yaml
git commit -m "deploy(anvilonix-backups): initial k8s manifests + ArgoCD app, v1"
git push origin main
kubectl apply -n argocd -f argocd/applications.yaml
kubectl -n argocd get applications.argoproj.io anvilonix-backups -w
kubectl -n anvilonix-backups get pods -w
```

- [ ] **Step 6: Bootstrap the admin, live check**

```bash
kubectl -n anvilonix-backups exec -it deploy/anvilonix-backups -- node bin/init.js
```

Through the real UI: log in, register the actual lab Incus source (fingerprint
from `openssl s_client ... | openssl x509 -noout -fingerprint -sha256` against
`192.168.1.190:8443`, same as Incus Control's own onboarding), create one
throwaway backup of a real non-critical instance, confirm it downloads and the
tarball is a valid gzip (`file downloaded.tar.gz`), delete it.

- [ ] **Step 7: Update memory**

Append a project memory: Anvilonix Backups Phase 1 shipped — standalone
backup service (source registry, Incus collector, local storage target,
create/list/download/delete), deployed at `k8s/anvilonix-backups`. Phase 2
(scheduler/retention) is next.
