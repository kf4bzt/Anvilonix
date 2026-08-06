# Ceph Storage Overview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give `incus-control` a Ceph health-data foundation — a pinned-TLS client for Ceph's mgr restful module, optional per-server Ceph connection fields, a normalized health endpoint, and a read-only Ceph cluster health panel inside the existing Storage resource tab.

**Architecture:** `lib/cephTransport.js` (fingerprint-pinned HTTPS + Basic-auth API key, mirroring `lib/incusTransport.js`) and `lib/cephClient.js` (three thin `GET` methods, mirroring `lib/incusClient.js`'s injected-transport pattern) form the low-level Ceph access layer. `lib/serverStore.js` gains four optional fields (`cephUrl`, `cephFingerprint`, `cephApiUser`, `cephApiKey`), settable only via `update()`. A new `routes/ceph.js` exposes `GET /api/servers/:serverId/ceph/health`, normalizing the three raw Ceph calls into one shape the frontend consumes. The frontend gets a new admin-only "Configure Ceph" dialog (wiring the already-existing, currently-unused `PUT /api/servers/:id` route) and a new health panel rendered inside the Storage center (`loadResourceCenter('storage')`).

**Tech Stack:** Node.js/Express (ESM, no build step), `node:test` + `supertest` for backend tests, vanilla DOM JS in `public/app.js` (no framework, no frontend test harness — this codebase verifies frontend behavior via `test/static.test.js` markup-string assertions plus live/manual verification, not jsdom).

## Global Constraints

- Ceph deployment model: one Ceph cluster per registered Incus server entry (co-located with that server's nodes), not a single global Ceph cluster.
- Data source: Ceph mgr **restful module**, API-key auth (HTTP Basic, `cephApiUser`:`cephApiKey`), not the session-based dashboard module.
- TLS: fingerprint-pinning, identical model to the existing Incus transport — no CA requirement, `rejectUnauthorized: false` plus manual SHA-256 peer-cert comparison.
- Ceph fields are configured via `PUT /api/servers/:id` on an *already-registered* server, not at server-creation time. All four fields (`cephUrl`, `cephFingerprint`, `cephApiUser`, `cephApiKey`) must be provided together on any PUT that touches Ceph config — never partially.
- `cephApiKey` is never returned to the client by any route. `routes/servers.js`'s `strip()` returns `cephUrl`, `cephFingerprint`, `cephApiUser`, and a derived boolean `cephConfigured` only.
- The health endpoint (`GET /api/servers/:serverId/ceph/health`) is open to any authenticated role — no `requireRole` gate — matching the existing `/health` endpoint's convention.
- Exact Ceph restful-module endpoint paths/response shapes (`/health`, `/osd`, `/pool`) and the health-summary normalization are best-effort, since no live Ceph cluster exists to verify against yet. This is an explicitly accepted, documented limitation — isolated to `lib/cephClient.js` (paths) and `routes/ceph.js`'s `normalizeCephHealth` (field shapes) for easy correction once Ceph is deployed. Not a blocker for this plan.
- UI placement: the Ceph health panel renders inside the *existing* Storage resource center (`loadResourceCenter('storage')`), not a new top-level nav item.
- No new dependencies; no build step; ESM `import`/`export` throughout.

---

### Task 1: Ceph transport + client (low-level access layer)

**Files:**
- Create: `lib/cephTransport.js`
- Create: `lib/cephClient.js`
- Test: `test/cephClient.test.js`

**Interfaces:**
- Consumes: `normalizeFingerprint(fp)` from `lib/incusTransport.js` (already exists, exported).
- Produces: `createCephHttpsTransport({ url, fingerprint, apiUser, apiKey })` → a `request({ method, path }) => Promise<{ statusCode, json }>` function (Task 2 consumes this). `createCephClient({ request })` → `{ getHealth(), getOsdStatus(), getPools() }`, each returning the raw parsed JSON body of `GET /health`, `GET /osd`, `GET /pool` respectively (Task 4 consumes this).

- [ ] **Step 1: Write the failing test**

Create `test/cephClient.test.js`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCephClient } from '../lib/cephClient.js';

// A scripted transport: maps `${method} ${path}` to a canned { statusCode, json },
// mirroring test/incusClient.test.js's fakeTransport pattern.
function fakeTransport(routes) {
  const calls = [];
  const request = async ({ method, path }) => {
    calls.push({ method, path });
    const key = `${method} ${path}`;
    if (!(key in routes)) throw new Error(`unexpected call ${key}`);
    return routes[key];
  };
  return { request, calls };
}

test('getHealth calls GET /health and returns the parsed body', async () => {
  const { request, calls } = fakeTransport({
    'GET /health': { statusCode: 200, json: { status: 'HEALTH_OK', checks: {} } },
  });
  const client = createCephClient({ request });
  assert.deepEqual(await client.getHealth(), { status: 'HEALTH_OK', checks: {} });
  assert.deepEqual(calls[0], { method: 'GET', path: '/health' });
});

test('getOsdStatus calls GET /osd and returns the parsed body', async () => {
  const { request } = fakeTransport({
    'GET /osd': { statusCode: 200, json: [{ id: 0, up: true, in: true }] },
  });
  const client = createCephClient({ request });
  assert.deepEqual(await client.getOsdStatus(), [{ id: 0, up: true, in: true }]);
});

test('getPools calls GET /pool and returns the parsed body', async () => {
  const { request } = fakeTransport({
    'GET /pool': { statusCode: 200, json: [{ pool_name: 'rbd', pg_num: 32 }] },
  });
  const client = createCephClient({ request });
  assert.deepEqual(await client.getPools(), [{ pool_name: 'rbd', pg_num: 32 }]);
});

test('a 4xx/5xx response rejects with statusCode set', async () => {
  const { request } = fakeTransport({
    'GET /health': { statusCode: 401, json: { detail: 'Unauthorized' } },
  });
  const client = createCephClient({ request });
  await assert.rejects(() => client.getHealth(), (e) => e.statusCode === 401 && /Unauthorized/.test(e.message));
});

test('a 4xx/5xx response with no JSON detail still rejects with a usable message', async () => {
  const { request } = fakeTransport({
    'GET /osd': { statusCode: 502, json: {} },
  });
  const client = createCephClient({ request });
  await assert.rejects(() => client.getOsdStatus(), (e) => e.statusCode === 502 && /ceph error 502/.test(e.message));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/cephClient.test.js`
Expected: FAIL — `Cannot find module '../lib/cephClient.js'`

- [ ] **Step 3: Write the transport**

Create `lib/cephTransport.js`:

```javascript
import https from 'node:https';
import { URL } from 'node:url';
import { normalizeFingerprint } from './incusTransport.js';

// Ceph mgr restful-module transport: fingerprint-pinned TLS (same model as
// lib/incusTransport.js, since the restful module's default cert is
// self-signed too), authenticated via HTTP Basic using an API key created
// with `ceph restful create-key <user>` — no client cert needed, unlike Incus.
export function createCephHttpsTransport({ url, fingerprint, apiUser, apiKey }) {
  const base = new URL(url);
  const want = normalizeFingerprint(fingerprint);
  const auth = Buffer.from(`${apiUser}:${apiKey}`).toString('base64');
  return function request({ method, path }) {
    return new Promise((resolve, reject) => {
      const req = https.request({
        protocol: base.protocol,
        hostname: base.hostname,
        port: base.port || 8003,
        path,
        method,
        rejectUnauthorized: false, // self-signed; pinned below
        agent: false, // fresh connection per request, matches incusTransport.js's fingerprint-read requirement
        headers: {
          authorization: `Basic ${auth}`,
          accept: 'application/json',
        },
      }, (res) => {
        const peer = res.socket.getPeerCertificate();
        const got = normalizeFingerprint(peer && peer.fingerprint256);
        if (!want || got !== want) {
          res.destroy();
          const e = new Error('Ceph endpoint certificate fingerprint mismatch — check the pinned fingerprint for this server');
          e.statusCode = 502; e.expose = true;
          return reject(e);
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json;
          try { json = raw ? JSON.parse(raw) : {}; } catch { json = {}; }
          resolve({ statusCode: res.statusCode, json });
        });
      });
      req.on('error', (err) => {
        err.statusCode = 502; err.expose = true;
        err.message = `cannot reach Ceph endpoint: ${err.message}`;
        reject(err);
      });
      req.end();
    });
  };
}
```

- [ ] **Step 4: Write the client**

Create `lib/cephClient.js`:

```javascript
// Interprets the Ceph mgr restful-module's plain-JSON responses over an
// injected transport. Unlike Incus, there's no sync/async envelope — a
// 2xx response body IS the result.
//
// The three endpoint paths below (/health, /osd, /pool) are the restful
// module's documented resource endpoints for cluster health, OSD status,
// and pool listing. This is best-effort: no live Ceph cluster exists yet
// to verify the exact paths/response shapes against, so this is the one
// place to correct if they turn out wrong once Ceph is actually deployed.
export function createCephClient({ request }) {
  async function call(path) {
    const { statusCode, json } = await request({ method: 'GET', path });
    if (statusCode >= 400) {
      const e = new Error((json && json.detail) || `ceph error ${statusCode}`);
      e.statusCode = statusCode;
      e.expose = true;
      throw e;
    }
    return json;
  }
  return {
    getHealth: () => call('/health'),
    getOsdStatus: () => call('/osd'),
    getPools: () => call('/pool'),
  };
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd incus-control && node --test test/cephClient.test.js`
Expected: PASS, 5/5 tests

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add lib/cephTransport.js lib/cephClient.js test/cephClient.test.js
git commit -m "feat(incus-control): add fingerprint-pinned Ceph mgr restful client"
```

---

### Task 2: Per-server Ceph fields in `serverStore.js` + a factory to build a client for a server

**Files:**
- Modify: `lib/serverStore.js:27-34` (the `update` method)
- Create: `lib/cephClientFactory.js`
- Test: `test/serverStore.test.js`, `test/cephClientFactory.test.js`

**Interfaces:**
- Consumes: `createCephHttpsTransport` from `lib/cephTransport.js`, `createCephClient` from `lib/cephClient.js` (Task 1).
- Produces: `serverStore.update(id, patch)` now also accepts `cephUrl`/`cephFingerprint`/`cephApiUser`/`cephApiKey` keys (stored as trimmed strings, same as existing fields). `makeCephClientFactory()` → a function `cephClientFor(server) => cephClient` (Task 4 consumes this).

- [ ] **Step 1: Write the failing tests**

In `test/serverStore.test.js`, add a new test after the existing `'add/list/get/update/remove round-trip'` test:

```javascript
test('update accepts the optional Ceph fields alongside the existing ones', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'srv-'));
  const store = createServerStore(join(dir, 'servers.json'));
  const s = await store.add({ name: 'primary', apiUrl: 'https://10.0.0.5:8443', fingerprint: 'ab:cd', createdBy: 'admin' });
  await store.update(s.id, {
    cephUrl: 'https://10.0.0.5:8003',
    cephFingerprint: 'ff:ee',
    cephApiUser: 'admin',
    cephApiKey: 'secret-key',
  });
  const updated = await store.get(s.id);
  assert.equal(updated.cephUrl, 'https://10.0.0.5:8003');
  assert.equal(updated.cephFingerprint, 'ff:ee');
  assert.equal(updated.cephApiUser, 'admin');
  assert.equal(updated.cephApiKey, 'secret-key');
});
```

Create `test/cephClientFactory.test.js`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCephClientFactory } from '../lib/cephClientFactory.js';

test('cephClientFor builds a client whose getHealth/getOsdStatus/getPools are callable', async () => {
  const cephClientFor = makeCephClientFactory();
  const client = cephClientFor({
    cephUrl: 'https://127.0.0.1:1', // unreachable on purpose — this test only checks shape, not connectivity
    cephFingerprint: 'aa',
    cephApiUser: 'admin',
    cephApiKey: 'key',
  });
  assert.equal(typeof client.getHealth, 'function');
  assert.equal(typeof client.getOsdStatus, 'function');
  assert.equal(typeof client.getPools, 'function');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/serverStore.test.js test/cephClientFactory.test.js`
Expected: FAIL — the new `serverStore` test fails because `update` silently drops unknown keys (asserts `undefined` where a value is expected); the `cephClientFactory` test fails with `Cannot find module '../lib/cephClientFactory.js'`.

- [ ] **Step 3: Extend `serverStore.js`'s `update`**

In `lib/serverStore.js`, the current `update` method (lines 27-34) reads:

```javascript
    async update(id, patch) {
      const list = await read();
      const s = list.find((x) => x.id === id);
      if (!s) return undefined;
      for (const k of ['name', 'apiUrl', 'fingerprint']) if (k in patch) s[k] = String(patch[k]).trim();
      await write(list);
      return s;
    },
```

Replace with:

```javascript
    async update(id, patch) {
      const list = await read();
      const s = list.find((x) => x.id === id);
      if (!s) return undefined;
      for (const k of ['name', 'apiUrl', 'fingerprint', 'cephUrl', 'cephFingerprint', 'cephApiUser', 'cephApiKey']) {
        if (k in patch) s[k] = String(patch[k]).trim();
      }
      await write(list);
      return s;
    },
```

- [ ] **Step 4: Write the client factory**

Create `lib/cephClientFactory.js`:

```javascript
import { createCephHttpsTransport } from './cephTransport.js';
import { createCephClient } from './cephClient.js';

// Builds a Ceph client for a given server registry entry. Unlike Incus's
// makeClientFactory, there's no shared credential file to load — each
// server carries its own Ceph URL/fingerprint/API user/key directly.
export function makeCephClientFactory() {
  return function cephClientFor(server) {
    const request = createCephHttpsTransport({
      url: server.cephUrl,
      fingerprint: server.cephFingerprint,
      apiUser: server.cephApiUser,
      apiKey: server.cephApiKey,
    });
    return createCephClient({ request });
  };
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd incus-control && node --test test/serverStore.test.js test/cephClientFactory.test.js`
Expected: PASS, 2/2 new tests (plus the pre-existing serverStore round-trip test still passing).

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add lib/serverStore.js lib/cephClientFactory.js test/serverStore.test.js test/cephClientFactory.test.js
git commit -m "feat(incus-control): serverStore accepts optional Ceph fields; add cephClientFactory"
```

---

### Task 3: `routes/servers.js` — validate and expose the Ceph fields (never the API key)

**Files:**
- Modify: `routes/servers.js` (the `strip` function and `validatePatch`)
- Test: `test/servers-api.test.js`

**Interfaces:**
- Consumes: `serverStore.update` accepting the four Ceph keys (Task 2).
- Produces: `GET/POST/PUT /api/servers*` responses now include `cephUrl`, `cephFingerprint`, `cephApiUser`, `cephConfigured` (boolean) — never `cephApiKey`. `PUT /api/servers/:id` rejects a patch that includes SOME but not all four Ceph fields.

- [ ] **Step 1: Write the failing tests**

In `test/servers-api.test.js`, add after the existing `'non-admin can list but cannot manage servers'` test:

```javascript
test('PUT can configure Ceph fields together; never leaks the API key; rejects partial Ceph config', async () => {
  const { app } = await makeApp();
  const ad = await loggedInAgent(app);
  const created = await ad.post('/api/servers').send({ name: 'primary', apiUrl: 'https://10.0.0.5:8443', fingerprint: 'aa' });
  const id = created.body.id;
  assert.equal(created.body.cephConfigured, false);
  assert.equal(created.body.cephApiKey, undefined);

  const partial = await ad.put(`/api/servers/${id}`).send({ cephUrl: 'https://10.0.0.5:8003' });
  assert.equal(partial.status, 400);

  const full = await ad.put(`/api/servers/${id}`).send({
    cephUrl: 'https://10.0.0.5:8003',
    cephFingerprint: 'ff:ee',
    cephApiUser: 'admin',
    cephApiKey: 'super-secret',
  });
  assert.equal(full.status, 200);
  assert.equal(full.body.cephUrl, 'https://10.0.0.5:8003');
  assert.equal(full.body.cephFingerprint, 'ff:ee');
  assert.equal(full.body.cephApiUser, 'admin');
  assert.equal(full.body.cephConfigured, true);
  assert.equal(full.body.cephApiKey, undefined, 'the API key must never be returned');

  const badUrl = await ad.put(`/api/servers/${id}`).send({
    cephUrl: 'not-a-url', cephFingerprint: 'ff', cephApiUser: 'admin', cephApiKey: 'k',
  });
  assert.equal(badUrl.status, 400);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/servers-api.test.js`
Expected: FAIL — `cephConfigured`/`cephUrl`/`cephFingerprint`/`cephApiUser` are `undefined` on the response, and the partial/bad-URL PUTs return `200` instead of `400`.

- [ ] **Step 3: Extend `strip` and `validatePatch`**

In `routes/servers.js`, the current top of the file reads:

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

const strip = (s) => ({ id: s.id, name: s.name, apiUrl: s.apiUrl, fingerprint: s.fingerprint, createdBy: s.createdBy, createdAt: s.createdAt });

function validate({ name, apiUrl, fingerprint }) {
  if (!name || !String(name).trim()) return 'name required';
  if (!/^https:\/\/.+/.test(apiUrl || '')) return 'apiUrl must be an https URL';
  if (!fingerprint || !String(fingerprint).trim()) return 'fingerprint required';
  return null;
}

function validatePatch(body) {
  if ('name' in body && !String(body.name).trim()) return 'name required';
  if ('apiUrl' in body && !/^https:\/\/.+/.test(body.apiUrl || '')) return 'apiUrl must be an https URL';
  if ('fingerprint' in body && !String(body.fingerprint).trim()) return 'fingerprint required';
  return null;
}
```

Replace with:

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

const CEPH_KEYS = ['cephUrl', 'cephFingerprint', 'cephApiUser', 'cephApiKey'];

const strip = (s) => ({
  id: s.id, name: s.name, apiUrl: s.apiUrl, fingerprint: s.fingerprint,
  createdBy: s.createdBy, createdAt: s.createdAt,
  cephUrl: s.cephUrl || '', cephFingerprint: s.cephFingerprint || '', cephApiUser: s.cephApiUser || '',
  cephConfigured: !!s.cephApiKey,
});

function validate({ name, apiUrl, fingerprint }) {
  if (!name || !String(name).trim()) return 'name required';
  if (!/^https:\/\/.+/.test(apiUrl || '')) return 'apiUrl must be an https URL';
  if (!fingerprint || !String(fingerprint).trim()) return 'fingerprint required';
  return null;
}

function validatePatch(body) {
  if ('name' in body && !String(body.name).trim()) return 'name required';
  if ('apiUrl' in body && !/^https:\/\/.+/.test(body.apiUrl || '')) return 'apiUrl must be an https URL';
  if ('fingerprint' in body && !String(body.fingerprint).trim()) return 'fingerprint required';
  const cephPresent = CEPH_KEYS.filter((k) => k in body);
  if (cephPresent.length && cephPresent.length < CEPH_KEYS.length) {
    return 'all Ceph fields (cephUrl, cephFingerprint, cephApiUser, cephApiKey) must be provided together';
  }
  if ('cephUrl' in body && !/^https:\/\/.+/.test(body.cephUrl || '')) return 'cephUrl must be an https URL';
  if (['cephFingerprint', 'cephApiUser', 'cephApiKey'].some((k) => k in body && !String(body[k]).trim())) {
    return 'Ceph fields must not be empty';
  }
  return null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/servers-api.test.js`
Expected: PASS, all tests including the new one.

- [ ] **Step 5: Commit**

```bash
cd incus-control && git add routes/servers.js test/servers-api.test.js
git commit -m "feat(incus-control): servers API exposes non-secret Ceph fields, validates all-or-none"
```

---

### Task 4: `GET /api/servers/:serverId/ceph/health`

**Files:**
- Create: `routes/ceph.js`
- Modify: `server.js` (import + `app.use`)
- Modify: `test/_agent.js` (thread `cephClientFactory` through `makeApp`)
- Test: `test/ceph-api.test.js`

**Interfaces:**
- Consumes: `getServerStore().get(id)` (existing), a `cephClientFactory` parameter matching `makeCephClientFactory()`'s return shape (Task 2): `cephClientFor(server) => { getHealth(), getOsdStatus(), getPools() }`.
- Produces: `GET /api/servers/:serverId/ceph/health` → `{configured:false}` or `{configured:true, reachable:true, overallStatus, checks, osds:{up,in,total}, pgs:{total,activeClean}, pools:[{name,pgNum,usedBytes,totalBytes}]}` or `{configured:true, reachable:false, error}`. Task 6 (frontend) consumes this exact shape.

- [ ] **Step 1: Write the failing tests**

Create `test/ceph-api.test.js`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function seededApp({ cephClientFactory, users } = {}) {
  const { app } = await makeApp({ users, cephClientFactory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, serverId: srv.body.id, ad };
}

test('GET ceph/health returns configured:false when the server has no Ceph fields set', async () => {
  const { app, serverId, ad } = await seededApp();
  const res = await ad.get(`/api/servers/${serverId}/ceph/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { configured: false });
});

test('GET ceph/health normalizes health + osd + pool data when reachable', async () => {
  const cephClientFactory = () => ({
    getHealth: async () => ({ status: 'HEALTH_WARN', checks: { OSD_DOWN: { severity: 'HEALTH_WARN', summary: { message: '1 osd down' } } } }),
    getOsdStatus: async () => [{ id: 0, up: true, in: true }, { id: 1, up: false, in: true }],
    getPools: async () => [{ pool_name: 'rbd', pg_num: 32, stats: { bytes_used: 1024, max_avail: 4096 } }],
  });
  const { app, serverId, ad } = await seededApp({ cephClientFactory });
  await ad.put(`/api/servers/${serverId}`).send({ cephUrl: 'https://x:8003', cephFingerprint: 'ff', cephApiUser: 'admin', cephApiKey: 'k' });
  const res = await ad.get(`/api/servers/${serverId}/ceph/health`);
  assert.equal(res.status, 200);
  assert.equal(res.body.configured, true);
  assert.equal(res.body.reachable, true);
  assert.equal(res.body.overallStatus, 'HEALTH_WARN');
  assert.deepEqual(res.body.checks, [{ code: 'OSD_DOWN', severity: 'HEALTH_WARN', message: '1 osd down' }]);
  assert.deepEqual(res.body.osds, { up: 1, in: 2, total: 2 });
  assert.deepEqual(res.body.pools, [{ name: 'rbd', pgNum: 32, usedBytes: 1024, totalBytes: 4096 }]);
});

test('GET ceph/health returns reachable:false when the Ceph client throws', async () => {
  const cephClientFactory = () => ({
    getHealth: async () => { throw new Error('cannot reach Ceph endpoint: connect ECONNREFUSED'); },
    getOsdStatus: async () => [],
    getPools: async () => [],
  });
  const { app, serverId, ad } = await seededApp({ cephClientFactory });
  await ad.put(`/api/servers/${serverId}`).send({ cephUrl: 'https://x:8003', cephFingerprint: 'ff', cephApiUser: 'admin', cephApiKey: 'k' });
  const res = await ad.get(`/api/servers/${serverId}/ceph/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { configured: true, reachable: false, error: 'cannot reach Ceph endpoint: connect ECONNREFUSED' });
});

test('GET ceph/health is readable by every authenticated role, not just admin', async () => {
  const { app, serverId } = await seededApp({ users: [{ username: 'val', role: 'viewer' }] });
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.get(`/api/servers/${serverId}/ceph/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { configured: false });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/ceph-api.test.js`
Expected: FAIL — `Cannot GET /api/servers/.../ceph/health` (route doesn't exist), and `makeApp` doesn't accept a `cephClientFactory` option yet.

- [ ] **Step 3: Add `cephClientFactory` to the test harness's `makeApp`**

`test/_agent.js`'s `makeApp` destructures a fixed, explicit list of options and forwards them to `createApp` — it does NOT generically pass through an arbitrary options object, so `cephClientFactory` must be added by name in two places. The current signature and `createApp` call read:

```javascript
export async function makeApp({ users = [], clientFactory = () => ({}), fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, postWebhook, resolveAssistant, buildSnapshot, synthesizeSpeech } = {}) {
```
```javascript
  return { app: createApp({ configPath, usersPath, serversPath, templatesPath, operationalDataPath, backupDataPath, clientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, alertDataPath, updatesDataPath, postWebhook, assistantConfigDataPath, resolveAssistant, buildSnapshot, synthesizeSpeech }), configPath, serversPath, operationalDataPath, dir };
```

Replace the signature line with:

```javascript
export async function makeApp({ users = [], clientFactory = () => ({}), cephClientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, postWebhook, resolveAssistant, buildSnapshot, synthesizeSpeech } = {}) {
```

Replace the `createApp` call line with:

```javascript
  return { app: createApp({ configPath, usersPath, serversPath, templatesPath, operationalDataPath, backupDataPath, clientFactory, cephClientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, alertDataPath, updatesDataPath, postWebhook, assistantConfigDataPath, resolveAssistant, buildSnapshot, synthesizeSpeech }), configPath, serversPath, operationalDataPath, dir };
```

- [ ] **Step 4: Write `routes/ceph.js`**

Create `routes/ceph.js`:

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

// Normalizes the three raw Ceph restful-module responses into one shape.
// Best-effort field mapping — see lib/cephClient.js's header comment for
// why, and correct here (not the client) if Ceph's actual field names differ.
function normalizeCephHealth(health, osds, pools) {
  const checksObj = (health && health.checks) || {};
  const checks = Object.entries(checksObj).map(([code, c]) => ({
    code,
    severity: (c && c.severity) || '',
    message: (c && c.summary && c.summary.message) || '',
  }));
  const osdList = Array.isArray(osds) ? osds : [];
  const up = osdList.filter((o) => o.up).length;
  const inCount = osdList.filter((o) => o.in).length;
  const poolList = Array.isArray(pools) ? pools : [];
  const normalizedPools = poolList.map((p) => ({
    name: p.pool_name || p.name || '',
    pgNum: Number(p.pg_num) || 0,
    usedBytes: Number(p.stats && p.stats.bytes_used) || 0,
    totalBytes: Number(p.stats && p.stats.max_avail) || 0,
  }));
  // No dedicated PG-stats endpoint is called (see Global Constraints) — total PG
  // count is derived from summed pool pg_num; active+clean is approximated as
  // "all of them" when overall health is OK, else left at 0 (unknown) rather
  // than guessing a number that could be wrong.
  const pgTotal = normalizedPools.reduce((a, p) => a + p.pgNum, 0);
  return {
    configured: true,
    reachable: true,
    overallStatus: (health && health.status) || 'HEALTH_ERR',
    checks,
    osds: { up, in: inCount, total: osdList.length },
    pgs: { total: pgTotal, activeClean: (health && health.status) === 'HEALTH_OK' ? pgTotal : 0 },
    pools: normalizedPools,
  };
}

export function cephRoutes({ getServerStore, cephClientFactory }) {
  const router = Router();

  router.get('/api/servers/:serverId/ceph/health', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    if (!server.cephApiKey) return res.json({ configured: false });
    try {
      const client = cephClientFactory(server);
      const [health, osds, pools] = await Promise.all([client.getHealth(), client.getOsdStatus(), client.getPools()]);
      res.json(normalizeCephHealth(health, osds, pools));
    } catch (e) {
      res.json({ configured: true, reachable: false, error: e.message || 'Ceph endpoint unreachable' });
    }
  }));

  return router;
}
```

- [ ] **Step 5: Wire it into `server.js`**

In `server.js`, find the import block that includes `import { healthRoutes } from './routes/health.js';` and add immediately after it:

```javascript
import { cephRoutes } from './routes/ceph.js';
```

Find `export function createApp({ configPath, ... synthesizeSpeech = realSynthesizeSpeech } = {}) {` and add `cephClientFactory` to the destructured options list (immediately after `clientFactory`):

```javascript
export function createApp({ configPath, usersPath, serversPath, templatesPath, recoveryMetadataPath, operationalDataPath, backupDataPath, alertDataPath, updatesDataPath, backupSecret = process.env.BACKUP_SECRET || '', clientFactory, cephClientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, makeUploader = realMakeUploader, postWebhook = realPostWebhook, fetchLatestIncusVersion = realFetchLatestIncusVersion, assistantConfigDataPath, resolveAssistant, buildSnapshot, synthesizeSpeech = realSynthesizeSpeech } = {}) {
```

Find the line `const resolvedClientFactory = clientFactory || makeClientFactory({ getConfig });` and add immediately after it:

```javascript
  const resolvedCephClientFactory = cephClientFactory || makeCephClientFactory();
```

(add `import { makeCephClientFactory } from './lib/cephClientFactory.js';` alongside the existing `import { makeClientFactory } from './lib/clientFactory.js';` import)

Find `app.use(healthRoutes({ getServerStore, clientFactory: resolvedClientFactory }));` and add immediately after it:

```javascript
  app.use(cephRoutes({ getServerStore, cephClientFactory: resolvedCephClientFactory }));
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd incus-control && node --test test/ceph-api.test.js`
Expected: PASS, 4/4 tests.

- [ ] **Step 7: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 8: Commit**

```bash
cd incus-control && git add routes/ceph.js server.js test/_agent.js test/ceph-api.test.js
git commit -m "feat(incus-control): GET /api/servers/:id/ceph/health endpoint"
```

---

### Task 5: Frontend — "Configure Ceph" dialog

**Files:**
- Modify: `public/index.html` (new dialog, new button next to `#remove-server`)
- Modify: `public/app.js` (open/submit handlers)
- Test: `test/static.test.js`

**Interfaces:**
- Consumes: `PUT /api/servers/:id` accepting the four Ceph fields (Task 3), `servers` array (populated by `loadServers()`, already includes `cephUrl`/`cephFingerprint`/`cephApiUser`/`cephConfigured` per Task 3's `strip()`).

- [ ] **Step 1: Write the failing static-markup test**

In `test/static.test.js`, add two new assertions immediately after the existing `assert.match(res.text, /id="add-server"/);` line:

```javascript
  assert.match(res.text, /id="configure-ceph"/);
  assert.match(res.text, /id="ceph-config-dialog"/);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — neither element exists yet.

- [ ] **Step 3: Add the button and dialog to `public/index.html`**

Find this block (the server picker's admin-only actions):

```html
        <div class="server-actions admin-only">
          <button id="add-server" class="ghost" title="Add an Incus server">Add server</button>
          <button id="remove-server" class="ghost danger" title="Remove the selected server">Remove</button>
        </div>
```

Replace with:

```html
        <div class="server-actions admin-only">
          <button id="add-server" class="ghost" title="Add an Incus server">Add server</button>
          <button id="configure-ceph" class="ghost" title="Configure Ceph for the selected server">Configure Ceph</button>
          <button id="remove-server" class="ghost danger" title="Remove the selected server">Remove</button>
        </div>
```

Find the closing `</dialog>` of `#server-dialog` (immediately before the `<dialog id="images-dialog">` block) and add a new dialog immediately after it:

```html
  <dialog id="ceph-config-dialog">
    <form id="ceph-config-form" method="dialog">
      <h2>Configure Ceph</h2>
      <label>Ceph mgr restful URL <input id="ceph-url" placeholder="https://10.0.0.5:8003" required /></label>
      <label>Cert fingerprint (SHA-256) <input id="ceph-fp" placeholder="ab:cd:ef:… (from openssl … -fingerprint -sha256)" required /></label>
      <label>API user <input id="ceph-user" placeholder="admin" required /></label>
      <label>API key <input id="ceph-key" type="password" placeholder="from: ceph restful create-key <user>" required /></label>
      <menu>
        <button type="button" id="ceph-config-cancel">Cancel</button>
        <button value="default">Save</button>
      </menu>
      <p id="ceph-config-error" class="error"></p>
    </form>
  </dialog>
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: PASS

- [ ] **Step 5: Wire the dialog in `public/app.js`**

Find this exact block:

```javascript
$('#remove-server').addEventListener('click', async () => {
  if (!currentServer) return;
  const name = servers.find((s) => s.id === currentServer)?.name || 'this server';
  if (!confirm(`Remove server "${name}" from the registry? (Instances on it are not affected.)`)) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}`);
    currentServer = null;
    await loadServers();
  } catch (e) { alert(e.message); }
});
```

Add immediately after it (before the following `$('#new-instance').addEventListener(...)` block):

```javascript
$('#configure-ceph').addEventListener('click', () => {
  if (!currentServer) return;
  const server = servers.find((s) => s.id === currentServer);
  $('#ceph-config-error').textContent = '';
  $('#ceph-url').value = server?.cephUrl || '';
  $('#ceph-fp').value = server?.cephFingerprint || '';
  $('#ceph-user').value = server?.cephApiUser || 'admin';
  $('#ceph-key').value = '';
  $('#ceph-config-dialog').showModal();
});
$('#ceph-config-cancel').addEventListener('click', () => $('#ceph-config-dialog').close());
$('#ceph-config-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault();
  const body = {
    cephUrl: $('#ceph-url').value.trim(),
    cephFingerprint: $('#ceph-fp').value.trim(),
    cephApiUser: $('#ceph-user').value.trim(),
    cephApiKey: $('#ceph-key').value.trim(),
  };
  try {
    await api('PUT', `/api/servers/${currentServer}`, body);
    $('#ceph-config-dialog').close();
    await loadServers(currentServer);
    toast('Ceph configured for this server.', 'success');
  } catch (err) { $('#ceph-config-error').textContent = err.message; }
});
```

- [ ] **Step 6: Run the full test suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 7: Manual verification**

Start the app locally, add a server, click "Configure Ceph", fill the four fields, save, re-open "Configure Ceph" on the same server and confirm the non-secret fields pre-fill (URL, fingerprint, user) while the API key field is blank.

- [ ] **Step 8: Commit**

```bash
cd incus-control && git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): admin-only Configure Ceph dialog"
```

---

### Task 6: Frontend — Ceph cluster health panel in the Storage center

**Files:**
- Modify: `public/app.js` (`loadResourceCenter`, plus a new `cephHealthCardHtml` helper)
- Modify: `public/styles.css` (one new CSS rule)
- Test: `test/static.test.js`

**Interfaces:**
- Consumes: `GET /api/servers/:serverId/ceph/health` → `{configured, reachable, overallStatus, checks, osds, pgs, pools}` (Task 4), `centerMetric(label, value, note)` and `fmtBytes(n)` (already exist in `public/app.js`).

- [ ] **Step 1: Write the failing static-markup test**

In `test/static.test.js`, the CSS file isn't served through this route so there's nothing to markup-assert for the CSS change itself. Instead, verify the CSS rule directly with a plain read-based check — add this as a new, separate test in `test/static.test.js` (not part of the existing SPA-shell test):

```javascript
test('styles.css defines a warn state for the fleet-dot indicator (used by Ceph health)', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/styles.css');
  assert.equal(res.status, 200);
  assert.match(res.text, /\.fleet-dot\.warn/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — no `.fleet-dot.warn` rule exists yet.

- [ ] **Step 3: Add the CSS rule**

In `public/styles.css`, find:

```css
.fleet-dot{width:10px;height:10px;border-radius:50%}
.fleet-dot.good{background:#41d18a}
.fleet-dot.risk{background:#e0645a}
```

Replace with:

```css
.fleet-dot{width:10px;height:10px;border-radius:50%}
.fleet-dot.good{background:#41d18a}
.fleet-dot.warn{background:var(--warning)}
.fleet-dot.risk{background:#e0645a}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: PASS

- [ ] **Step 5: Add `cephHealthCardHtml` and wire it into the storage center**

In `public/app.js`, find the `centerMetric` function:

```javascript
function centerMetric(label, value, note='') { return `<article class="center-card"><span class="muted">${escapeHtml(label)}</span><strong class="big">${escapeHtml(value)}</strong><p>${escapeHtml(note)}</p></article>`; }
```

Add a new function immediately after it:

```javascript
function cephHealthCardHtml(h) {
  if (!h || !h.configured) return '';
  if (!h.reachable) {
    return `<article class="center-card center-wide"><h3>Ceph cluster health</h3><p class="error">Ceph endpoint unreachable: ${escapeHtml(h.error || 'unknown error')}</p></article>`;
  }
  const cls = h.overallStatus === 'HEALTH_OK' ? 'good' : h.overallStatus === 'HEALTH_WARN' ? 'warn' : 'risk';
  const poolRows = (h.pools || []).map((p) =>
    `<div class="status-row"><span class="status-key">${escapeHtml(p.name)}</span><span class="status-val">${fmtBytes(p.usedBytes)} / ${fmtBytes(p.totalBytes)} · ${p.pgNum} PGs</span></div>`
  ).join('') || '<p class="muted">No pools reported.</p>';
  return `<article class="center-card center-wide">
    <h3><span class="fleet-dot ${cls}"></span> Ceph cluster health — ${escapeHtml(h.overallStatus)}</h3>
    <div class="center-grid">${centerMetric('OSDs up', `${h.osds.up}/${h.osds.total}`, `${h.osds.in} in the cluster`)}${centerMetric('Placement groups', String(h.pgs.total), `${h.pgs.activeClean} active+clean`)}</div>
    <div class="status-list">${poolRows}</div>
  </article>`;
}
```

Find the `loadResourceCenter` function's `storage` branch:

```javascript
  } else if (kind === 'storage') {
    const total = list.reduce((a,p)=>a+(Number(p.total)||0),0), used=list.reduce((a,p)=>a+(Number(p.used)||0),0), pct=total?Math.round(used/total*100):0;
    $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Storage pools',list.length,'Available to workloads')}${centerMetric('Utilization',`${pct}%`,total?`${fmtBytes(used)} of ${fmtBytes(total)}`:'Capacity not reported')}${centerMetric('Free capacity',total?fmtBytes(Math.max(0,total-used)):'—','Across reported pools')}<article class="center-card center-wide"><h3>Capacity outlook</h3><p>${pct >= 85 ? 'Storage utilization is approaching a critical threshold. Plan expansion or cleanup soon.' : pct >= 70 ? 'Capacity is healthy, but growth should be watched.' : 'Storage capacity is within a comfortable operating range.'}</p></article></div>`;
```

Replace with (adds a `let cephHtml = '';` fetch before the render, and appends it into the same grid):

```javascript
  } else if (kind === 'storage') {
    const total = list.reduce((a,p)=>a+(Number(p.total)||0),0), used=list.reduce((a,p)=>a+(Number(p.used)||0),0), pct=total?Math.round(used/total*100):0;
    let cephHtml = '';
    try { cephHtml = cephHealthCardHtml(await api('GET', `/api/servers/${currentServer}/ceph/health`)); } catch { /* no Ceph panel this refresh */ }
    $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Storage pools',list.length,'Available to workloads')}${centerMetric('Utilization',`${pct}%`,total?`${fmtBytes(used)} of ${fmtBytes(total)}`:'Capacity not reported')}${centerMetric('Free capacity',total?fmtBytes(Math.max(0,total-used)):'—','Across reported pools')}<article class="center-card center-wide"><h3>Capacity outlook</h3><p>${pct >= 85 ? 'Storage utilization is approaching a critical threshold. Plan expansion or cleanup soon.' : pct >= 70 ? 'Capacity is healthy, but growth should be watched.' : 'Storage capacity is within a comfortable operating range.'}</p></article>${cephHtml}</div>`;
```

- [ ] **Step 6: Run the full test suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 7: Manual verification**

Open the Storage center for a server with no Ceph configured — confirm no Ceph card appears. Configure Ceph on a server (Task 5's dialog) pointing at any reachable-but-wrong HTTPS endpoint (e.g. the Incus API URL itself) and reopen the Storage center — confirm an "unreachable" or fingerprint-mismatch error card appears rather than a crash.

- [ ] **Step 8: Commit**

```bash
cd incus-control && git add public/app.js public/styles.css test/static.test.js
git commit -m "feat(incus-control): Ceph cluster health panel in the Storage center"
```

---

### Task 7: Deploy and verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API, against the real "Incus Cluster" server (which has no Ceph deployed yet):

1. `GET /api/servers/:serverId/ceph/health` for the real server — confirm it returns exactly `{"configured":false}` (no Ceph fields set, so this is a genuine, fully-verifiable check even without real Ceph).
2. `GET /` and confirm the served HTML contains `id="configure-ceph"` and `id="ceph-config-dialog"`.
3. `GET /styles.css` and confirm it contains `.fleet-dot.warn`.
4. Do NOT `PUT` real (or dummy) Ceph fields onto the real "Incus Cluster" server during this check — this plan's all-or-none validation has no "unset" path, so doing so would leave a lasting, unwanted change on a server actually in use. The PUT-validation and unreachable-Ceph-error-path behavior is already fully covered by Task 3's and Task 4's automated tests against an ephemeral test server; live verification here is scoped to the read-only, side-effect-free checks above.
5. This is the full extent of what can be live-verified without a real Ceph cluster — the actual `/health`, `/osd`, `/pool` endpoint paths and response-shape normalization remain unverified until Ceph is actually deployed. Note this explicitly, matching this session's established pattern for features with an unavoidable live-testing gap.
6. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Ceph Storage Overview foundation shipped on `:vNN` — per-server optional Ceph config (`cephUrl`/`cephFingerprint`/`cephApiUser`/`cephApiKey`, fingerprint-pinned like Incus, all-or-none validated, API key never returned to the client), a new `GET /ceph/health` endpoint normalizing Ceph mgr restful-module data, and a read-only health panel in the Storage center. Flag clearly that the actual Ceph restful-module endpoint paths/shapes (`/health`, `/osd`, `/pool`) are best-effort and unverified against a live cluster — this is the first thing to check once Ceph is actually deployed. Note this is explicitly the foundation only; Migrate/snapshot pre-flight gating using this health data is a separate, not-yet-brainstormed follow-up.
