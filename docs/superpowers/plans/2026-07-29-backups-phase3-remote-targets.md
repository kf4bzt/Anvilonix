# Backups Phase 3 — Remote Targets (S3 + SFTP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Push each backup off-host to a configurable S3-compatible or SFTP target, with credentials encrypted at rest — completing the Backups & Retention sub-project.

**Architecture:** An encrypted credential box (`secretBox.js`, AES-256-GCM, key from `BACKUP_SECRET`) protects target secrets stored in `backupStore`. Uploaders (`minio` for S3, `ssh2-sftp-client` for SFTP) sit behind one `{ upload, list, remove, test }` interface built by `makeUploader(target, secret)`. Admin routes manage targets (secrets write-only). The Phase 2 scheduler's `runScheduledBackup` gains a post-backup push. The `makeUploader` seam is injected so no test touches a real S3/SSH endpoint.

**Tech Stack:** Node/Express ESM, `minio`, `ssh2-sftp-client`, `node --test` + `supertest`, vanilla `public/app.js` (string-assertion tests).

## Global Constraints

- **Live verification is out of band:** actual uploads to real S3/SFTP cannot be exercised from the dev box or CI. Tests cover encryption, store, dispatch, pure key logic, and routes (with an injected fake uploader). The first real upload is the operator's live check. Say so in the deploy notes.
- **Secrets are write-only:** the API never returns a target's credentials — list/get responses omit `secretEnc`; the UI shows "configured". Secrets are decrypted only in-process at upload/test time.
- `BACKUP_SECRET` comes from the env (K8s Secret). When it is **unset**, remote-target routes return **501** and the scheduler skips remote push — the app still runs and on-host backups still work (graceful degradation). The deployment references the secret with `optional: true` so a missing secret never breaks the pod.
- Credential encryption is AES-256-GCM; the 32-byte key is `sha256(BACKUP_SECRET)`. A wrong key or tampered ciphertext must fail closed (throw).
- Target management is **admin**-gated.
- Reuses Phase 1/2: `openBackupStream` (export stream), `backupStore`, the scheduler's `runScheduledBackup` closure, `toPrune`.
- Deploy target image: `192.168.1.156:5000/incus-control:v45`; manifest `k8s/incus-control/deployment.yaml`.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Add the client dependencies

**Files:**
- Modify: `incus-control/package.json`, `incus-control/package-lock.json`

- [ ] **Step 1: Install and lock**

```bash
cd /home/kf4bzt/homelab/incus-control
npm install minio ssh2-sftp-client
```

- [ ] **Step 2: Verify they resolve and the app still boots-check**

Run: `cd incus-control && node --check server.js && node -e "import('minio').then(()=>import('ssh2-sftp-client')).then(()=>console.log('deps ok'))"`
Expected: `deps ok`; both appear under `dependencies` in `package.json` and in `package-lock.json`.

- [ ] **Step 3: Commit**

```bash
git add incus-control/package.json incus-control/package-lock.json
git commit -m "chore(incus-control): add minio + ssh2-sftp-client for remote backup targets"
```

---

### Task 2: Encrypted credential box (`lib/secretBox.js`)

**Files:**
- Create: `incus-control/lib/secretBox.js`
- Test: `incus-control/test/secret-box.test.js`

**Interfaces:**
- Produces: `encryptSecret(obj, secret)` → `{ v, iv, tag, ct }`; `decryptSecret(box, secret)` → obj; `hasBackupSecret(secret)` → bool. Consumed by routes + scheduler (Task 5).

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret, hasBackupSecret } from '../lib/secretBox.js';

test('round-trips an object under the right key', () => {
  const box = encryptSecret({ accessKey: 'AK', secretKey: 'SK' }, 'passphrase');
  assert.equal(box.v, 1);
  assert.ok(box.iv && box.tag && box.ct);
  assert.deepEqual(decryptSecret(box, 'passphrase'), { accessKey: 'AK', secretKey: 'SK' });
});

test('a wrong key fails closed', () => {
  const box = encryptSecret({ a: 1 }, 'right');
  assert.throws(() => decryptSecret(box, 'wrong'));
});

test('a tampered ciphertext fails closed', () => {
  const box = encryptSecret({ a: 1 }, 'k');
  const bad = { ...box, ct: Buffer.from('zzzz').toString('base64') };
  assert.throws(() => decryptSecret(bad, 'k'));
});

test('encrypt without a secret throws (feature disabled)', () => {
  assert.equal(hasBackupSecret(''), false);
  assert.throws(() => encryptSecret({ a: 1 }, ''));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/secret-box.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `lib/secretBox.js`**

```js
import crypto from 'node:crypto';

function keyFrom(secret) {
  if (!secret) throw Object.assign(new Error('BACKUP_SECRET is not set'), { statusCode: 501, expose: true });
  return crypto.createHash('sha256').update(String(secret)).digest(); // 32 bytes
}

export function hasBackupSecret(secret) { return !!secret; }

export function encryptSecret(plaintext, secret) {
  const key = keyFrom(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(plaintext), 'utf8'), cipher.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

export function decryptSecret(box, secret) {
  const key = keyFrom(secret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  const pt = Buffer.concat([decipher.update(Buffer.from(box.ct, 'base64')), decipher.final()]);
  return JSON.parse(pt.toString('utf8'));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/secret-box.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/secretBox.js incus-control/test/secret-box.test.js
git commit -m "feat(incus-control): AES-256-GCM secret box for backup target credentials"
```

---

### Task 3: `backupStore` target methods

**Files:**
- Modify: `incus-control/lib/backupStore.js`
- Test: `incus-control/test/backup-store-targets.test.js`

**Interfaces:**
- Produces: `addTarget(record)`, `listTargets()` (omits `secretEnc`), `getTarget(id)` (full, incl `secretEnc`), `updateTarget(id, patch)` (omits `secretEnc` in return), `deleteTarget(id)`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupStore } from '../lib/backupStore.js';

async function tmpStore() { const dir = await mkdtemp(join(tmpdir(), 'bktgt-')); return createBackupStore(join(dir, 'backups.json')); }

test('addTarget returns without secretEnc; getTarget includes it', async () => {
  const s = await tmpStore();
  const saved = await s.addTarget({ name: 'minio', type: 's3', config: { bucket: 'b' }, secretEnc: { ct: 'x' } });
  assert.ok(saved.id);
  assert.equal(saved.secretEnc, undefined);       // never leaked
  const full = await s.getTarget(saved.id);
  assert.deepEqual(full.secretEnc, { ct: 'x' });   // internal use only
});

test('listTargets omits secrets; updateTarget merges; deleteTarget removes', async () => {
  const s = await tmpStore();
  const a = await s.addTarget({ name: 'a', type: 's3', config: {}, secretEnc: { ct: 'x' } });
  const list = await s.listTargets();
  assert.equal(list.length, 1);
  assert.equal(list[0].secretEnc, undefined);
  const up = await s.updateTarget(a.id, { name: 'renamed' });
  assert.equal(up.name, 'renamed');
  assert.equal(up.secretEnc, undefined);
  await s.deleteTarget(a.id);
  assert.deepEqual(await s.listTargets(), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/backup-store-targets.test.js`
Expected: FAIL — methods absent.

- [ ] **Step 3: Add target methods to `lib/backupStore.js`**

Add `import` is already present (`randomUUID`). In the default `read()` object, add `targets: {}`:

```js
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, schedules: {}, runs: [], targets: {} }; throw err; }
```

Add these methods to the returned object (before `flush`):

```js
    async addTarget(record) {
      const id = randomUUID();
      await mutate((data) => { data.targets ||= {}; data.targets[id] = { id, ...record }; return data.targets[id]; });
      const { secretEnc, ...safe } = { id, ...record };
      return safe;
    },
    async listTargets() {
      const d = await read();
      return Object.values(d.targets || {}).map(({ secretEnc, ...safe }) => safe);
    },
    async getTarget(id) { const d = await read(); return (d.targets || {})[id] || null; },
    async updateTarget(id, patch) {
      const updated = await mutate((data) => {
        if (!data.targets || !data.targets[id]) return null;
        data.targets[id] = { ...data.targets[id], ...patch, id };
        return data.targets[id];
      });
      if (!updated) return null;
      const { secretEnc, ...safe } = updated;
      return safe;
    },
    async deleteTarget(id) { return mutate((data) => { if (data.targets) delete data.targets[id]; return true; }); },
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/backup-store-targets.test.js && node --test test/backup-store.test.js`
Expected: PASS (existing store test still green).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/backupStore.js incus-control/test/backup-store-targets.test.js
git commit -m "feat(incus-control): backupStore target CRUD (secrets never leaked)"
```

---

### Task 4: Uploader factory + pure key helpers

**Files:**
- Create: `incus-control/lib/backupTargets/index.js`, `incus-control/lib/backupTargets/s3.js`, `incus-control/lib/backupTargets/sftp.js`
- Test: `incus-control/test/backup-targets.test.js`

**Interfaces:**
- Produces: `remoteDir(prefix, instance)`, `remoteKey(prefix, instance, backup)`, `makeUploader(target, secret)` → `{ upload, list, remove, test }`. Constructing an uploader must NOT open a connection (clients connect lazily / per-op), so this is unit-testable without a network.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteDir, remoteKey, makeUploader } from '../lib/backupTargets/index.js';

test('remoteDir/remoteKey build clean, prefixed paths', () => {
  assert.equal(remoteDir('backups/', 'web'), 'backups/web');
  assert.equal(remoteDir('', 'web'), 'web');
  assert.equal(remoteKey('backups', 'web', 'backup-1'), 'backups/web/backup-1.tar.gz');
  assert.equal(remoteKey('/p/', '/web/', 'b'), 'p/web/b.tar.gz');
});

test('makeUploader dispatches by type and exposes the interface', () => {
  const s3 = makeUploader({ type: 's3', config: { endpoint: 'h', bucket: 'b' } }, { accessKey: 'a', secretKey: 's' });
  for (const m of ['upload', 'list', 'remove', 'test']) assert.equal(typeof s3[m], 'function');
  const sftp = makeUploader({ type: 'sftp', config: { host: 'h', path: '/b' } }, { password: 'p' });
  for (const m of ['upload', 'list', 'remove', 'test']) assert.equal(typeof sftp[m], 'function');
});

test('makeUploader rejects an unknown type', () => {
  assert.throws(() => makeUploader({ type: 'ftp', config: {} }, {}));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/backup-targets.test.js`
Expected: FAIL — modules absent.

- [ ] **Step 3: Implement the factory + pure helpers (`lib/backupTargets/index.js`)**

```js
import { s3Uploader } from './s3.js';
import { sftpUploader } from './sftp.js';

const trim = (s) => String(s || '').replace(/^\/+|\/+$/g, '');

export function remoteDir(prefix, instance) {
  return [trim(prefix), trim(instance)].filter(Boolean).join('/');
}

export function remoteKey(prefix, instance, backup) {
  const dir = remoteDir(prefix, instance);
  return `${dir ? `${dir}/` : ''}${trim(backup)}.tar.gz`;
}

export function makeUploader(target, secret) {
  if (target.type === 's3') return s3Uploader(target.config || {}, secret || {});
  if (target.type === 'sftp') return sftpUploader(target.config || {}, secret || {});
  throw Object.assign(new Error('unknown target type'), { statusCode: 400, expose: true });
}
```

- [ ] **Step 4: Implement `lib/backupTargets/s3.js`**

```js
import { Client } from 'minio';

export function s3Uploader(config, secret) {
  const client = new Client({
    endPoint: config.endpoint,
    port: config.port ? Number(config.port) : undefined,
    useSSL: config.useSSL !== false,
    region: config.region || 'us-east-1',
    accessKey: secret.accessKey,
    secretKey: secret.secretKey,
  });
  const bucket = config.bucket;
  return {
    async upload(stream, key) { await client.putObject(bucket, key, stream); },
    async list(prefix) {
      return new Promise((resolve, reject) => {
        const keys = [];
        const s = client.listObjectsV2(bucket, prefix, true);
        s.on('data', (o) => { if (o.name) keys.push(o.name); });
        s.on('end', () => resolve(keys));
        s.on('error', reject);
      });
    },
    async remove(key) { await client.removeObject(bucket, key); },
    async test() { if (!(await client.bucketExists(bucket))) throw Object.assign(new Error('bucket not found'), { expose: true }); },
  };
}
```

- [ ] **Step 5: Implement `lib/backupTargets/sftp.js`**

```js
import { dirname } from 'node:path';
import SftpClient from 'ssh2-sftp-client';

export function sftpUploader(config, secret) {
  const base = String(config.path || '.').replace(/\/+$/, '');
  const connectOpts = {
    host: config.host,
    port: config.port ? Number(config.port) : 22,
    username: config.username,
    ...(secret.privateKey ? { privateKey: secret.privateKey } : { password: secret.password }),
  };
  async function withClient(fn) {
    const c = new SftpClient();
    await c.connect(connectOpts);
    try { return await fn(c); } finally { c.end(); }
  }
  return {
    async upload(stream, key) {
      await withClient(async (c) => { const full = `${base}/${key}`; await c.mkdir(dirname(full), true).catch(() => {}); await c.put(stream, full); });
    },
    async list(prefix) {
      return withClient(async (c) => {
        const dir = `${base}/${prefix}`.replace(/\/+$/, '');
        const items = await c.list(dir).catch(() => []);
        return items.map((i) => `${String(prefix).replace(/\/+$/, '')}/${i.name}`);
      });
    },
    async remove(key) { await withClient((c) => c.delete(`${base}/${key}`)); },
    async test() { await withClient((c) => c.list(base)); },
  };
}
```

- [ ] **Step 6: Run test to verify it passes**

Run: `cd incus-control && node --test test/backup-targets.test.js`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add incus-control/lib/backupTargets/ incus-control/test/backup-targets.test.js
git commit -m "feat(incus-control): S3 + SFTP uploaders behind one interface + pure key helpers"
```

---

### Task 5: Target routes + wiring + scheduler remote push

**Files:**
- Create: `incus-control/routes/backupTargets.js`
- Modify: `incus-control/server.js` (params `backupSecret`, `makeUploader`; mount; extend `runScheduledBackup`)
- Modify: `incus-control/test/_agent.js` (thread `backupSecret`, `makeUploader`)
- Test: `incus-control/test/backup-targets-api.test.js`

**Interfaces:**
- Consumes: `getBackupStore`, `getBackupSecret`, injected `makeUploader`.
- Produces: `GET/POST /api/backup-targets`, `PUT/DELETE /api/backup-targets/:id`, `POST /api/backup-targets/:id/test`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function app(tested = []) {
  return makeApp({
    users: [{ username: 'op', role: 'operator' }],
    backupSecret: 'test-secret',
    makeUploader: () => ({ test: async () => { tested.push(true); } }),
  });
}

test('admin CRUD works and secrets are never returned', async () => {
  const { app: a } = await app();
  const admin = await loggedInAgent(a);
  const created = await admin.post('/api/backup-targets').send({ name: 'minio', type: 's3', config: { endpoint: 'h', bucket: 'b' }, secret: { accessKey: 'AK', secretKey: 'SK' } });
  assert.equal(created.status, 200);
  assert.ok(created.body.target.id);
  assert.equal(created.body.target.secretEnc, undefined);
  const list = await admin.get('/api/backup-targets');
  assert.equal(list.body.targets.length, 1);
  assert.equal(JSON.stringify(list.body).includes('AK'), false); // secret never leaves
  assert.equal(JSON.stringify(list.body).includes('SK'), false);
});

test('test-connection uses the uploader; non-admin is 403', async () => {
  const tested = [];
  const { app: a } = await app(tested);
  const admin = await loggedInAgent(a);
  const t = await admin.post('/api/backup-targets').send({ name: 'm', type: 's3', config: {}, secret: { accessKey: 'a', secretKey: 'b' } });
  const res = await admin.post(`/api/backup-targets/${t.body.target.id}/test`);
  assert.equal(res.status, 200);
  assert.equal(tested.length, 1);
  const op = await loggedInAgent(a, 'pw', 'op');
  assert.equal((await op.get('/api/backup-targets')).status, 403);
});

test('without BACKUP_SECRET, creating a target is 501', async () => {
  const { app: a } = await makeApp({ backupSecret: '' });
  const admin = await loggedInAgent(a);
  const res = await admin.post('/api/backup-targets').send({ name: 'x', type: 's3', config: {}, secret: { a: 1 } });
  assert.equal(res.status, 501);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/backup-targets-api.test.js`
Expected: FAIL — routes/wiring absent.

- [ ] **Step 3: Implement `routes/backupTargets.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';

export function backupTargetRoutes({ getBackupStore, getBackupSecret, makeUploader }) {
  const router = Router();
  const admin = requireRole('admin');
  const needSecret = (res) => {
    if (!getBackupSecret()) { res.status(501).json({ error: 'remote backups disabled: BACKUP_SECRET is not set' }); return false; }
    return true;
  };

  router.get('/api/backup-targets', admin, asyncHandler(async (_req, res) => {
    res.json({ targets: await getBackupStore().listTargets() });
  }));

  router.post('/api/backup-targets', admin, asyncHandler(async (req, res) => {
    if (!needSecret(res)) return;
    const { name, type, config, secret } = req.body || {};
    if (!['s3', 'sftp'].includes(type)) return res.status(400).json({ error: 'invalid target type' });
    const secretEnc = encryptSecret(secret || {}, getBackupSecret());
    const target = await getBackupStore().addTarget({ name: String(name || '').slice(0, 80), type, config: config || {}, secretEnc });
    res.json({ ok: true, target });
  }));

  router.put('/api/backup-targets/:id', admin, asyncHandler(async (req, res) => {
    const { name, config, secret } = req.body || {};
    const patch = {};
    if (name != null) patch.name = String(name).slice(0, 80);
    if (config) patch.config = config;
    if (secret && Object.keys(secret).length) { if (!needSecret(res)) return; patch.secretEnc = encryptSecret(secret, getBackupSecret()); }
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
    const target = await getBackupStore().getTarget(req.params.id);
    if (!target) return res.status(404).json({ error: 'unknown target' });
    const secret = decryptSecret(target.secretEnc, getBackupSecret());
    await makeUploader(target, secret).test();
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 4: Wire `server.js`**

Add imports:

```js
import { backupTargetRoutes } from './routes/backupTargets.js';
import { makeUploader as realMakeUploader, remoteKey, remoteDir } from './lib/backupTargets/index.js';
import { decryptSecret } from './lib/secretBox.js';
```

Add params to `createApp` (default `backupSecret` from env; `makeUploader` defaults to the real factory):

```js
export function createApp({ configPath, usersPath, serversPath, recoveryMetadataPath, operationalDataPath, backupDataPath, backupSecret = process.env.BACKUP_SECRET || '', clientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, makeUploader = realMakeUploader } = {}) {
```

Extend `runScheduledBackup` (after the local prune loop, before `return`):

```js
    if (schedule.targetId && backupSecret) {
      const target = await backupStore.getTarget(schedule.targetId);
      if (target) {
        const secret = decryptSecret(target.secretEnc, backupSecret);
        const uploader = makeUploader(target, secret);
        const stream = await resolvedOpenBackupStream({ server, instance, backup: spec.name });
        await uploader.upload(stream, remoteKey(target.config && target.config.prefix, instance, spec.name));
        const keepLast = (schedule.retention && schedule.retention.keepLast) || 0;
        if (keepLast) {
          try {
            const dir = remoteDir(target.config && target.config.prefix, instance);
            const keys = await uploader.list(`${dir}/`).catch(() => []);
            for (const k of [...keys].sort().reverse().slice(keepLast)) await uploader.remove(k).catch(() => {});
          } catch { /* remote prune is best-effort */ }
        }
      }
    }
```

Mount the routes near the other backup routes:

```js
  app.use(backupTargetRoutes({ getBackupStore: () => backupStore, getBackupSecret: () => backupSecret, makeUploader }));
```

- [ ] **Step 5: Thread through `_agent.js`**

Add `backupSecret` and `makeUploader` to `makeApp`'s params and pass them into `createApp({ ... })`:

```js
export async function makeApp({ users = [], clientFactory = () => ({}), fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader } = {}) {
```
and include `backupSecret, makeUploader` in the `createApp` call.

- [ ] **Step 6: Run test + syntax**

Run: `cd incus-control && node --test test/backup-targets-api.test.js && node --check server.js routes/backupTargets.js`
Expected: PASS, no syntax errors.

- [ ] **Step 7: Commit**

```bash
git add incus-control/routes/backupTargets.js incus-control/server.js incus-control/test/_agent.js incus-control/test/backup-targets-api.test.js
git commit -m "feat(incus-control): backup target routes + scheduler remote push"
```

---

### Task 6: Front-end — Backup Targets admin UI + schedule target picker

**Files:**
- Modify: `incus-control/public/index.html` (`#backup-targets-dialog`, target `<select>` on the schedule form)
- Modify: `incus-control/public/app.js` (targets CRUD/test, populate picker, save `targetId`)
- Modify: `incus-control/public/styles.css` (reuse; minor)
- Test: `incus-control/test/backups-ui.test.js` (extend)

**Interfaces:**
- Consumes: Task 5 routes; existing helpers.
- Produces: `openBackupTargets()`, `saveBackupTarget()`, `testBackupTarget(id)` in `app.js`; dialog id `backup-targets-dialog`; picker id `bk-sched-target`.

- [ ] **Step 1: Write the failing test (append to `test/backups-ui.test.js`)**

```js
test('backup targets admin UI and schedule target picker exist', () => {
  assert.match(html, /id="backup-targets-dialog"/);
  assert.match(html, /id="bk-sched-target"/);         // picker on the schedule form
  assert.match(html, /id="bt-type"/);                 // S3/SFTP type select
  assert.match(js, /function openBackupTargets/);
  assert.match(js, /function saveBackupTarget/);
  assert.match(js, /\/api\/backup-targets/);
  assert.match(js, /\/test`/);                         // test-connection call
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/backups-ui.test.js`
Expected: FAIL — ids/functions absent.

- [ ] **Step 3: Add the target `<select>` to the schedule form in `#backups-dialog`**

In `index.html`, inside the second `.snap-row` of `.bk-schedule` (with keep-last/keep-days), add before the Save button:

```html
        <label>Target <select id="bk-sched-target"><option value="">On-host only</option></select></label>
        <button type="button" id="bk-manage-targets" class="op-only">Manage targets…</button>
```

- [ ] **Step 4: Add the targets dialog to `index.html`** (adjacent to `#backups-dialog`)

```html
<dialog id="backup-targets-dialog">
  <div class="images-head">
    <h2>Backup targets</h2>
    <span class="spacer"></span>
    <button type="button" id="bt-close">Close</button>
  </div>
  <p class="muted">Remote destinations for scheduled backups. Credentials are encrypted at rest and never shown again.</p>
  <div id="bt-list"><p class="events-empty">Loading…</p></div>
  <form id="bt-add" class="bt-form">
    <h3>Add target</h3>
    <div class="snap-row">
      <label>Name <input id="bt-name" /></label>
      <label>Type <select id="bt-type"><option value="s3">S3-compatible</option><option value="sftp">SFTP</option></select></label>
    </div>
    <div class="snap-row" data-bt="s3">
      <label>Endpoint <input id="bt-s3-endpoint" placeholder="minio.local" /></label>
      <label>Port <input id="bt-s3-port" type="number" placeholder="9000" /></label>
      <label>SSL <input id="bt-s3-ssl" type="checkbox" checked /></label>
      <label>Bucket <input id="bt-s3-bucket" /></label>
      <label>Prefix <input id="bt-s3-prefix" placeholder="backups" /></label>
      <label>Access key <input id="bt-s3-access" autocomplete="off" /></label>
      <label>Secret key <input id="bt-s3-secret" type="password" autocomplete="off" /></label>
    </div>
    <div class="snap-row hidden" data-bt="sftp">
      <label>Host <input id="bt-sftp-host" /></label>
      <label>Port <input id="bt-sftp-port" type="number" placeholder="22" /></label>
      <label>Path <input id="bt-sftp-path" placeholder="/backups" /></label>
      <label>Username <input id="bt-sftp-user" /></label>
      <label>Password <input id="bt-sftp-pass" type="password" autocomplete="off" /></label>
    </div>
    <div class="snap-row"><button type="submit">Add target</button><span id="bt-status" class="muted"></span></div>
  </form>
</dialog>
```

- [ ] **Step 5: Add the JS to `app.js`**

Populate the picker when the schedule loads — in `loadBackupSchedule`, after reading `schedule`, add a call `await loadTargetOptions(s.targetId);`. Add:

```js
async function loadTargetOptions(selectedId) {
  const sel = $('#bk-sched-target');
  if (!sel || document.body.dataset.role !== 'admin') return;
  try {
    const { targets } = await api('GET', '/api/backup-targets');
    sel.innerHTML = '<option value="">On-host only</option>' + targets.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)} (${escapeHtml(t.type)})</option>`).join('');
    if (selectedId) sel.value = selectedId;
  } catch { /* non-admin or disabled: leave the default option */ }
}

function openBackupTargets() { $('#backup-targets-dialog').showModal(); loadBackupTargets(); }

async function loadBackupTargets() {
  const list = $('#bt-list');
  list.innerHTML = '<p class="events-empty">Loading…</p>';
  try {
    const { targets } = await api('GET', '/api/backup-targets');
    list.innerHTML = targets.length ? targets.map((t) => `<div class="snap-row"><strong>${escapeHtml(t.name)}</strong><small class="muted">${escapeHtml(t.type)}</small><span><button class="ghost compact" data-bt-test="${escapeHtml(t.id)}" type="button">Test</button><button class="ghost compact danger" data-bt-del="${escapeHtml(t.id)}" type="button">Delete</button></span></div>`).join('') : '<p class="events-empty">No targets yet.</p>';
    list.querySelectorAll('[data-bt-test]').forEach((b) => b.addEventListener('click', () => testBackupTarget(b.dataset.btTest)));
    list.querySelectorAll('[data-bt-del]').forEach((b) => b.addEventListener('click', () => deleteBackupTarget(b.dataset.btDel)));
  } catch (e) { list.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`; }
}

async function saveBackupTarget(e) {
  e.preventDefault();
  const type = $('#bt-type').value;
  const body = type === 's3'
    ? { name: $('#bt-name').value, type, config: { endpoint: $('#bt-s3-endpoint').value, port: Number($('#bt-s3-port').value) || undefined, useSSL: $('#bt-s3-ssl').checked, bucket: $('#bt-s3-bucket').value, prefix: $('#bt-s3-prefix').value }, secret: { accessKey: $('#bt-s3-access').value, secretKey: $('#bt-s3-secret').value } }
    : { name: $('#bt-name').value, type, config: { host: $('#bt-sftp-host').value, port: Number($('#bt-sftp-port').value) || undefined, path: $('#bt-sftp-path').value, username: $('#bt-sftp-user').value }, secret: { password: $('#bt-sftp-pass').value } };
  try { await api('POST', '/api/backup-targets', body); toast('Target added', 'success'); $('#bt-add').reset(); await loadBackupTargets(); }
  catch (err) { toast(err.message, 'error'); }
}

async function testBackupTarget(id) {
  try { await api('POST', `/api/backup-targets/${encodeURIComponent(id)}/test`); toast('Connection OK', 'success'); }
  catch (e) { toast(`Test failed: ${e.message}`, 'error'); }
}

async function deleteBackupTarget(id) {
  if (!confirm('Delete this target?')) return;
  try { await api('DELETE', `/api/backup-targets/${encodeURIComponent(id)}`); toast('Target deleted', 'success'); await loadBackupTargets(); }
  catch (e) { toast(e.message, 'error'); }
}
```

Include `targetId` when saving the schedule — in `saveBackupSchedule`'s `body`, add:

```js
    targetId: $('#bk-sched-target') ? ($('#bk-sched-target').value || null) : null,
```

Wire the static controls (near the other `#bk-*` wiring):

```js
$('#bt-close')?.addEventListener('click', () => $('#backup-targets-dialog').close());
$('#bt-add')?.addEventListener('submit', saveBackupTarget);
$('#bk-manage-targets')?.addEventListener('click', openBackupTargets);
$('#bt-type')?.addEventListener('change', () => {
  const t = $('#bt-type').value;
  document.querySelectorAll('#bt-add [data-bt]').forEach((el) => el.classList.toggle('hidden', el.dataset.bt !== t));
});
```

- [ ] **Step 6: Run test + syntax**

Run: `cd incus-control && node --test test/backups-ui.test.js && node --check public/app.js`
Expected: PASS, no syntax errors.

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/backups-ui.test.js
git commit -m "feat(incus-control): backup targets admin UI + schedule target picker"
```

---

### Task 7: `BACKUP_SECRET` wiring, verification, deploy `:v45`

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Full suite + syntax**

Run: `cd incus-control && node --test && node --check public/app.js server.js`
Expected: all pass; no syntax errors.

- [ ] **Step 2: Add the `BACKUP_SECRET` env (optional secret) to the deployment**

In `k8s/incus-control/deployment.yaml`, add under `env:` after the `SESSION_SECRET` block:

```yaml
        - name: BACKUP_SECRET
          valueFrom:
            secretKeyRef:
              name: incus-control-backup
              key: backupSecret
              optional: true
```
`optional: true` keeps the pod healthy even before the secret exists (remote targets stay disabled until it does).

- [ ] **Step 3: Build + push image**

```bash
cd /home/kf4bzt/homelab
podman build -t 192.168.1.156:5000/incus-control:v45 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v45
```
Expected: `v45` present in the registry tags list.

- [ ] **Step 4: Merge branch to main**

Use superpowers:finishing-a-development-branch (Option 1: merge locally), verifying tests on the merged result.

- [ ] **Step 5: Bump manifest + push**

`:v44` → `:v45` in `k8s/incus-control/deployment.yaml`; commit and push main.

- [ ] **Step 6: Document enabling remote targets (deploy notes to the user)**

Provide the operator step to create the secret (run themselves, cluster-side):

```bash
kubectl -n incus-control create secret generic incus-control-backup \
  --from-literal=backupSecret="$(openssl rand -hex 32)"
kubectl -n incus-control rollout restart deploy/incus-control
```
Until this secret exists, target routes return 501 and scheduled backups stay on-host.

- [ ] **Step 7: Update memory**

Record Backups Phase 3 (`:v45`) in `project_incus_control_panel.md` + the MEMORY.md hook; note the Backups & Retention sub-project is COMPLETE, that remote uploads are NOT live-verified (first real upload is the operator's check), and that `BACKUP_SECRET` gates the feature.

---

## Self-Review

**Spec coverage (Phase 3 scope):** encrypted credential store (Task 2), target persistence (Task 3), S3+SFTP uploaders behind one interface (Task 4), admin routes + test-connection + scheduler push (Task 5), admin UI + picker (Task 6), `BACKUP_SECRET` wiring + deploy (Task 7). ✅

**Placeholder scan:** every code step carries complete code; deps are added via a real command (Task 1). No TBD/TODO. ✅

**Type consistency:** `encryptSecret/decryptSecret(box, secret)` defined Task 2, used in routes + scheduler (Task 5). Store `addTarget/listTargets/getTarget/updateTarget/deleteTarget` defined Task 3, consumed by routes (Task 5) with matching shapes (`getTarget` returns `secretEnc`; the rest omit it). `makeUploader(target, secret)→{upload,list,remove,test}` and `remoteKey/remoteDir(prefix,instance[,backup])` defined Task 4, consumed by routes' test-connection and the scheduler push (Task 5), and injected as a fake in tests. `backupSecret` + `makeUploader` createApp params (Task 5) threaded through `_agent.js`. Schedule `targetId` (from Phase 2 `parseSchedule`) is read by the scheduler push and written by the UI picker (Task 6). ✅

**Live-verification boundary:** flagged in Global Constraints and the deploy notes — S3/SFTP network paths are exercised only by the operator's first real run; everything unit/route-tested uses fakes. ✅
