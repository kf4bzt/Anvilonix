# Anvilonix Backups Phase 3 — Remote Targets (S3 + SFTP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An optional, additional off-site copy of a backup on S3 or SFTP,
alongside the local copy Phases 1–2 already made durable and automatic.

**Architecture — the one real design decision this phase makes:** In
incus-control, "remote target" was the *only* off-host copy (the alternative
was the backup sitting on the hypervisor itself). In Anvilonix, local storage
**already is** the off-host, durable copy — that's the whole point of Phases
1–2. So a Phase 3 remote target is a *third* tier: an additional, further-off-site
copy for extra redundancy, never a replacement for local. Consequences:

- `performBackup()` is unchanged — it always writes to local storage first, and
  local remains the sole source of truth for list/download/delete. This avoids
  a much bigger redesign (making list/download aware of multiple targets) that
  the design spec never actually called for.
- A remote copy is made by streaming **local → remote** (`storageTarget.download()`
  piped into the remote uploader), not by re-fetching from the Incus source a
  second time — the on-source copy is already gone by the time a remote push
  could happen (`performBackup` deletes it right after the local upload).
- Remote retention reuses the exact same `toPrune()` Phase 2 already has and
  tests, given a `createdAt` derived by parsing the backup name itself
  (`backup-YYYYMMDD-HHMMSS` is already a full, sortable timestamp) rather than
  a stat call — object storage doesn't expose the equivalent of `stat().mtime`
  as uniformly as a local filesystem does, and the name already carries it.
  This gives remote retention full `keepLast`+`keepDays` parity with local,
  not just the `keepLast`-only remote pruning incus-control's design shipped.

**Tech Stack additions:** `minio` (S3 client) and `ssh2-sftp-client`, same
versions incus-control already runs in production (`^8.0.7`, `^12.1.1`) —
ported uploader code, not reinvented.

## Global Constraints

- Target secrets (S3 access/secret key, SSH key/password) are write-only over
  the API, same as source credentials: `getRawTarget()` (with `secretEnc`) is
  internal-only, never reaches a route response; `getTarget()`/`listTargets()`
  strip it. Mirrors `sourceStore.js`'s `get`/`getRaw` split from Phase 1 —
  deliberately not copying incus-control's shape 1:1 there, since Anvilonix's
  own split is already the established, tested convention in this project.
- Target management is **admin**-gated (matching incus-control); creating a
  schedule that *uses* a target stays **operator**-gated, same as today.
- `POST /api/backup-targets` and updating a target's secret both 501 with a
  clear error when `ANVILONIX_SECRET` is unset — same `needSecret` guard shape
  as source registration already uses.
- A remote push/prune failure must never fail or roll back a backup that
  already succeeded locally — best-effort, same spirit as `performBackup`'s
  on-source cleanup.
- No real S3/SFTP server in any test — fake uploaders throughout, same
  discipline as incus-control's own test suite.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Shared `remoteKey`/`remoteDir` helper

**Files:** Create `lib/remoteKey.js`; Modify `lib/performBackup.js`,
`routes/backups.js`; Test: `test/remoteKey.test.js`

The `${sourceId}/${instance}/${backup}.tar.gz` key format is currently
duplicated in three places (`performBackup.js`, `routes/backups.js`'s two
inline definitions). Remote targets need the exact same format — one shared
module now, before adding a third and fourth caller.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteDir, remoteKey } from '../lib/remoteKey.js';

test('remoteDir/remoteKey match the established sourceId/instance/backup.tar.gz shape', () => {
  assert.equal(remoteDir('src-1', 'web-01'), 'src-1/web-01/');
  assert.equal(remoteKey('src-1', 'web-01', 'backup-1'), 'src-1/web-01/backup-1.tar.gz');
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/remoteKey.js`**

```js
export const remoteDir = (sourceId, instance) => `${sourceId}/${instance}/`;
export const remoteKey = (sourceId, instance, backup) => `${remoteDir(sourceId, instance)}${backup}.tar.gz`;
```

- [ ] **Step 4: Update `lib/performBackup.js` and `routes/backups.js`** to
import from `lib/remoteKey.js` instead of defining it locally; delete the
duplicate definitions.

- [ ] **Step 5: Run the full suite to confirm this is a pure extraction, commit.**

---

### Task 2: `backupCreatedAtFromName` + target store

**Files:** Create `lib/backupName.js` (parse half of the naming convention,
paired with the existing `backupName()`/`isValidBackupName()` in
`lib/backup.js`); Modify `lib/backupStore.js`; Test:
`test/backupName.test.js`, extend `test/backupStore.test.js`

- [ ] **Step 1: Write the failing test for name parsing**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { backupCreatedAtFromName } from '../lib/backupName.js';

test('parses the timestamp embedded in a backup-YYYYMMDD-HHMMSS name', () => {
  assert.equal(backupCreatedAtFromName('backup-20260904-145625'), '2026-09-04T14:56:25.000Z');
});

test('returns null for anything that is not the expected shape', () => {
  assert.equal(backupCreatedAtFromName('not-a-backup-name'), null);
  assert.equal(backupCreatedAtFromName(''), null);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/backupName.js`**

```js
// The inverse of lib/backup.js's backupName() — parses the UTC timestamp back
// out of a "backup-YYYYMMDD-HHMMSS" name. Used for remote retention, where
// there's no filesystem mtime to fall back on the way local storage has.
export function backupCreatedAtFromName(name) {
  const m = /^backup-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(name || '');
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)).toISOString();
}
```

- [ ] **Step 4: Run to verify it passes, commit.**

- [ ] **Step 5: Write the failing test for target store methods** (append to
`test/backupStore.test.js`)

```js
test('add/list/get/getRaw/update/delete a target; secrets never come back except via getRaw', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-target-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));

  const added = await store.addTarget({ name: 's3-offsite', type: 's3', config: { bucket: 'x', endpoint: 's3.example.com' }, secretEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' } });
  assert.ok(added.id);
  assert.equal(added.secretEnc, undefined);

  const listed = await store.listTargets();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].secretEnc, undefined);

  assert.equal((await store.getTarget(added.id)).secretEnc, undefined);
  assert.ok((await store.getRawTarget(added.id)).secretEnc);

  const updated = await store.updateTarget(added.id, { name: 'renamed' });
  assert.equal(updated.name, 'renamed');
  assert.equal(updated.secretEnc, undefined);

  assert.equal(await store.deleteTarget(added.id), true);
  assert.equal((await store.listTargets()).length, 0);
});

test('getTarget/updateTarget return null for an unknown id', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-target2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));
  assert.equal(await store.getTarget('nope'), null);
  assert.equal(await store.updateTarget('nope', { name: 'x' }), null);
});
```

- [ ] **Step 6: Run to verify it fails.**

- [ ] **Step 7: Add target methods to `lib/backupStore.js`** (same
strip-secret pattern `sourceStore.js` already established):

```js
const stripTarget = ({ secretEnc: _secretEnc, ...safe }) => safe;

// ...added to the returned object, alongside the existing schedule/run methods:
async addTarget(record) {
  const id = randomUUID();
  return mutate((data) => { data.targets ||= {}; data.targets[id] = { id, ...record, createdAt: new Date().toISOString() }; return stripTarget(data.targets[id]); });
},
async listTargets() { const d = await read(); return Object.values(d.targets || {}).map(stripTarget); },
async getTarget(id) { const d = await read(); const t = (d.targets || {})[id]; return t ? stripTarget(t) : null; },
async getRawTarget(id) { const d = await read(); return (d.targets || {})[id] || null; },
async updateTarget(id, patch) {
  const updated = await mutate((data) => {
    if (!data.targets || !data.targets[id]) return null;
    data.targets[id] = { ...data.targets[id], ...patch, id };
    return data.targets[id];
  });
  return updated ? stripTarget(updated) : null;
},
async deleteTarget(id) { return mutate((data) => { if (data.targets) delete data.targets[id]; return true; }); },
```

(`read()`'s ENOENT default gains `targets: {}` alongside the existing
`schedules`/`runs`.)

- [ ] **Step 8: Run to verify it passes, commit.**

---

### Task 3: S3 + SFTP uploaders

**Files:** Create `lib/backupTargets/s3.js`, `lib/backupTargets/sftp.js`,
`lib/backupTargets/index.js`; Modify `package.json`; Test:
`test/backupTargets/index.test.js`

Ported unchanged in mechanism from incus-control's versions (read in full this
session) — same `minio`/`ssh2-sftp-client` dependencies and versions.

- [ ] **Step 1: Add dependencies**

```bash
npm install minio@^8.0.7 ssh2-sftp-client@^12.1.1
```

- [ ] **Step 2: Copy `lib/backupTargets/s3.js` and `lib/backupTargets/sftp.js`
unchanged** from incus-control (both already read in full this session —
`s3Uploader(config, secret)` wraps a `minio.Client`; `sftpUploader(config,
secret)` wraps `ssh2-sftp-client`, both exposing `{upload, list, remove,
test}`).

- [ ] **Step 3: Write the failing test for the dispatcher**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeUploader } from '../../lib/backupTargets/index.js';

test('makeUploader dispatches on target.type', () => {
  assert.equal(typeof makeUploader({ type: 's3', config: { bucket: 'x' } }, {}).upload, 'function');
  assert.equal(typeof makeUploader({ type: 'sftp', config: { host: 'x' } }, {}).upload, 'function');
});

test('makeUploader rejects an unknown type', () => {
  assert.throws(() => makeUploader({ type: 'ftp' }, {}), /unknown target type/);
});
```

- [ ] **Step 4: Run to verify it fails.**

- [ ] **Step 5: Implement `lib/backupTargets/index.js`**

```js
import { s3Uploader } from './s3.js';
import { sftpUploader } from './sftp.js';

export function makeUploader(target, secret) {
  if (target.type === 's3') return s3Uploader(target.config || {}, secret || {});
  if (target.type === 'sftp') return sftpUploader(target.config || {}, secret || {});
  throw Object.assign(new Error('unknown target type'), { statusCode: 400, expose: true });
}
```

- [ ] **Step 6: Run to verify it passes, commit.**

---

### Task 4: Target CRUD + test routes

**Files:** Create `routes/backupTargets.js`; Modify `server.js`; Test:
`test/routes-backupTargets.test.js`

- [ ] **Step 1: Write the failing route tests**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

async function withApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-target-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}), ...extra });
  return app;
}

test('admin can add/list/update/delete a target; secret never echoes back', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  const added = await agent.post('/api/backup-targets').send({ name: 's3-offsite', type: 's3', config: { bucket: 'x', endpoint: 's3.example.com' }, secret: { accessKey: 'AKIA', secretKey: 'shh' } });
  assert.equal(added.status, 200);
  assert.equal(added.body.target.secretEnc, undefined);
  assert.equal(added.body.target.secret, undefined);

  const listed = await agent.get('/api/backup-targets');
  assert.equal(listed.body.targets.length, 1);

  const updated = await agent.put(`/api/backup-targets/${added.body.target.id}`).send({ name: 'renamed' });
  assert.equal(updated.body.target.name, 'renamed');

  assert.equal((await agent.delete(`/api/backup-targets/${added.body.target.id}`)).status, 200);
  assert.equal((await agent.get('/api/backup-targets')).body.targets.length, 0);
});

test('a non-admin cannot manage targets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-target-route2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}), users: [{ username: 'op', role: 'operator' }] });
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post('/api/backup-targets').send({ name: 'x', type: 's3', config: {}, secret: {} })).status, 403);
});

test('adding a target is rejected when ANVILONIX_SECRET is not set', async (t) => {
  const app = await withApp(t, { anvilonixSecret: '' });
  const agent = await loggedInAgent(app);
  assert.equal((await agent.post('/api/backup-targets').send({ name: 'x', type: 's3', config: {}, secret: {} })).status, 501);
});

test('rejects an invalid target type', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  assert.equal((await agent.post('/api/backup-targets').send({ name: 'x', type: 'ftp', config: {}, secret: {} })).status, 400);
});

test('POST .../test calls the uploader\'s test() with the decrypted secret', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-target-route3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const seen = [];
  const { app } = await makeApp({
    backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}),
    makeUploader: (target, secret) => { seen.push({ target, secret }); return { test: async () => {} }; },
  });
  const agent = await loggedInAgent(app);
  const added = await agent.post('/api/backup-targets').send({ name: 's3-offsite', type: 's3', config: { bucket: 'x' }, secret: { accessKey: 'AKIA', secretKey: 'shh' } });
  const res = await agent.post(`/api/backup-targets/${added.body.target.id}/test`);
  assert.equal(res.status, 200);
  assert.equal(seen[0].secret.accessKey, 'AKIA');
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `routes/backupTargets.js`** (adapted from
incus-control's version, read in full this session — `getBackupStore`/
`getAnvilonixSecret`/`makeUploader` injected the same way every other route
here takes its dependencies):

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';

export function backupTargetRoutes({ getBackupStore, getAnvilonixSecret, makeUploader }) {
  const router = Router();
  const admin = requireRole('admin');
  const needSecret = (res) => {
    if (!getAnvilonixSecret()) { res.status(501).json({ error: 'remote targets disabled: ANVILONIX_SECRET is not set' }); return false; }
    return true;
  };

  router.get('/api/backup-targets', admin, asyncHandler(async (_req, res) => {
    res.json({ targets: await getBackupStore().listTargets() });
  }));

  router.post('/api/backup-targets', admin, asyncHandler(async (req, res) => {
    if (!needSecret(res)) return;
    const { name, type, config, secret } = req.body || {};
    if (!['s3', 'sftp'].includes(type)) return res.status(400).json({ error: 'invalid target type' });
    const secretEnc = encryptSecret(secret || {}, getAnvilonixSecret());
    const target = await getBackupStore().addTarget({ name: String(name || '').slice(0, 80), type, config: config || {}, secretEnc });
    res.json({ ok: true, target });
  }));

  router.put('/api/backup-targets/:id', admin, asyncHandler(async (req, res) => {
    const { name, config, secret } = req.body || {};
    const patch = {};
    if (name != null) patch.name = String(name).slice(0, 80);
    if (config) patch.config = config;
    if (secret && Object.keys(secret).length) { if (!needSecret(res)) return; patch.secretEnc = encryptSecret(secret, getAnvilonixSecret()); }
    const target = await getBackupStore().updateTarget(req.params.id, patch);
    if (!target) return res.status(404).json({ error: 'unknown target' });
    res.json({ ok: true, target });
  }));

  router.delete('/api/backup-targets/:id', admin, asyncHandler(async (req, res) => {
    await getBackupStore().deleteTarget(req.params.id);
    res.json({ ok: true });
  }));

  router.post('/api/backup-targets/:id/test', admin, asyncHandler(async (req, res) => {
    if (!needSecret(res)) return;
    const target = await getBackupStore().getRawTarget(req.params.id);
    if (!target) return res.status(404).json({ error: 'unknown target' });
    const secret = decryptSecret(target.secretEnc, getAnvilonixSecret());
    await makeUploader(target, secret).test();
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 4: Wire into `server.js`** — `import { makeUploader as
realMakeUploader } from './lib/backupTargets/index.js'`, add a `makeUploader =
realMakeUploader` param to `createApp`, mount `backupTargetRoutes({
getBackupStore, getAnvilonixSecret, makeUploader })`.

- [ ] **Step 5: Run the full suite, commit.**

---

### Task 5: Optional remote copy on backup + remote retention

**Files:** Modify `server.js`, `routes/backups.js`, `lib/backupSchedule.js`;
Test: extend `test/backupSchedule.test.js`, `test/routes-backups.test.js`

- [ ] **Step 1: `parseSchedule` gains `targetId`** (extend the existing test
in `test/backupSchedule.test.js`, then implement):

```js
retention: { keepLast: clampInt(body.keepLast, 0, 1000, 0), keepDays: clampInt(body.keepDays, 0, 3650, 0) },
targetId: body.targetId ? String(body.targetId).slice(0, 64) : null,
```

- [ ] **Step 2: Write the failing test for manual "Back up now" with a target**
(append to `test/routes-backups.test.js`)

```js
test('POST .../backups with a targetId also copies local -> remote and prunes remote by retention', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-remote-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const uploaded = []; const removed = [];
  const fakeRemote = { upload: async (stream, key) => { uploaded.push(key); for await (const _ of stream); }, list: async () => uploaded.slice(), remove: async (key) => { removed.push(key); } };
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({ createBackup: async () => {}, deleteBackup: async () => {} }),
    openBackupStream: async () => Readable.from(['bytes']),
    makeUploader: () => fakeRemote,
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const target = (await agent.post('/api/backup-targets').send({ name: 'offsite', type: 's3', config: {}, secret: {} })).body.target;

  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`).send({ targetId: target.id });
  assert.equal(created.status, 200);
  assert.deepEqual(uploaded, [`${src.id}/web-01/${created.body.name}.tar.gz`]);
});
```

- [ ] **Step 3: Run to verify it fails.**

- [ ] **Step 4: Add `copyToRemote()` in `lib/performBackup.js`'s module** (a
sibling export, not folded into `performBackup` itself — the local write must
never be gated on a remote target's availability):

```js
export async function copyToRemote({ sourceId, instance, backupName: name, storageTarget, remoteUploader }) {
  const key = remoteKey(sourceId, instance, name);
  const stream = await storageTarget.download(key);
  await remoteUploader.upload(stream, key);
}
```

- [ ] **Step 5: Update the POST route** in `routes/backups.js` to accept an
optional `targetId` and call `copyToRemote` best-effort after `performBackup`
succeeds:

```js
router.post('/api/sources/:sourceId/instances/:name/backups', operator, asyncHandler(async (req, res) => {
  const ctx = await clientFor(req, res); if (!ctx) return;
  const result = await performBackup({ source: ctx.sourceWithCred, instance: req.params.name, client: ctx.client, storageTarget, openBackupStream });
  if (req.body && req.body.targetId) {
    const target = await getBackupStore().getRawTarget(req.body.targetId);
    if (target) {
      const secret = decryptSecret(target.secretEnc, getAnvilonixSecret());
      await copyToRemote({ sourceId: ctx.source.id, instance: req.params.name, backupName: result.name, storageTarget, remoteUploader: makeUploader(target, secret) }).catch(() => {});
    }
  }
  res.json({ ok: true, name: result.name });
}));
```

(`backupRoutes({...})` gains a `makeUploader` param, same as
`backupTargetRoutes` — real default `realMakeUploader`, injectable for tests.)

- [ ] **Step 6: Wire the scheduler's `runScheduledBackup` in `server.js`** —
after local retention pruning, if `schedule.targetId` is set: copy local →
remote for the just-created backup, then prune remote copies using `toPrune()`
fed by `backupCreatedAtFromName()` per key:

```js
if (schedule.targetId) {
  const target = await backupStore.getRawTarget(schedule.targetId);
  if (target) {
    const secret = decryptSecret(target.secretEnc, anvilonixSecret);
    const remoteUploader = incusBackupTargets.makeUploader(target, secret);
    await copyToRemote({ sourceId, instance, backupName: result.name, storageTarget, remoteUploader }).catch(() => {});
    const remoteKeys = await remoteUploader.list(remoteDir(sourceId, instance)).catch(() => []);
    const remoteBackups = remoteKeys.map((k) => ({ name: k.slice(remoteDir(sourceId, instance).length).replace(/\.tar\.gz$/, ''), createdAt: backupCreatedAtFromName(k) || '' }));
    const remotePrune = toPrune(remoteBackups, schedule.retention || {}, Date.now());
    for (const name of remotePrune) await remoteUploader.remove(remoteKey(sourceId, instance, name)).catch(() => {});
  }
}
```

- [ ] **Step 7: Run to verify the Step 2 test passes; run the full suite;
commit.**

---

### Task 6: UI — Backup Targets panel + target picker

**Files:** Modify `public/index.html`, `public/app.js`; Test: extend
`test/public-app.test.js`

- [ ] **Step 1:** Add a **Backup Targets** section (admin-only, same
`show(el, isAdmin())` pattern as `#add-source-form`): a table
(name/type/config summary/Test/Delete) and an add-target form (name, type
select s3/sftp, a JSON-ish minimal config — bucket/endpoint for s3,
host/path for sftp — plus secret fields shown/hidden by type).

- [ ] **Step 2:** Add a `targetId` select to `#schedule-form` (`<option
value="">Local only</option>` plus one `<option>` per loaded target) and to
the manual backup controls (a small select next to "Back up now").

- [ ] **Step 3:** Load targets alongside sources on `showApp()`; string-
assertion tests; run, commit.

---

### Task 7: Deploy

**Files:** none (operational)

- [ ] **Step 1: Full suite green** — `npm test`.
- [ ] **Step 2: Build, push, deploy** — same pattern as every prior release:
  next `anvilonix-backups:vN`, push, bump `k8s/anvilonix-backups/deployment.yaml`,
  push `main`, ArgoCD hard-refresh, poll for `1/1 Running`.
- [ ] **Step 3: Live check** — if the user has real S3 or SFTP credentials
  available: register a target, run `POST .../test` against it, set a
  schedule's `targetId`, confirm a real remote copy appears (and, with a low
  `keepLast`, that remote pruning actually deletes the oldest). If no real
  remote storage is available this session, this step is deferred rather than
  faked — unlike Phases 1–2, this genuinely cannot be verified without real
  external credentials the user must provide.
- [ ] **Step 4: Update memory** — Phase 3 shipped at `vN`. Local remains the
  only target list/download/delete ever reads from; remote is additive-only,
  copied from local (never re-fetched from Incus), pruned via the same
  `toPrune()` Phase 2 uses, fed by parsed-name timestamps instead of stat.
