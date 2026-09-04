# Anvilonix Backups Phase 4 — Restore Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Push a stored backup back onto its Incus source. Unlike every prior
phase, there is no incus-control code to port — its own design explicitly
deferred this ("*No restore-from-remote wizard*"), so this phase is built from
Incus's actual API, researched fresh this session (WebSearch/WebFetch against
Incus's official docs and the `lxc/incus` Go client source — citations inline
below, since nothing here is ported from already-proven code the way every
earlier phase was).

## Researched: how Incus backup import actually works

- **Endpoint:** `POST /1.0/instances`, `Content-Type: application/octet-stream`,
  body is the raw backup tarball. Confirmed against the Go client's
  `CreateInstanceFromBackup` in
  [`client/incus_instances.go`](https://github.com/lxc/incus/blob/main/client/incus_instances.go):
  it builds the request with `http.NewRequest("POST", reqURL, args.BackupFile)`
  and sets `Content-Type: application/octet-stream`.
- **Instance name:** the backup's own `backup/index.yaml` carries the original
  name, but the `X-Incus-name` request header overrides it (the
  `backup_override_name` [API extension](https://linuxcontainers.org/incus/docs/main/api-extensions/)).
  Anvilonix always sets this explicitly — restore is source-of-truth-driven by
  Anvilonix's own `(sourceId, instance)` bookkeeping, never left to whatever
  name happened to be embedded in the tarball.
- **Response:** a standard async operation envelope, same shape every other
  Incus write already returns — `createIncusCall`'s existing polling logic
  applies unchanged.
- **The name collision problem:** if an instance with the target name already
  exists, import fails outright — [Incus's own docs](https://linuxcontainers.org/incus/docs/main/reference/manpages/incus/import/)
  say to delete it first or pick a different name. Restoring "in place" (the
  overwhelmingly common case — "put `web-01` back the way it was") is
  therefore **inherently destructive**: it means deleting the current
  instance before import can even start. [Incus's own delete docs](https://linuxcontainers.org/incus/docs/main/reference/manpages/incus/delete/)
  confirm a running instance must be stopped first (or force-deleted).

## Architecture

- `lib/restoreBackup.js`, a sibling to `performBackup.js`/`copyToRemote`, not
  folded into either: checks whether an instance with the target name exists
  (`GET`, tolerating 404), stops it if so (best-effort — "already stopped" is
  not a real failure), **deletes it** (a hard failure if this doesn't
  succeed — proceeding to import over a still-live instance would be worse),
  then streams the backup from Anvilonix's own local storage into the octet-
  stream import. Local storage only, never a remote target directly — a
  remote-target restore is a later stretch goal, not v1 (matches the original
  design spec's own non-goal framing for restore-to-a-different-source).
- The transport layer needs one real capability it doesn't have yet: POSTing
  a raw stream with a custom `Content-Type` and extra headers, instead of a
  JSON body. Extending `createHttpsTransport`'s `request()` (adding
  `stream`/`headers`/`contentType` options alongside the existing `body`) lets
  `createIncusCall`'s proven async-operation-polling logic apply unchanged,
  rather than writing a second, parallel polling implementation.
- Gated **operator** (same as create/delete backup) — this plan doesn't judge
  it as needing to be more restrictive than deleting a backup already is,
  since both are already-irreversible operator actions.

## Global Constraints

- Restore is a hard sequence with exactly one soft step: stop is best-effort
  (swallow "already stopped"-shaped failures), but delete and import both
  propagate real errors — a failed delete must never silently proceed to
  import over a live instance.
- No real Incus server in any test — fake `client`/`storageTarget` throughout,
  same discipline as every prior phase.
- The UI confirmation must name the actual instance and source, not a generic
  "are you sure?" — this is the most destructive action in the product so far
  (Phase 1's backup-delete only removes a backup; this removes a live
  instance).
- Full suite green + `node --check public/app.js server.js` before deploy.
- Live verification (Task 5) must run against a **disposable, throwaway**
  instance created for this test alone — never a real workload.

---

### Task 1: Streaming-upload support in incusTransport/incusClient

**Files:** Modify `lib/incusTransport.js`, `lib/incusClient.js`; Test: extend
`test/incusTransport.test.js`, `test/incusClient.test.js`

- [ ] **Step 1: Write the failing test for the transport extension**

```js
// appended to test/incusTransport.test.js
test('createIncusCall passes a stream + extra headers through to request() unchanged', async () => {
  const seen = [];
  const request = async (req) => { seen.push(req); return { statusCode: 200, json: { type: 'sync', metadata: { ok: true } } }; };
  const call = createIncusCall({ request });
  const fakeStream = { fake: 'stream' };
  await call('POST', '/1.0/instances', undefined, undefined, { stream: fakeStream, contentType: 'application/octet-stream', headers: { 'X-Incus-name': 'web-01' } });
  assert.equal(seen[0].stream, fakeStream);
  assert.equal(seen[0].contentType, 'application/octet-stream');
  assert.deepEqual(seen[0].headers, { 'X-Incus-name': 'web-01' });
});
```

- [ ] **Step 2: Run to verify it fails** (current `call` signature has no 5th
param).

- [ ] **Step 3: Extend `createIncusCall`'s `call()` signature**

```js
return async function call(method, path, body, deadlines = method === 'POST' ? createDeadlines : undefined, extra = {}) {
  const { statusCode, json } = await request({ method, path, body, ...extra, ...deadlines });
  // ...unchanged below
```

- [ ] **Step 4: Extend `createHttpsTransport`'s returned `request()`** to
accept `stream`/`headers`/`contentType`, piping the stream as the body
instead of JSON-encoding `body` when present:

```js
export function createHttpsTransport({ apiUrl, fingerprint, clientCert, clientKey, headerTimeoutMs = 8000, totalTimeoutMs = 30000 }) {
  const base = new URL(apiUrl);
  const want = normalizeFingerprint(fingerprint);
  return function request({ method, path, body, stream, headers: extraHeaders, contentType, headerTimeoutMs: requestHeaderTimeoutMs = headerTimeoutMs, totalTimeoutMs: requestTotalTimeoutMs = totalTimeoutMs }) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      // ...unchanged timeout/settle machinery...
      try {
        req = https.request({
          protocol: base.protocol, hostname: base.hostname, port: base.port || 8443,
          path, method, cert: clientCert, key: clientKey, rejectUnauthorized: false, agent: false,
          headers: {
            'content-type': contentType || 'application/json',
            ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
            ...extraHeaders,
          },
        }, (res) => { /* unchanged fingerprint-pin + response handling */ });
        req.on('error', failRequest);
        if (stream) { stream.on('error', failRequest); stream.pipe(req); }
        else { if (data) req.write(data); req.end(); }
      } catch (err) { failRequest(err); }
    });
  };
}
```

(Full unchanged body from the existing file stays — only the destructuring,
the `headers` object, and the final `if (stream) ... else ...` branch change.)

- [ ] **Step 5: Run to verify it passes.**

- [ ] **Step 6: Add instance-lifecycle + restore methods to `lib/incusClient.js`**
(with their own failing test first, same pattern as every existing method):

```js
// appended to test/incusClient.test.js
test('getInstance/stopInstance/deleteInstance/restoreFromBackup hit the right paths', async () => {
  const calls = [];
  const client = makeIncusClient({ call: async (method, path, body, deadlines, extra) => { calls.push({ method, path, body, extra }); return {}; } });
  await client.getInstance('web-01');
  await client.stopInstance('web-01');
  await client.deleteInstance('web-01');
  await client.restoreFromBackup('web-01', 'fake-stream');
  assert.equal(calls[0].path, '/1.0/instances/web-01');
  assert.equal(calls[1].path, '/1.0/instances/web-01/state');
  assert.deepEqual(calls[1].body, { action: 'stop', timeout: 30, force: true });
  assert.equal(calls[2].method, 'DELETE');
  assert.equal(calls[3].path, '/1.0/instances');
  assert.equal(calls[3].extra.stream, 'fake-stream');
  assert.equal(calls[3].extra.contentType, 'application/octet-stream');
  assert.deepEqual(calls[3].extra.headers, { 'X-Incus-name': 'web-01' });
});
```

```js
// added to lib/incusClient.js's makeIncusClient() return object
getInstance: (name) => call('GET', `/1.0/instances/${enc(name)}`),
// force:true mirrors incus-control's own proven instanceAction shape — a
// stop that's already-stopped is not an error worth failing restore over.
stopInstance: (name) => call('PUT', `/1.0/instances/${enc(name)}/state`, { action: 'stop', timeout: 30, force: true }),
deleteInstance: (name) => call('DELETE', `/1.0/instances/${enc(name)}`),
restoreFromBackup: (name, stream) => call('POST', '/1.0/instances', undefined, undefined, { stream, contentType: 'application/octet-stream', headers: { 'X-Incus-name': name } }),
```

- [ ] **Step 7: Run to verify it passes; run the full suite; commit.**

---

### Task 2: `restoreBackup()` orchestration

**Files:** Create `lib/restoreBackup.js`; Test: `test/restoreBackup.test.js`

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreBackup } from '../lib/restoreBackup.js';

test('when the instance exists: stops it, deletes it, then imports the backup', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({ name: 'web-01' }),
    stopInstance: async () => { calls.push('stop'); },
    deleteInstance: async () => { calls.push('delete'); },
    restoreFromBackup: async (name) => { calls.push(`restore ${name}`); },
  };
  const storageTarget = { download: async (key) => { calls.push(`download ${key}`); return 'a-stream'; } };
  await restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-20260904-000000', client, storageTarget });
  assert.deepEqual(calls, ['stop', 'delete', 'download src-1/web-01/backup-20260904-000000.tar.gz', 'restore web-01']);
});

test('when no instance exists: skips stop/delete, imports straight away', async () => {
  const calls = [];
  const client = {
    getInstance: async () => { const e = new Error('not found'); e.statusCode = 404; throw e; },
    stopInstance: async () => { calls.push('stop'); },
    deleteInstance: async () => { calls.push('delete'); },
    restoreFromBackup: async (name) => { calls.push(`restore ${name}`); },
  };
  const storageTarget = { download: async () => 'a-stream' };
  await restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget });
  assert.deepEqual(calls, ['restore web-01']);
});

test('a real getInstance failure (not a 404) propagates — never silently treated as "does not exist"', async () => {
  const client = { getInstance: async () => { throw new Error('connection reset'); } };
  await assert.rejects(() => restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'b', client, storageTarget: {} }), /connection reset/);
});

test('a stop failure is swallowed (best-effort — "already stopped" is not a real failure)', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({}),
    stopInstance: async () => { throw new Error('already stopped'); },
    deleteInstance: async () => { calls.push('delete'); },
    restoreFromBackup: async () => { calls.push('restore'); },
  };
  const storageTarget = { download: async () => 'a-stream' };
  await restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'b', client, storageTarget });
  assert.deepEqual(calls, ['delete', 'restore']);
});

test('a delete failure propagates — must never proceed to import over a still-live instance', async () => {
  const client = { getInstance: async () => ({}), stopInstance: async () => {}, deleteInstance: async () => { throw new Error('delete failed: instance busy'); } };
  await assert.rejects(() => restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'b', client, storageTarget: {} }), /delete failed/);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/restoreBackup.js`**

```js
import { remoteKey } from './remoteKey.js';

// Restores a stored backup onto its Incus source. Deliberately not folded
// into performBackup.js — this is the inverse operation with its own,
// harder failure posture: stop is best-effort (an already-stopped instance
// is not a real failure), but delete and import both propagate real errors.
// A failed delete must never fall through to importing over a still-live
// instance.
export async function restoreBackup({ source, instance, backupName, client, storageTarget }) {
  let exists = true;
  try { await client.getInstance(instance); }
  catch (e) { if (e.statusCode === 404) exists = false; else throw e; }

  if (exists) {
    await client.stopInstance(instance).catch(() => {});
    await client.deleteInstance(instance);
  }

  const key = remoteKey(source.id, instance, backupName);
  const stream = await storageTarget.download(key);
  await client.restoreFromBackup(instance, stream);
  return { name: backupName };
}
```

- [ ] **Step 4: Run to verify it passes; commit.**

---

### Task 3: Restore route

**Files:** Modify `routes/backups.js`; Test: extend `test/routes-backups.test.js`

- [ ] **Step 1: Write the failing test**

```js
test('POST .../backups/:backup/restore deletes the existing instance and imports the backup', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({
      createBackup: async () => {}, deleteBackup: async () => {},
      getInstance: async () => { const e = new Error('not found'); e.statusCode = 404; throw e; },
      restoreFromBackup: async (name) => { calls.push(`restore ${name}`); },
    }),
    openBackupStream: async () => Readable.from(['bytes']),
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);

  const restored = await agent.post(`/api/sources/${src.id}/instances/web-01/backups/${created.body.name}/restore`);
  assert.equal(restored.status, 200);
  assert.deepEqual(calls, ['restore web-01']);
});

test('a viewer cannot restore', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-restore2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({}), users: [{ username: 'val', role: 'viewer' }],
  });
  const admin = await loggedInAgent(app);
  const src = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.post(`/api/sources/${src.id}/instances/web-01/backups/backup-1/restore`)).status, 403);
});

test('rejects an invalid backup name before touching anything', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-restore3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}) });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  assert.equal((await agent.post(`/api/sources/${src.id}/instances/web-01/backups/${encodeURIComponent('../etc')}/restore`)).status, 400);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement** (add to `routes/backups.js`, alongside the other
`/backups/:backup/*` routes):

```js
import { restoreBackup } from '../lib/restoreBackup.js';
// ...
router.post('/api/sources/:sourceId/instances/:name/backups/:backup/restore', operator, asyncHandler(async (req, res) => {
  if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
  const ctx = await clientFor(req, res); if (!ctx) return;
  await restoreBackup({ source: ctx.source, instance: req.params.name, backupName: req.params.backup, client: ctx.client, storageTarget });
  res.json({ ok: true });
}));
```

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

---

### Task 4: UI — Restore action with explicit destructive confirmation

**Files:** Modify `public/app.js`; Test: extend `test/public-app.test.js`

- [ ] **Step 1:** Add a **Restore** button next to Download/Delete in
`renderBackups()` (operator+ only, same `canOperate()` gate). Its confirmation
must name the actual instance and source — not a generic "are you sure?":

```js
if (!confirm(`Restore "${b.name}"?\n\nThis will DELETE the current "${instance}" on ${state.selectedSource.name} (if it exists) and replace it with this backup's contents. This cannot be undone.`)) return;
```

- [ ] **Step 2:** Wire the button through `withBusy` (restore streams a
multi-hundred-MB import — same "this takes a while" busy-label pattern
`performBackup`/`copyToRemote` already established) and call the Task 3
route; reload the backups list afterward.

- [ ] **Step 3:** String-assertion test, run, commit.

```js
test('app.js offers Restore with an explicit, instance-naming confirmation', () => {
  assert.match(js, /\/backups\/\$\{.*\}\/restore/);
  assert.match(js, /DELETE the current/);
});
```

---

### Task 5: Deploy + live restore test on a disposable instance

**Files:** none (operational)

- [ ] **Step 1: Full suite green** — `npm test`.
- [ ] **Step 2: Build, push, deploy** — next `anvilonix-backups:vN`, push, bump
  `k8s/anvilonix-backups/deployment.yaml`, push `main`, ArgoCD hard-refresh,
  poll for `1/1 Running`.
- [ ] **Step 3: Live check — disposable instance only.** Against the real
  "Incus Cluster" source: create a throwaway test instance (never a real
  workload), back it up through Anvilonix, delete the instance directly on
  Incus, restore it through Anvilonix, confirm it comes back and is
  reachable/running, then delete the disposable instance entirely to leave no
  trace. This is the one phase where the live check itself is inherently
  destructive practice for the destructive feature being verified — the
  "disposable instance only" rule exists specifically so that practice never
  touches anything real.
- [ ] **Step 4: Update memory** — Phase 4 (restore) shipped at `vN`. Note for
  Phase 5 (Docker collector): `restoreBackup`'s stop/delete/import sequence
  and its best-effort-stop/hard-delete/hard-import failure posture is the
  pattern to follow for Docker restore too, not re-derive from scratch.
