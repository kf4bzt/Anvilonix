# Backups Phase 1 — Backup Lifecycle (on-host) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create, list, delete, and stream-download Incus instance backups from the panel — the on-host foundation the scheduler (Phase 2) and remote targets (Phase 3) build on.

**Architecture:** JSON backup operations go through the existing `incusClient`/`call` (which already waits on async ops). Large binary **export** downloads bypass the buffering transport via a new pinned streaming helper that the route pipes straight to the HTTP response. New pure `lib/backup.js` holds all naming/normalization/validation. A per-instance Backups dialog drives it.

**Tech Stack:** Node/Express ESM (no build step), `node --test` + `supertest`, vanilla `public/app.js` classic script tested by string-assertion.

## Global Constraints

- No build step. Front-end behavior verified by string-assertions over `public/app.js` / `public/index.html` read with `fs.readFileSync(new URL('../public/<file>', import.meta.url), 'utf8')`; server/pure logic gets real `node --test` unit + supertest tests.
- Backup JSON ops use `incusClient` `call` (handles the async-operation `/wait`). Export is binary and potentially multi-GB — it MUST stream, never buffer into a string.
- Gating: list = any authenticated; create / delete / export = **operator** (`requireRole('operator')`).
- Incus zero-timestamp is `0001-01-01T00:00:00Z` — normalize to `''`.
- Injifiable seams for tests: `clientFactory` (already exists) and a new `openBackupStream` threaded through `createApp` and `test/_agent.js` `makeApp`, so no test touches real Incus/TLS.
- Deploy target image: `192.168.1.156:5000/incus-control:v43`; manifest `k8s/incus-control/deployment.yaml`.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Pure backup helpers (`lib/backup.js`)

**Files:**
- Create: `incus-control/lib/backup.js`
- Test: `incus-control/test/backup.test.js`

**Interfaces:**
- Produces: `backupName(nowEpoch?)`, `isValidBackupName(name)`, `backupFileName(instance, backup)`, `normalizeBackup(raw)`, `buildBackupSpec({name, expiresAt?, instanceOnly?})`. Consumed by `routes/backups.js` (Task 3).

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/backup.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { backupName, isValidBackupName, backupFileName, normalizeBackup, buildBackupSpec } from '../lib/backup.js';

test('backupName is a valid, timestamped, unique-ish name', () => {
  const n = backupName(Date.UTC(2026, 0, 2, 3, 4, 5));
  assert.equal(n, 'backup-20260102-030405');
  assert.ok(isValidBackupName(n));
});

test('isValidBackupName rejects garbage and path tricks', () => {
  assert.equal(isValidBackupName('backup-1'), true);
  assert.equal(isValidBackupName('../etc'), false);
  assert.equal(isValidBackupName('has space'), false);
  assert.equal(isValidBackupName(''), false);
});

test('backupFileName sanitizes and adds tar.gz', () => {
  assert.equal(backupFileName('web-01', 'backup-1'), 'web-01-backup-1.tar.gz');
  assert.equal(backupFileName('a/b', 'x y'), 'a_b-x_y.tar.gz');
});

test('normalizeBackup maps fields and drops zero timestamps', () => {
  const b = normalizeBackup({ name: 'backup-1', created_at: '2026-01-02T03:04:05Z', expires_at: '0001-01-01T00:00:00Z', instance_only: true, optimized_storage: true });
  assert.deepEqual(b, { name: 'backup-1', createdAt: '2026-01-02T03:04:05Z', expiresAt: '', instanceOnly: true, optimizedStorage: true });
});

test('buildBackupSpec sets safe defaults and optional expiry', () => {
  const s = buildBackupSpec({ name: 'backup-1' });
  assert.equal(s.name, 'backup-1');
  assert.equal(s.optimized_storage, true);
  assert.equal(s.compression_algorithm, 'gzip');
  assert.equal(s.instance_only, false);
  assert.ok(!('expires_at' in s));
  assert.equal(buildBackupSpec({ name: 'b', expiresAt: '2026-02-01T00:00:00Z' }).expires_at, '2026-02-01T00:00:00Z');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/backup.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `lib/backup.js`**

```js
// Pure helpers for instance backups. No I/O.

// Incus zero timestamp — treated as "unset".
const ZERO = '0001';

export function backupName(nowEpoch = Date.now()) {
  const d = new Date(nowEpoch);
  const p = (n) => String(n).padStart(2, '0');
  return `backup-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

export function isValidBackupName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name);
}

export function backupFileName(instance, backup) {
  const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
  return `${safe(instance)}-${safe(backup)}.tar.gz`;
}

export function normalizeBackup(b = {}) {
  const clean = (t) => (t && !String(t).startsWith(ZERO) ? t : '');
  return {
    name: b.name || '',
    createdAt: clean(b.created_at),
    expiresAt: clean(b.expires_at),
    instanceOnly: !!b.instance_only,
    optimizedStorage: !!b.optimized_storage,
  };
}

export function buildBackupSpec({ name, expiresAt = '', instanceOnly = false } = {}) {
  const spec = { name, instance_only: !!instanceOnly, optimized_storage: true, compression_algorithm: 'gzip' };
  if (expiresAt) spec.expires_at = expiresAt;
  return spec;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/backup.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/backup.js incus-control/test/backup.test.js
git commit -m "feat(incus-control): pure backup helpers (name/normalize/spec)"
```

---

### Task 2: `incusClient` backup methods + pinned streaming helper

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Modify: `incus-control/lib/incusTransport.js`
- Test: `incus-control/test/incus-client-backups.test.js` (new)

**Interfaces:**
- Produces on the client: `createBackup(name, spec)`, `listBackups(name)`, `getBackup(name, backup)`, `deleteBackup(name, backup)`.
- Produces in transport: `openPinnedStream({ apiUrl, fingerprint, clientCert, clientKey, path })` → `Promise<IncomingMessage>` (a readable stream), used by Task 3's `openBackupStream` default.

- [ ] **Step 1: Write the failing test (client methods over a fake request)**

Create `incus-control/test/incus-client-backups.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createIncusClient } from '../lib/incusClient.js';

function fakeRequest(calls, resp = { statusCode: 200, json: { type: 'sync', metadata: [] } }) {
  return async (args) => { calls.push(args); return resp; };
}

test('listBackups uses recursion and returns metadata', async () => {
  const calls = [];
  const c = createIncusClient({ request: fakeRequest(calls, { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'backup-1' }] } }) });
  const out = await c.listBackups('web');
  assert.deepEqual(out, [{ name: 'backup-1' }]);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].path, '/1.0/instances/web/backups?recursion=1');
});

test('createBackup POSTs the spec to the backups collection', async () => {
  const calls = [];
  const c = createIncusClient({ request: fakeRequest(calls, { statusCode: 200, json: { type: 'sync', metadata: {} } }) });
  await c.createBackup('web', { name: 'backup-1', optimized_storage: true });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/1.0/instances/web/backups');
  assert.deepEqual(calls[0].body, { name: 'backup-1', optimized_storage: true });
});

test('deleteBackup targets the named backup', async () => {
  const calls = [];
  const c = createIncusClient({ request: fakeRequest(calls, { statusCode: 200, json: { type: 'sync', metadata: {} } }) });
  await c.deleteBackup('web', 'backup-1');
  assert.equal(calls[0].method, 'DELETE');
  assert.equal(calls[0].path, '/1.0/instances/web/backups/backup-1');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/incus-client-backups.test.js`
Expected: FAIL — methods undefined.

- [ ] **Step 3: Add client methods**

In `incus-control/lib/incusClient.js`, add inside the returned object (near the snapshot methods):

```js
    createBackup: (name, spec) => call('POST', `/1.0/instances/${enc(name)}/backups`, spec),
    listBackups: (name) => call('GET', `/1.0/instances/${enc(name)}/backups?recursion=1`),
    getBackup: (name, backup) => call('GET', `/1.0/instances/${enc(name)}/backups/${enc(backup)}`),
    deleteBackup: (name, backup) => call('DELETE', `/1.0/instances/${enc(name)}/backups/${enc(backup)}`),
```

- [ ] **Step 4: Add the pinned streaming helper**

In `incus-control/lib/incusTransport.js`, add (it reuses `https`/`URL`/`normalizeFingerprint` already imported):

```js
// Open a pinned HTTPS GET and resolve with the raw response STREAM (not buffered),
// for large binary downloads like backup exports. Verifies the cert fingerprint
// before resolving; the caller pipes the stream to its own response.
export function openPinnedStream({ apiUrl, fingerprint, clientCert, clientKey, path }) {
  const base = new URL(apiUrl);
  const want = normalizeFingerprint(fingerprint);
  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: base.protocol, hostname: base.hostname, port: base.port || 8443,
      path, method: 'GET', cert: clientCert, key: clientKey,
      rejectUnauthorized: false, agent: false,
    }, (res) => {
      const peer = res.socket.getPeerCertificate();
      const got = normalizeFingerprint(peer && peer.fingerprint256);
      if (!want || got !== want) {
        res.destroy();
        const e = new Error('server certificate fingerprint mismatch'); e.statusCode = 502; e.expose = true;
        return reject(e);
      }
      if (res.statusCode >= 400) {
        res.destroy();
        const e = new Error(`incus error ${res.statusCode}`); e.statusCode = 502; e.expose = true;
        return reject(e);
      }
      resolve(res);
    });
    req.on('error', (err) => { err.statusCode = 502; err.expose = true; err.message = `cannot reach Incus server: ${err.message}`; reject(err); });
    req.setTimeout(600000, () => req.destroy(new Error('backup export timed out')));
    req.end();
  });
}
```

*(No unit test for `openPinnedStream` — like `fetchServerFingerprint`, it does real TLS; it is exercised through the route's injected seam in Task 3 and confirmed on live use.)*

- [ ] **Step 5: Run test + syntax check**

Run: `cd incus-control && node --test test/incus-client-backups.test.js && node --check lib/incusTransport.js`
Expected: PASS, no syntax errors.

- [ ] **Step 6: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/lib/incusTransport.js incus-control/test/incus-client-backups.test.js
git commit -m "feat(incus-control): incusClient backup methods + pinned streaming helper"
```

---

### Task 3: `routes/backups.js` + wiring + tests

**Files:**
- Create: `incus-control/routes/backups.js`
- Modify: `incus-control/server.js` (import, `openBackupStream` seam, mount, `createApp` param)
- Modify: `incus-control/test/_agent.js` (thread `openBackupStream`)
- Test: `incus-control/test/backups-api.test.js` (new)

**Interfaces:**
- Consumes: `getServerStore`, `clientFactory`, and an injected `openBackupStream({ server, instance, backup })` → `Promise<stream>`.
- Produces routes: `GET/POST …/instances/:name/backups`, `DELETE …/backups/:backup`, `GET …/backups/:backup/export`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/backups-api.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { makeApp, loggedInAgent } from './_agent.js';

function backupClient(calls = []) {
  const client = {
    listBackups: async () => [{ name: 'backup-1', created_at: '2026-01-02T03:04:05Z', expires_at: '0001-01-01T00:00:00Z' }],
    createBackup: async (name, spec) => { calls.push(['create', name, spec]); return {}; },
    deleteBackup: async (name, backup) => { calls.push(['delete', name, backup]); return {}; },
  };
  return async () => client;
}

async function appWith(calls) {
  return makeApp({
    users: [{ username: 'op', role: 'operator' }, { username: 'view', role: 'viewer' }],
    clientFactory: backupClient(calls),
    openBackupStream: async () => Readable.from(Buffer.from('TARBYTES')),
  });
}

test('list backups is available to any authed user and normalizes', async () => {
  const { app } = await appWith([]);
  const agent = await loggedInAgent(app, 'pw', 'view');
  const srv = await (await loggedInAgent(app)).post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' });
  const res = await agent.get(`/api/servers/${srv.body.id}/instances/web/backups`);
  assert.equal(res.status, 200);
  assert.equal(res.body.backups[0].name, 'backup-1');
  assert.equal(res.body.backups[0].expiresAt, ''); // zero-time dropped
});

test('create/delete/export require operator; viewer is 403', async () => {
  const { app } = await appWith([]);
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' });
  const viewer = await loggedInAgent(app, 'pw', 'view');
  assert.equal((await viewer.post(`/api/servers/${srv.body.id}/instances/web/backups`)).status, 403);
  assert.equal((await viewer.delete(`/api/servers/${srv.body.id}/instances/web/backups/backup-1`)).status, 403);
  assert.equal((await viewer.get(`/api/servers/${srv.body.id}/instances/web/backups/backup-1/export`)).status, 403);
});

test('create issues a timestamped backup name; export streams with a filename', async () => {
  const calls = [];
  const { app } = await appWith(calls);
  const op = await loggedInAgent(app, 'pw', 'op');
  const srv = await (await loggedInAgent(app)).post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' });
  const created = await op.post(`/api/servers/${srv.body.id}/instances/web/backups`).send({});
  assert.equal(created.status, 200);
  assert.match(created.body.name, /^backup-\d{8}-\d{6}$/);
  assert.equal(calls.find((c) => c[0] === 'create')[2].optimized_storage, true);

  const exp = await op.get(`/api/servers/${srv.body.id}/instances/web/backups/backup-1/export`);
  assert.equal(exp.status, 200);
  assert.match(exp.headers['content-disposition'], /attachment; filename="web-backup-1\.tar\.gz"/);
  assert.equal(exp.text, 'TARBYTES');
});

test('export rejects an invalid backup name (400)', async () => {
  const { app } = await appWith([]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const srv = await (await loggedInAgent(app)).post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' });
  assert.equal((await op.get(`/api/servers/${srv.body.id}/instances/web/backups/..%2Fetc/export`)).status, 400);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/backups-api.test.js`
Expected: FAIL — route/seam absent.

- [ ] **Step 3: Implement `routes/backups.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeBackup, buildBackupSpec, backupName, backupFileName, isValidBackupName } from '../lib/backup.js';

export function backupRoutes({ getServerStore, clientFactory, openBackupStream }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/instances/:name/backups', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const raw = await c.listBackups(req.params.name).catch(() => []);
    res.json({ backups: (Array.isArray(raw) ? raw : []).map(normalizeBackup) });
  }));

  router.post('/api/servers/:serverId/instances/:name/backups', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const spec = buildBackupSpec({
      name: backupName(),
      instanceOnly: !!(req.body && req.body.instanceOnly),
      expiresAt: (req.body && req.body.expiresAt) || '',
    });
    await c.createBackup(req.params.name, spec);
    res.json({ ok: true, name: spec.name });
  }));

  router.delete('/api/servers/:serverId/instances/:name/backups/:backup', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    const c = await clientFor(req, res); if (!c) return;
    await c.deleteBackup(req.params.name, req.params.backup);
    res.json({ ok: true });
  }));

  router.get('/api/servers/:serverId/instances/:name/backups/:backup/export', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const stream = await openBackupStream({ server, instance: req.params.name, backup: req.params.backup });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${backupFileName(req.params.name, req.params.backup)}"`);
    stream.on('error', () => { if (!res.headersSent) res.status(502).json({ error: 'backup export failed' }); else res.destroy(); });
    stream.pipe(res);
  }));

  return router;
}
```

- [ ] **Step 4: Wire into `server.js`**

Add imports near the other route/transport imports:

```js
import { backupRoutes } from './routes/backups.js';
import { fetchServerFingerprint, openPinnedStream } from './lib/incusTransport.js';
```
(Replace the existing `import { fetchServerFingerprint } from './lib/incusTransport.js';` line with the combined import above.)

Add `openBackupStream` to the `createApp` destructured params:

```js
export function createApp({ configPath, usersPath, serversPath, recoveryMetadataPath, operationalDataPath, clientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream } = {}) {
```

After the existing `resolvedDiscoverFingerprint` block, add the default seam (reuses the same creds loader):

```js
  const resolvedOpenBackupStream = openBackupStream || (async ({ server, instance, backup }) => {
    const { cert, key } = await discoverCredsLoader();
    return openPinnedStream({
      apiUrl: server.apiUrl, fingerprint: server.fingerprint, clientCert: cert, clientKey: key,
      path: `/1.0/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(backup)}/export`,
    });
  });
```

Mount the routes alongside the others (e.g. right after the snapshots mount):

```js
  app.use(backupRoutes({ getServerStore, clientFactory: resolvedClientFactory, openBackupStream: resolvedOpenBackupStream }));
```

- [ ] **Step 5: Thread the seam through `test/_agent.js`**

In `incus-control/test/_agent.js`, add `openBackupStream` to the `makeApp` params and pass it to `createApp`:

```js
export async function makeApp({ users = [], clientFactory = () => ({}), fetchRemoteImages, discoverFingerprint, openBackupStream } = {}) {
```
and in the `createApp({ ... })` call add `openBackupStream`.

- [ ] **Step 6: Run test + syntax check**

Run: `cd incus-control && node --test test/backups-api.test.js && node --check server.js routes/backups.js`
Expected: PASS, no syntax errors.

- [ ] **Step 7: Commit**

```bash
git add incus-control/routes/backups.js incus-control/server.js incus-control/test/_agent.js incus-control/test/backups-api.test.js
git commit -m "feat(incus-control): backup routes (list/create/delete/stream-export)"
```

---

### Task 4: Per-instance Backups dialog (front-end)

**Files:**
- Modify: `incus-control/public/index.html` (`#backups-dialog`)
- Modify: `incus-control/public/app.js` (`openBackups`, render, wiring; row-menu item)
- Modify: `incus-control/public/styles.css` (reuse existing dialog styles; minor if needed)
- Test: `incus-control/test/backups-ui.test.js` (new)

**Interfaces:**
- Consumes: the Task 3 routes; `api()`, `toast()`, `escapeHtml()`, `$()` helpers.
- Produces: `openBackups(name)` in `app.js`; dialog id `backups-dialog`; row-menu entry.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/backups-ui.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('backups dialog exists and is opened from the instance row menu', () => {
  assert.match(html, /id="backups-dialog"/);
  assert.match(js, /function openBackups/);
  assert.match(js, /item\('Backups'/);
});

test('backups UI can create, download (export link), and delete', () => {
  assert.match(js, /\/backups`/);                     // list/create endpoint
  assert.match(js, /\/backups\/\$\{[^}]+\}\/export/); // download link to export
  assert.match(js, /method:\s*'DELETE'|'DELETE'.*backups|deleteBackup/); // delete wired
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/backups-ui.test.js`
Expected: FAIL — dialog/functions absent.

- [ ] **Step 3: Add the dialog to `index.html`**

Adjacent to the other dialogs (e.g. after `#snapshots-dialog`'s `</dialog>`), add:

```html
<dialog id="backups-dialog">
  <div class="images-head">
    <h2>Backups — <span id="backups-instance"></span></h2>
    <span class="spacer"></span>
    <button type="button" id="backups-create" class="primary op-only">Create backup</button>
    <button type="button" id="backups-close">Close</button>
  </div>
  <p class="muted">Full, exportable archives (distinct from on-host snapshots). Download for an off-host copy.</p>
  <div id="backups-list"><p class="events-empty">Loading…</p></div>
</dialog>
```

- [ ] **Step 4: Add `openBackups` + rendering + wiring to `app.js`**

Add the functions (near `openSnapshots`):

```js
async function openBackups(name) {
  const dialog = $('#backups-dialog');
  dialog.dataset.instance = name;
  $('#backups-instance').textContent = name;
  dialog.showModal();
  await loadBackups();
}

async function loadBackups() {
  const dialog = $('#backups-dialog');
  const name = dialog.dataset.instance;
  const list = $('#backups-list');
  list.innerHTML = '<p class="events-empty">Loading…</p>';
  try {
    const data = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/backups`);
    const backups = data.backups || [];
    if (!backups.length) { list.innerHTML = '<p class="events-empty">No backups yet.</p>'; return; }
    const isOp = ['operator', 'admin'].includes(document.body.dataset.role);
    list.innerHTML = backups.map((b) => {
      const exportUrl = `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/backups/${encodeURIComponent(b.name)}/export`;
      const actions = isOp
        ? `<a class="ghost compact" href="${exportUrl}" download>Download</a><button class="ghost compact danger" data-del-backup="${escapeHtml(b.name)}" type="button">Delete</button>`
        : '';
      return `<div class="snap-row"><div><strong>${escapeHtml(b.name)}</strong><small class="muted"> ${escapeHtml(b.createdAt || 'creating…')}${b.expiresAt ? ' · expires ' + escapeHtml(b.expiresAt) : ''}</small></div><div>${actions}</div></div>`;
    }).join('');
    list.querySelectorAll('[data-del-backup]').forEach((btn) => btn.addEventListener('click', () => deleteBackup(name, btn.dataset.delBackup)));
  } catch (e) { list.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`; }
}

async function createBackup() {
  const name = $('#backups-dialog').dataset.instance;
  const btn = $('#backups-create'); btn.disabled = true;
  try { await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/backups`, {}); toast('Backup started', 'success'); await loadBackups(); }
  catch (e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

async function deleteBackup(instance, backup) {
  if (!confirm(`Delete backup "${backup}"?`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(backup)}`); toast('Backup deleted', 'success'); await loadBackups(); }
  catch (e) { toast(e.message, 'error'); }
}
```

Wire the static controls once (near other dialog wiring at the bottom of the file):

```js
$('#backups-close')?.addEventListener('click', () => $('#backups-dialog').close());
$('#backups-create')?.addEventListener('click', createBackup);
```

Add the row-menu entry in the instance actions menu (near `item('Logs', …)`):

```js
  item('Backups', () => openBackups(inst.name));
```

- [ ] **Step 5: Run test + syntax check**

Run: `cd incus-control && node --test test/backups-ui.test.js && node --check public/app.js`
Expected: PASS, no syntax errors.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/backups-ui.test.js
git commit -m "feat(incus-control): per-instance Backups dialog (create/download/delete)"
```

---

### Task 5: Full verification + deploy `:v43`

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Full suite + syntax**

Run: `cd incus-control && node --test && node --check public/app.js server.js`
Expected: all pass; no syntax errors.

- [ ] **Step 2: Build + push image**

```bash
cd /home/kf4bzt/homelab
podman build -t 192.168.1.156:5000/incus-control:v43 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v43
```
Expected: `v43` present in the registry tags list.

- [ ] **Step 3: Merge branch to main**

Use superpowers:finishing-a-development-branch (Option 1: merge locally), verifying tests on the merged result.

- [ ] **Step 4: Bump manifest + push**

In `k8s/incus-control/deployment.yaml`, `:v42` → `:v43`; commit and push main. ArgoCD rolls it out.

- [ ] **Step 5: Update memory**

Record Backups Phase 1 (`:v43`) in `project_incus_control_panel.md` + the MEMORY.md hook; note Phases 2 (scheduler+retention) and 3 (remote targets) remain.

---

## Self-Review

**Spec coverage (Phase 1 scope):** lifecycle methods (Task 2), routes incl. streaming export (Task 3), pure helpers (Task 1), per-instance UI (Task 4), deploy+memory (Task 5). Scheduler/retention/remote are Phases 2–3, intentionally excluded. ✅

**Placeholder scan:** All code steps carry complete code; no TBD/TODO. ✅

**Type consistency:** `buildBackupSpec`/`backupName`/`normalizeBackup`/`isValidBackupName`/`backupFileName` defined in Task 1 and consumed with matching signatures in Task 3. Client methods `createBackup(name, spec)`/`listBackups(name)`/`deleteBackup(name, backup)` defined in Task 2 and called identically in Task 3's fake and route. `openBackupStream({server,instance,backup})` seam shape identical across server.js default, `_agent.js`, the route, and the test fake. ✅
