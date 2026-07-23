# Incus Control — Image Browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "Browse images" modal that lists remote (simplestreams) and local Incus images, and lets the user pick one to pre-fill the create dialog with an alias/fingerprint + type.

**Architecture:** Pure parse/normalize helpers (unit-tested) behind thin fetch/route wrappers. The remote-catalog fetcher and the Incus `clientFactory` are injected into routes so route tests use fakes with no network. The frontend adds a modal that reuses the existing create dialog for the actual create.

**Tech Stack:** Node 22, Express 4, global `fetch`, `node:test`, `supertest`. No build step; plain ESM.

## Global Constraints

- **No build step**, plain ESM. Serve hand-written static assets.
- New image routes are **`GET`, read-only, behind `/api` `requireAuth`** (no role gate). **Create stays `requireRole('operator')`.**
- **Injectable seams:** `fetchRemoteImages` is injected into `createApp`/routes (tests pass a fake); `clientFactory` fake as in existing tests; pure functions (`parseRemoteImages`, `normalizeLocalImage`, `incusArchToSimplestreams`) are unit-tested directly.
- **Default remote image server:** `https://images.linuxcontainers.org` (exact string).
- **Container file types:** `squashfs`, `root.tar.xz`. **VM file types:** `disk-kvm.img`, `disk1.img`, `disk.qcow2`.
- **Arch map (exact):** `x86_64→amd64`, `aarch64→arm64`, `armv7l→armhf`, `i686→i386`, `ppc64le→ppc64el`, `s390x→s390x`, `riscv64→riscv64`; unknown → unchanged.
- **Image tag is explicit; bump `:v4 → :v5`.** Never `:latest`. Deployment already uses `strategy: Recreate`.
- Upstream errors carry `statusCode` + `expose:true` (existing convention) so messages surface.

---

### Task 1: Pure helpers — arch map + local-image normalize

**Files:**
- Create: `incus-control/lib/archMap.js`
- Create: `incus-control/lib/imageNormalize.js`
- Test: `incus-control/test/archMap.test.js`, `incus-control/test/imageNormalize.test.js`

**Interfaces:**
- Produces: `incusArchToSimplestreams(a) → string`; `normalizeLocalImage(img) → { alias, os, release, arch, type, fingerprint, description }`.

- [ ] **Step 1: Write `incus-control/test/archMap.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { incusArchToSimplestreams } from '../lib/archMap.js';

test('maps known Incus arches to simplestreams names; passes unknown through', () => {
  assert.equal(incusArchToSimplestreams('x86_64'), 'amd64');
  assert.equal(incusArchToSimplestreams('aarch64'), 'arm64');
  assert.equal(incusArchToSimplestreams('ppc64le'), 'ppc64el');
  assert.equal(incusArchToSimplestreams('s390x'), 's390x');
  assert.equal(incusArchToSimplestreams('what'), 'what');
  assert.equal(incusArchToSimplestreams(''), '');
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/archMap.test.js`
Expected: FAIL — cannot find module `../lib/archMap.js`.

- [ ] **Step 3: Implement `incus-control/lib/archMap.js`**

```js
const MAP = {
  x86_64: 'amd64',
  aarch64: 'arm64',
  armv7l: 'armhf',
  i686: 'i386',
  ppc64le: 'ppc64el',
  s390x: 's390x',
  riscv64: 'riscv64',
};

export function incusArchToSimplestreams(a) {
  return MAP[a] || a;
}
```

- [ ] **Step 4: Write `incus-control/test/imageNormalize.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocalImage } from '../lib/imageNormalize.js';

test('maps a raw Incus image, preferring the first alias', () => {
  const out = normalizeLocalImage({
    aliases: [{ name: 'debian/12' }],
    properties: { os: 'Debian', release: 'bookworm', description: 'Debian 12' },
    architecture: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789',
  });
  assert.deepEqual(out, { alias: 'debian/12', os: 'Debian', release: 'bookworm', arch: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789', description: 'Debian 12' });
});

test('falls back to a short fingerprint when there is no alias', () => {
  const out = normalizeLocalImage({ properties: {}, architecture: 'x86_64', type: 'virtual-machine', fingerprint: 'deadbeefcafebabe0000' });
  assert.equal(out.alias, 'deadbeefcafe');
  assert.equal(out.type, 'virtual-machine');
  assert.equal(out.os, '');
});
```

- [ ] **Step 5: Run it — verify it fails**

Run: `cd incus-control && node --test test/imageNormalize.test.js`
Expected: FAIL — cannot find module `../lib/imageNormalize.js`.

- [ ] **Step 6: Implement `incus-control/lib/imageNormalize.js`**

```js
export function normalizeLocalImage(img) {
  const props = img.properties || {};
  const alias = (img.aliases && img.aliases[0] && img.aliases[0].name)
    || (img.fingerprint ? img.fingerprint.slice(0, 12) : '');
  return {
    alias,
    os: props.os || '',
    release: props.release || '',
    arch: img.architecture || '',
    type: img.type || 'container',
    fingerprint: img.fingerprint || '',
    description: props.description || '',
  };
}
```

- [ ] **Step 7: Run both — verify they pass**

Run: `cd incus-control && node --test test/archMap.test.js test/imageNormalize.test.js`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add incus-control/lib/archMap.js incus-control/lib/imageNormalize.js \
  incus-control/test/archMap.test.js incus-control/test/imageNormalize.test.js
git commit -m "feat(incus-control): arch map + local-image normalize helpers"
```

---

### Task 2: Simplestreams remote catalog — parse + fetch

**Files:**
- Create: `incus-control/lib/simplestreams.js`
- Test: `incus-control/test/simplestreams.test.js`

**Interfaces:**
- Consumes: nothing from prior tasks.
- Produces:
  - `parseRemoteImages(imagesJson, { arch }) → [{ alias, os, release, variant, container: bool, vm: bool }]` (pure).
  - `createRemoteImages({ fetchFn?, ttlMs? }) → fetchRemoteImages({ imageServer, arch }) → Promise<same list>` (cached; `fetchFn` defaults to global `fetch`).

- [ ] **Step 1: Write `incus-control/test/simplestreams.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRemoteImages, createRemoteImages } from '../lib/simplestreams.js';

const fixture = {
  products: {
    'debian:12:amd64:default': {
      os: 'Debian', release: '12', release_title: 'bookworm', variant: 'default', arch: 'amd64',
      aliases: 'debian/12,debian/bookworm',
      versions: { '20240101_00:00': { items: { 'x.squashfs': { ftype: 'squashfs' }, 'd.img': { ftype: 'disk-kvm.img' } } } },
    },
    'alpine:3.19:amd64:default': {
      os: 'Alpine', release: '3.19', variant: 'default', arch: 'amd64',
      aliases: 'alpine/3.19',
      versions: { '20240102_00:00': { items: { 'r.tar.xz': { ftype: 'root.tar.xz' } } } }, // container only
    },
    'debian:12:arm64:default': {
      os: 'Debian', release: '12', arch: 'arm64', aliases: 'debian/12',
      versions: { '20240101_00:00': { items: { 'x.squashfs': { ftype: 'squashfs' } } } }, // wrong arch
    },
    'meta:only:amd64:default': {
      os: 'X', release: '1', arch: 'amd64', aliases: 'x/1',
      versions: { '1': { items: { 'incus.tar.xz': { ftype: 'incus.tar.xz' } } } }, // neither type
    },
  },
};

test('parseRemoteImages: arch filter, type detection, drops neither-type, first alias', () => {
  const list = parseRemoteImages(fixture, { arch: 'amd64' });
  const byAlias = Object.fromEntries(list.map((i) => [i.alias, i]));
  assert.ok(!('debian/12' in byAlias && byAlias['debian/12'].arch), 'no arch field leaked');
  // debian amd64: both types
  assert.deepEqual(byAlias['debian/12'], { alias: 'debian/12', os: 'Debian', release: 'bookworm', variant: 'default', container: true, vm: true });
  // alpine: container only
  assert.equal(byAlias['alpine/3.19'].container, true);
  assert.equal(byAlias['alpine/3.19'].vm, false);
  // arm64 debian filtered out; meta-only dropped
  assert.equal(list.filter((i) => i.alias === 'x/1').length, 0);
  assert.equal(list.length, 2);
});

test('createRemoteImages: fetches images.json via injected fetchFn and caches', async () => {
  let calls = 0;
  const fetchFn = async (url) => { calls++; assert.match(url, /streams\/v1\/images\.json$/); return { ok: true, json: async () => fixture }; };
  const fetchRemote = createRemoteImages({ fetchFn });
  const a = await fetchRemote({ imageServer: 'https://img.example', arch: 'amd64' });
  const b = await fetchRemote({ imageServer: 'https://img.example', arch: 'amd64' });
  assert.equal(a.length, 2);
  assert.deepEqual(a, b);
  assert.equal(calls, 1, 'second call served from cache');
});

test('createRemoteImages: non-ok fetch throws an exposed 502', async () => {
  const fetchFn = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const fetchRemote = createRemoteImages({ fetchFn });
  await assert.rejects(() => fetchRemote({ imageServer: 'https://x', arch: 'amd64' }), (e) => e.statusCode === 502 && e.expose === true);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/simplestreams.test.js`
Expected: FAIL — cannot find module `../lib/simplestreams.js`.

- [ ] **Step 3: Implement `incus-control/lib/simplestreams.js`**

```js
const CONTAINER_FTYPES = new Set(['squashfs', 'root.tar.xz']);
const VM_FTYPES = new Set(['disk-kvm.img', 'disk1.img', 'disk.qcow2']);

// Pure: map a simplestreams images.json to a trimmed, arch-filtered list.
export function parseRemoteImages(imagesJson, { arch } = {}) {
  const products = (imagesJson && imagesJson.products) || {};
  const out = [];
  for (const key of Object.keys(products)) {
    const p = products[key] || {};
    if (arch && p.arch !== arch) continue;
    const versions = p.versions || {};
    const vkeys = Object.keys(versions);
    if (!vkeys.length) continue;
    const latest = versions[vkeys.sort().at(-1)] || {};
    const items = latest.items || {};
    let container = false;
    let vm = false;
    for (const it of Object.values(items)) {
      if (CONTAINER_FTYPES.has(it && it.ftype)) container = true;
      if (VM_FTYPES.has(it && it.ftype)) vm = true;
    }
    if (!container && !vm) continue;
    const alias = String(p.aliases || '').split(',')[0].trim();
    if (!alias) continue;
    out.push({ alias, os: p.os || '', release: p.release_title || p.release || '', variant: p.variant || '', container, vm });
  }
  out.sort((a, b) => a.alias.localeCompare(b.alias));
  return out;
}

// Fetch + cache the raw catalog per image server; parse (arch-filter) per call.
export function createRemoteImages({ fetchFn = fetch, ttlMs = 10 * 60 * 1000 } = {}) {
  const cache = new Map(); // imageServer -> { at, data }
  return async function fetchRemoteImages({ imageServer, arch }) {
    const now = Date.now();
    const hit = cache.get(imageServer);
    let imagesJson;
    if (hit && now - hit.at < ttlMs) {
      imagesJson = hit.data;
    } else {
      const res = await fetchFn(`${imageServer}/streams/v1/images.json`);
      if (!res.ok) {
        const e = new Error(`image catalog fetch failed (${res.status})`);
        e.statusCode = 502; e.expose = true;
        throw e;
      }
      imagesJson = await res.json();
      cache.set(imageServer, { at: now, data: imagesJson });
    }
    return parseRemoteImages(imagesJson, { arch });
  };
}
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/simplestreams.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/simplestreams.js incus-control/test/simplestreams.test.js
git commit -m "feat(incus-control): simplestreams remote-image parse + cached fetch"
```

---

### Task 3: incusClient.listImages

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Test: `incus-control/test/incusClient.test.js` (add one case)

**Interfaces:**
- Consumes: existing `createIncusClient({ request })`.
- Produces: `client.listImages()` → `GET /1.0/images?recursion=1` (returns metadata array).

- [ ] **Step 1: Add a failing test to `incus-control/test/incusClient.test.js`**

Append this test (it reuses the `fakeTransport` helper already defined at the top of that file):

```js
test('listImages requests local images with recursion', async () => {
  const { request } = fakeTransport({
    'GET /1.0/images?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ fingerprint: 'abc', type: 'container' }] } },
  });
  const client = createIncusClient({ request });
  const imgs = await client.listImages();
  assert.equal(imgs[0].fingerprint, 'abc');
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: FAIL — `client.listImages is not a function`.

- [ ] **Step 3: Add the method in `incus-control/lib/incusClient.js`**

In the returned object (next to `serverInfo`), add:

```js
    listImages: () => call('GET', '/1.0/images?recursion=1'),
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/test/incusClient.test.js
git commit -m "feat(incus-control): incusClient.listImages (local images)"
```

---

### Task 4: Image routes + server wiring + injectable fetcher

**Files:**
- Create: `incus-control/routes/images.js`
- Modify: `incus-control/server.js`
- Modify: `incus-control/test/_agent.js`
- Test: `incus-control/test/images-api.test.js`

**Interfaces:**
- Consumes: `getServerStore`, `clientFactory` (from earlier), `fetchRemoteImages` (Task 2), `normalizeLocalImage` (Task 1), `incusArchToSimplestreams` (Task 1), `client.serverInfo()`/`client.listImages()`.
- Produces:
  - `imageRoutes({ getServerStore, clientFactory, fetchRemoteImages }) → Router`.
  - `GET /api/servers/:serverId/images/remote` → arch-filtered remote list.
  - `GET /api/servers/:serverId/images/local` → normalized local list.
  - `createApp({ ..., fetchRemoteImages })` and `makeApp({ ..., fetchRemoteImages })` gain the injectable.

- [ ] **Step 1: Write `incus-control/test/images-api.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const client = {
    serverInfo: async () => ({ environment: { architectures: ['x86_64', 'i686'] } }),
    listImages: async () => [{ aliases: [{ name: 'debian/12' }], properties: { os: 'Debian', release: 'bookworm' }, architecture: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789' }],
  };
  return async () => client;
}

async function seeded() {
  // fake fetcher asserts it receives the mapped arch and returns a canned list
  const fetchRemoteImages = async ({ imageServer, arch }) => {
    assert.equal(arch, 'amd64');
    return [{ alias: 'debian/12', os: 'Debian', release: 'bookworm', variant: 'default', container: true, vm: true }];
  };
  const { app } = await makeApp({ clientFactory: fakeFactory(), fetchRemoteImages });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, serverId: srv.body.id };
}

test('remote images: arch-mapped, returns parsed list', async () => {
  const { app, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  const res = await ad.get(`/api/servers/${serverId}/images/remote`);
  assert.equal(res.status, 200);
  assert.equal(res.body[0].alias, 'debian/12');
  assert.equal(res.body[0].vm, true);
});

test('local images: normalized', async () => {
  const { app, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  const res = await ad.get(`/api/servers/${serverId}/images/local`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body[0], { alias: 'debian/12', os: 'Debian', release: 'bookworm', arch: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789', description: '' });
});

test('unknown server → 404', async () => {
  const { app } = await seeded();
  const ad = await loggedInAgent(app);
  assert.equal((await ad.get('/api/servers/nope/images/remote')).status, 404);
  assert.equal((await ad.get('/api/servers/nope/images/local')).status, 404);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/images-api.test.js`
Expected: FAIL — routes not mounted (404) / `makeApp` ignores `fetchRemoteImages`.

- [ ] **Step 3: Implement `incus-control/routes/images.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { normalizeLocalImage } from '../lib/imageNormalize.js';
import { incusArchToSimplestreams } from '../lib/archMap.js';

const DEFAULT_IMAGE_SERVER = 'https://images.linuxcontainers.org';

export function imageRoutes({ getServerStore, clientFactory, fetchRemoteImages }) {
  const router = Router();

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/images/remote', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const info = await c.serverInfo();
    const arches = (info && info.environment && info.environment.architectures) || [];
    const arch = incusArchToSimplestreams(arches[0] || '');
    res.json(await fetchRemoteImages({ imageServer: DEFAULT_IMAGE_SERVER, arch }));
  }));

  router.get('/api/servers/:serverId/images/local', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const list = await c.listImages();
    res.json((Array.isArray(list) ? list : []).map(normalizeLocalImage));
  }));

  return router;
}
```

- [ ] **Step 4: Wire into `incus-control/server.js`**

Add imports:
```js
import { createRemoteImages } from './lib/simplestreams.js';
import { imageRoutes } from './routes/images.js';
```
Change the `createApp` signature to accept the injectable:
```js
export function createApp({ configPath, usersPath, serversPath, clientFactory, fetchRemoteImages } = {}) {
```
In the stores block, after `resolvedClientFactory`, add:
```js
  const resolvedFetchRemoteImages = fetchRemoteImages || createRemoteImages();
```
After `app.use(instanceRoutes(...))`, add:
```js
  app.use(imageRoutes({ getServerStore, clientFactory: resolvedClientFactory, fetchRemoteImages: resolvedFetchRemoteImages }));
```

- [ ] **Step 5: Thread the injectable through `incus-control/test/_agent.js`**

In `makeApp`, add `fetchRemoteImages` to the destructured options (default `undefined`) and pass it to `createApp`:
```js
export async function makeApp({ users = [], clientFactory = () => ({}), fetchRemoteImages } = {}) {
```
and in the `createApp({ ... })` call add `fetchRemoteImages`:
```js
  return { app: createApp({ configPath, usersPath, serversPath, clientFactory, fetchRemoteImages }), configPath, serversPath, dir };
```

- [ ] **Step 6: Run the API test — verify it passes**

Run: `cd incus-control && node --test test/images-api.test.js`
Expected: PASS (3 tests).

- [ ] **Step 7: Run the full suite**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 8: Commit**

```bash
git add incus-control/routes/images.js incus-control/server.js incus-control/test/_agent.js incus-control/test/images-api.test.js
git commit -m "feat(incus-control): image routes (remote + local) + wiring"
```

---

### Task 5: Create-from-local-image (buildCreateSpec) + validation

**Files:**
- Modify: `incus-control/routes/instances.js`
- Test: `incus-control/test/instances-api.test.js` (add cases; enhance the fake to capture the full spec)

**Interfaces:**
- Consumes: existing create route + `buildCreateSpec`.
- Produces: create accepts `imageFingerprint` (local source) OR `image` (remote); local source is `{ type:'image', fingerprint }` with no `server`.

- [ ] **Step 1: Add failing tests to `incus-control/test/instances-api.test.js`**

The existing `fakeFactory()` in this file records `['create', spec.name]`. Add a dedicated test that captures the full spec via its own fake:

```js
test('create from a LOCAL image uses a fingerprint source (no remote server)', async () => {
  let captured = null;
  const factory = async () => ({ createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'db', imageFingerprint: 'deadbeef', type: 'container' });
  assert.equal(res.status, 201);
  assert.deepEqual(captured.source, { type: 'image', fingerprint: 'deadbeef' });
});

test('create from a REMOTE alias still uses a simplestreams source', async () => {
  let captured = null;
  const factory = async () => ({ createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'web', image: 'debian/12', type: 'container' });
  assert.equal(captured.source.alias, 'debian/12');
  assert.equal(captured.source.server, 'https://images.linuxcontainers.org');
  assert.equal(captured.source.type, 'image');
});

test('create requires an image alias or a fingerprint', async () => {
  const factory = async () => ({ createInstance: async () => ({ status: 'Success' }) });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  assert.equal((await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'x', type: 'container' })).status, 400);
});
```

- [ ] **Step 2: Run them — verify they fail**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — local create currently builds a remote source (no `fingerprint`); the missing-image case may already 400 but the local-source assertion fails.

- [ ] **Step 3: Update `buildCreateSpec` and the create validation in `incus-control/routes/instances.js`**

Replace the `buildCreateSpec` function's `spec` construction so the source branches on `imageFingerprint`:

```js
function buildCreateSpec(body) {
  const spec = {
    name: body.name,
    type: body.type === 'virtual-machine' ? 'virtual-machine' : 'container',
  };
  if (body.imageFingerprint) {
    spec.source = { type: 'image', fingerprint: body.imageFingerprint };
  } else {
    spec.source = {
      type: 'image',
      alias: body.image,
      server: body.imageServer || 'https://images.linuxcontainers.org',
      protocol: 'simplestreams',
    };
  }
  if (Array.isArray(body.profiles) && body.profiles.length) spec.profiles = body.profiles;
  const config = {};
  if (body.cpu) config['limits.cpu'] = String(body.cpu);
  if (body.memory) config['limits.memory'] = String(body.memory);
  if (Object.keys(config).length) spec.config = config;
  if (body.disk) spec.devices = { root: { type: 'disk', pool: body.pool || 'default', path: '/', size: String(body.disk) } };
  return spec;
}
```

In the create route handler, change the image check:

```js
    if (!body.image && !body.imageFingerprint) return res.status(400).json({ error: 'image or imageFingerprint required' });
```

- [ ] **Step 4: Run the suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/instances.js incus-control/test/instances-api.test.js
git commit -m "feat(incus-control): create instances from local images (fingerprint source)"
```

---

### Task 6: Frontend — Browse-images modal + create pre-fill

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/styles.css`
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: `GET /api/servers/:id/images/remote|local`, existing create dialog.
- Produces: a `#browse-images` button + `#images-dialog` modal; a `selectedImage` that feeds create.

- [ ] **Step 1: Add a failing assertion to `incus-control/test/static.test.js`**

Add to the existing test body:

```js
  assert.match(res.text, /id="browse-images"/);
  assert.match(res.text, /id="images-dialog"/);
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — markup not present.

- [ ] **Step 3: Add the button + modal to `incus-control/public/index.html`**

In the header, add the button right before `#new-instance`:

```html
      <button id="browse-images" class="op-only" title="Browse available images">Browse images</button>
```

Add this dialog right before `<dialog id="create-dialog">`:

```html
  <dialog id="images-dialog">
    <div class="images-head">
      <h2>Images</h2>
      <div class="tabs">
        <button type="button" id="tab-remote" class="tab active">Remote</button>
        <button type="button" id="tab-local" class="tab">Local</button>
      </div>
      <input id="img-search" placeholder="search os / release / alias" />
      <select id="img-type-filter">
        <option value="">All types</option>
        <option value="container">Container</option>
        <option value="vm">VM</option>
      </select>
      <button type="button" id="images-close">Close</button>
    </div>
    <p id="images-status" class="muted"></p>
    <div class="images-table-wrap">
      <table id="images-table">
        <thead></thead>
        <tbody></tbody>
      </table>
    </div>
  </dialog>
```

- [ ] **Step 4: Add styles to `incus-control/public/styles.css`**

Append:

```css
#images-dialog { width: min(880px, 92vw); }
.images-head { display:flex; align-items:center; gap:.6rem; flex-wrap:wrap; }
.images-head h2 { margin:0; }
.tabs { display:flex; gap:.3rem; }
.tab { padding:.3rem .7rem; }
.tab.active { border-color:var(--neon2); color:var(--neon2); box-shadow:0 0 8px #b47bff55; }
.images-table-wrap { max-height:60vh; overflow:auto; margin-top:.6rem; }
.muted { color:var(--muted); min-height:1em; }
.badge { display:inline-block; padding:.05rem .4rem; margin-right:.25rem; border:1px solid var(--edge); border-radius:6px; font-size:.8em; color:var(--muted); }
.badge.on { color:var(--neon); border-color:var(--neon); }
```

- [ ] **Step 5: Add the browser logic to `incus-control/public/app.js`**

Add near the other module-level state (after `let currentServer = null;`):

```js
let imagesTab = 'remote';
let imagesCache = { remote: [], local: [] };
let selectedImage = null; // { kind:'remote', alias, server, type } | { kind:'local', fingerprint, type }
```

Add these functions (e.g. above the event-listener block):

```js
async function openImages() {
  if (!currentServer) { alert('Select a server first.'); return; }
  imagesTab = 'remote';
  setTab();
  $('#images-dialog').showModal();
  await loadImages();
}

function setTab() {
  $('#tab-remote').classList.toggle('active', imagesTab === 'remote');
  $('#tab-local').classList.toggle('active', imagesTab === 'local');
}

async function loadImages() {
  const status = $('#images-status');
  status.textContent = 'Loading…';
  try {
    imagesCache[imagesTab] = await api('GET', `/api/servers/${currentServer}/images/${imagesTab}`);
    status.textContent = `${imagesCache[imagesTab].length} images`;
  } catch (e) { status.textContent = `Error: ${e.message}`; imagesCache[imagesTab] = []; }
  renderImages();
}

function renderImages() {
  const q = $('#img-search').value.trim().toLowerCase();
  const typeFilter = $('#img-type-filter').value;
  const thead = $('#images-table thead');
  const tbody = $('#images-table tbody');
  tbody.innerHTML = '';
  const rows = imagesCache[imagesTab].filter((i) => {
    const hay = `${i.alias} ${i.os} ${i.release} ${i.variant || ''}`.toLowerCase();
    if (q && !hay.includes(q)) return false;
    if (!typeFilter) return true;
    if (imagesTab === 'remote') return typeFilter === 'container' ? i.container : i.vm;
    return typeFilter === 'container' ? i.type === 'container' : i.type === 'virtual-machine';
  });
  if (imagesTab === 'remote') {
    thead.innerHTML = '<tr><th>Alias</th><th>OS</th><th>Release</th><th>Variant</th><th>Types</th><th></th></tr>';
    for (const i of rows) tbody.append(remoteRow(i));
  } else {
    thead.innerHTML = '<tr><th>Alias</th><th>OS</th><th>Release</th><th>Type</th><th></th></tr>';
    for (const i of rows) tbody.append(localRow(i));
  }
}

function cell(text) { const td = document.createElement('td'); td.textContent = text || ''; return td; }
function useBtn(label, fn) { const b = document.createElement('button'); b.className = 'act'; b.textContent = label; b.onclick = fn; return b; }

function remoteRow(i) {
  const tr = document.createElement('tr');
  tr.append(cell(i.alias), cell(i.os), cell(i.release), cell(i.variant));
  const types = document.createElement('td');
  types.innerHTML = `<span class="badge ${i.container ? 'on' : ''}">Container</span><span class="badge ${i.vm ? 'on' : ''}">VM</span>`;
  tr.append(types);
  const act = document.createElement('td');
  if (i.container) act.append(useBtn('Use · Container', () => pickRemote(i.alias, 'container')));
  if (i.vm) act.append(useBtn('Use · VM', () => pickRemote(i.alias, 'virtual-machine')));
  tr.append(act);
  return tr;
}

function localRow(i) {
  const tr = document.createElement('tr');
  tr.append(cell(i.alias), cell(i.os), cell(i.release), cell(i.type));
  const act = document.createElement('td');
  act.append(useBtn('Use', () => pickLocal(i.fingerprint, i.type)));
  tr.append(act);
  return tr;
}

function pickRemote(alias, type) {
  selectedImage = { kind: 'remote', alias, server: undefined, type };
  $('#c-image').value = alias;
  $('#c-type').value = type;
  $('#images-dialog').close();
  $('#create-error').textContent = '';
  $('#create-dialog').showModal();
}

function pickLocal(fingerprint, type) {
  selectedImage = { kind: 'local', fingerprint, type };
  $('#c-image').value = `(local) ${fingerprint.slice(0, 12)}`;
  $('#c-type').value = type;
  $('#images-dialog').close();
  $('#create-error').textContent = '';
  $('#create-dialog').showModal();
}
```

Wire the events (add to the event-listener block near the bottom):

```js
$('#browse-images').addEventListener('click', openImages);
$('#images-close').addEventListener('click', () => $('#images-dialog').close());
$('#tab-remote').addEventListener('click', () => { imagesTab = 'remote'; setTab(); loadImages(); });
$('#tab-local').addEventListener('click', () => { imagesTab = 'local'; setTab(); loadImages(); });
$('#img-search').addEventListener('input', renderImages);
$('#img-type-filter').addEventListener('change', renderImages);
```

Update the **create-form submit** handler so it honors `selectedImage` (replace the `body` construction and add cleanup). The handler becomes:

```js
$('#create-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') { selectedImage = null; return; }
  e.preventDefault();
  const body = {
    name: $('#c-name').value.trim(),
    type: $('#c-type').value,
    cpu: $('#c-cpu').value.trim() || undefined,
    memory: $('#c-mem').value.trim() || undefined,
    disk: $('#c-disk').value.trim() || undefined,
  };
  if (selectedImage && selectedImage.kind === 'local') {
    body.imageFingerprint = selectedImage.fingerprint;
  } else {
    body.image = selectedImage && selectedImage.kind === 'remote' ? selectedImage.alias : $('#c-image').value.trim();
  }
  try {
    await api('POST', `/api/servers/${currentServer}/instances`, body);
    $('#create-dialog').close();
    selectedImage = null;
    await loadInstances();
  } catch (err) { $('#create-error').textContent = err.message; }
});
```

Also reset `selectedImage` when the New-instance button is used for a manual create — update that listener:

```js
$('#new-instance').addEventListener('click', () => { selectedImage = null; $('#c-image').value = 'debian/12'; $('#create-dialog').showModal(); });
```

- [ ] **Step 6: Run the static test + full suite**

Run: `cd incus-control && npm test`
Expected: all PASS (static asserts the new markup).

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/index.html incus-control/public/styles.css incus-control/public/app.js incus-control/test/static.test.js
git commit -m "feat(incus-control): image-browser modal + create pre-fill from selection"
```

---

### Task 7: Ship it (image `:v5`)

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

**Interfaces:** none (deploy only).

- [ ] **Step 1: Bump the image tag**

In `k8s/incus-control/deployment.yaml`, change `incus-control:v4` → `incus-control:v5`.

- [ ] **Step 2: Commit**

```bash
git add k8s/incus-control/deployment.yaml
git commit -m "chore(incus-control): bump image to :v5 (image browser)"
```

- [ ] **Step 3: (Controller) build, push, deploy, verify**

Controller runs (subagents cannot build/push/deploy):
```bash
podman build -t 192.168.1.156:5000/incus-control:v5 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v5
git push origin main
kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite
kubectl -n incus-control rollout status deploy/incus-control
```
Live-verify: Browse images → Remote tab loads (arch-filtered), search/type-filter work; "Use · Container"/"Use · VM" pre-fills the create dialog; create a small container from a browsed image; Local tab lists it after creation.

---

## Self-Review

**Spec coverage:**
- Remote catalog fetch + parse, container/VM detection, arch filter (spec §Backend) → Task 2 + arch map Task 1. ✔
- Local images via `listImages` + normalize (spec §Backend) → Task 3 + Task 1. ✔
- Read-only authed routes, unknown-server 404 (spec §Architecture/Security) → Task 4. ✔
- Create from local (fingerprint source) + validation, remote path unchanged (spec §Backend) → Task 5. ✔
- Modal with Remote/Local tabs, search, type filter, per-type Use, pre-fill create (spec §Frontend) → Task 6. ✔
- Injectable `fetchRemoteImages` + fake clientFactory testing; pure functions unit-tested (spec §Testing) → Tasks 1,2,4,5. ✔
- `:v5` deploy (spec §Deployment) → Task 7. ✔

**Non-goals honored:** no image delete/import, no multi-remote picker, manual alias create path preserved (Task 5 keeps the remote branch + `#c-image` fallback).

**Placeholder scan:** none; every step has complete code + expected output.

**Type consistency:** remote item `{ alias, os, release, variant, container, vm }` and local item `{ alias, os, release, arch, type, fingerprint, description }` are identical across Tasks 1/2/4 and the frontend renderers (Task 6). `fetchRemoteImages({ imageServer, arch })` signature matches between Task 2 (producer), Task 4 (route caller + test fake), and `createApp` default. `selectedImage` shape (`kind`/`alias`/`server`/`type` | `kind`/`fingerprint`/`type`) is consistent between the pick functions and the create submit (Task 6). Create body `imageFingerprint` matches between Task 5 (route) and Task 6 (frontend).
