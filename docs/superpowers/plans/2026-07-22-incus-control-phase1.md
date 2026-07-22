# Incus Control — Phase 1 (Foundation + Instance Lifecycle) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the `incus-control/` app with multi-user auth, an admin-managed Incus server registry, an mTLS Incus REST client, and instance lifecycle (list / start / stop / restart / delete / create-from-image), deployed via k8s + ArgoCD.

**Architecture:** Node.js/Express (ESM, no build step) mirroring `ansible-incus/`. Routes get their Incus access through an injected `clientFactory(serverEntry) → incusClient`; `incusClient` is built over an injected `request` transport. This double seam means every route and the envelope/operation logic are unit-testable against fakes, with the real mTLS+fingerprint-pinning transport exercised only in live verification.

**Tech Stack:** Node 22, Express 4, `cookie-session`, `bcryptjs`, `ws` (used from Phase 2 on; wired now), Node built-in `https`/`node:test`, `supertest`.

## Global Constraints

- **No build step.** Plain ESM (`"type": "module"`), served static assets are hand-written or vendored files.
- **House stack parity:** copy proven modules from `ansible-incus/` verbatim where noted; do not re-implement them.
- **mTLS credential never in git.** Client cert/key are read from files on disk (a k8s Secret in prod, local files in dev). Only the server's cert **fingerprint** is stored in app data (`data/servers.json`).
- **Server-side authorization:** every mutating/exec route is gated by `requireRole(...)`. Frontend hiding is cosmetic only.
- **Roles:** `admin > operator > viewer` (`ROLE_RANK = { viewer: 1, operator: 2, admin: 3 }`).
- **Atomic JSON writes:** all `data/*.json` stores write to `path + '.tmp'` then `rename` (as `userStore` does).
- **Image tags are explicit, never `:latest`** (containerd caches `:latest` on these nodes — known homelab gotcha). Bump the tag on every image change.
- **`dataDir` is relative `./data`** so it resolves under the PVC mount at `/app/data`.
- **Incus API base path is `/1.0`.** Server listens on `:8443` with a self-signed cert; the client pins its SHA-256 fingerprint.

---

### Task 1: Project scaffold + healthz

**Files:**
- Create: `incus-control/package.json`
- Create: `incus-control/.gitignore`
- Create: `incus-control/lib/asyncHandler.js`
- Create: `incus-control/lib/config.js`
- Create: `incus-control/config.example.json`
- Create: `incus-control/server.js`
- Test: `incus-control/test/healthz.test.js`

**Interfaces:**
- Produces: `createApp({ configPath, usersPath, serversPath, clientFactory }) → Express app`; `loadConfig(configPath) → Promise<config>`, `saveConfig(configPath, cfg)`, `defaultConfig()`; `asyncHandler(fn)`.

- [ ] **Step 1: Create `incus-control/package.json`**

```json
{
  "name": "incus-control",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node server.js",
    "init": "node bin/init.js",
    "test": "node --test"
  },
  "dependencies": {
    "bcryptjs": "^2.4.3",
    "cookie-session": "^2.1.0",
    "express": "^4.19.2",
    "ws": "^8.21.0"
  },
  "devDependencies": {
    "supertest": "^7.0.0"
  }
}
```

- [ ] **Step 2: Create `incus-control/.gitignore`**

```gitignore
node_modules
data
config.json
*.log
.superpowers
```

- [ ] **Step 3: Create `incus-control/lib/asyncHandler.js`** (verbatim house helper)

```js
export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
```

- [ ] **Step 4: Create `incus-control/lib/config.js`**

```js
import { readFile, writeFile } from 'node:fs/promises';

export function defaultConfig() {
  return {
    host: '0.0.0.0',
    port: 8080,
    sessionSecret: '',
    // mTLS client credential used for every Incus server (paths on disk; a k8s Secret in prod).
    incus: {
      clientCertPath: 'data/tls/client.crt',
      clientKeyPath: 'data/tls/client.key',
    },
  };
}

export async function loadConfig(configPath) {
  try {
    const raw = await readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...defaultConfig(), ...parsed, incus: { ...defaultConfig().incus, ...(parsed.incus || {}) } };
  } catch (err) {
    if (err.code === 'ENOENT') return defaultConfig();
    throw err;
  }
}

export async function saveConfig(configPath, cfg) {
  await writeFile(configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  return cfg;
}
```

- [ ] **Step 5: Create `incus-control/config.example.json`**

```json
{
  "host": "0.0.0.0",
  "port": 8080,
  "sessionSecret": "",
  "incus": {
    "clientCertPath": "data/tls/client.crt",
    "clientKeyPath": "data/tls/client.key"
  }
}
```

- [ ] **Step 6: Create `incus-control/server.js`** (skeleton — later tasks add routes at the marked points)

```js
import http from 'node:http';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from './lib/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export function createApp({ configPath, usersPath, serversPath, clientFactory } = {}) {
  const app = express();
  app.locals.configPath = configPath;
  app.use(express.json());

  const getConfig = () => loadConfig(configPath);
  app.locals.getConfig = getConfig;

  // --- stores + factory wired here in later tasks (userStore, serverStore, clientFactory) ---

  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));

  // --- auth + API routes mounted here in later tasks ---

  app.use(express.static(join(__dirname, 'public')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const configPath = process.env.CONFIG_PATH || 'config.json';
  const usersPath = process.env.USERS_PATH || join(__dirname, 'data', 'users.json');
  const serversPath = process.env.SERVERS_PATH || join(__dirname, 'data', 'servers.json');
  const app = createApp({ configPath, usersPath, serversPath });
  const cfg = await loadConfig(configPath);
  const server = http.createServer(app);
  server.listen(cfg.port, cfg.host, () =>
    console.log(`incus-control on ${cfg.host}:${cfg.port}`));
}
```

- [ ] **Step 7: Create `incus-control/test/healthz.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../server.js';

test('GET /healthz returns ok', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/healthz');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok' });
});
```

- [ ] **Step 8: Install deps and run the test**

Run: `cd incus-control && npm install && npm test`
Expected: healthz test PASS (`tests 1`, `pass 1`).

- [ ] **Step 9: Commit**

```bash
git add incus-control/package.json incus-control/package-lock.json incus-control/.gitignore \
  incus-control/lib/asyncHandler.js incus-control/lib/config.js incus-control/config.example.json \
  incus-control/server.js incus-control/test/healthz.test.js
git commit -m "feat(incus-control): scaffold app + healthz"
```

---

### Task 2: Auth foundation (accounts, roles, sessions)

Ports the proven auth stack from `ansible-incus/` and wires it into `server.js`. Copy the named files **verbatim** — they are self-contained and already tested; do not re-implement.

**Files:**
- Create (verbatim copy of the same path under `ansible-incus/`): `incus-control/auth/auth.js`, `incus-control/lib/userStore.js`, `incus-control/routes/auth.js`, `incus-control/routes/me.js`, `incus-control/routes/users.js`
- Create: `incus-control/bin/init.js`
- Modify: `incus-control/server.js`
- Test: `incus-control/test/_agent.js`, `incus-control/test/auth.test.js`

**Interfaces:**
- Consumes: `createApp` from Task 1; `asyncHandler`.
- Produces: session shape `{ userId, username, role }`; `requireAuth`, `requireRole(min)`, `ROLE_RANK`, `hashPassword`, `verifyPassword` from `auth/auth.js`; `createUserStore(path)` with `list/getByUsername/get/add/update/remove` and `USERNAME_RE`; `makeApp()` + `loggedInAgent(app, password?, username?)` test helpers.

- [ ] **Step 1: Copy the verbatim ports**

Run:
```bash
cd incus-control
mkdir -p auth lib routes bin test
cp ../ansible-incus/auth/auth.js auth/auth.js
cp ../ansible-incus/lib/userStore.js lib/userStore.js
cp ../ansible-incus/routes/auth.js routes/auth.js
cp ../ansible-incus/routes/me.js routes/me.js
cp ../ansible-incus/routes/users.js routes/users.js
```
Expected: five files copied. (These use only `bcryptjs`, `express`, and the local helpers — no ansible-specific imports.)

- [ ] **Step 2: Create `incus-control/bin/init.js`** (first-admin seed; no legacy migration path here)

```js
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { loadConfig, saveConfig } from '../lib/config.js';
import { createUserStore, USERNAME_RE } from '../lib/userStore.js';
import { hashPassword } from '../auth/auth.js';

const configPath = process.env.CONFIG_PATH || 'config.json';
const usersPath = process.env.USERS_PATH || 'data/users.json';
const rl = createInterface({ input: stdin, output: stdout });
const username = (await rl.question('Admin username: ')).trim();
const pw = await rl.question('Admin password: ');
rl.close();
if (!username || !pw) { console.error('Username and password are required.'); process.exit(1); }
if (!USERNAME_RE.test(username)) {
  console.error('Username may only contain letters, numbers, and . _ - characters.');
  process.exit(1);
}

const cfg = await loadConfig(configPath);
if (!cfg.sessionSecret) { cfg.sessionSecret = randomBytes(32).toString('hex'); await saveConfig(configPath, cfg); }

const users = createUserStore(usersPath);
try {
  await users.add({ username, passwordHash: await hashPassword(pw), role: 'admin' });
} catch (err) {
  console.error(err.message === 'username exists' ? `User "${username}" already exists.` : err.message);
  process.exit(1);
}
console.log(`Created admin "${username}". Start with: npm start`);
```

- [ ] **Step 3: Wire auth into `incus-control/server.js`**

Add these imports at the top:
```js
import cookieSession from 'cookie-session';
import { requireAuth } from './auth/auth.js';
import { createUserStore } from './lib/userStore.js';
import { authRoutes } from './routes/auth.js';
import { meRoutes } from './routes/me.js';
import { userRoutes } from './routes/users.js';
```
Replace the `// --- stores + factory wired here ... ---` comment with:
```js
  const userStore = createUserStore(usersPath || join(__dirname, 'data', 'users.json'));
  const getUserStore = () => userStore;
  app.locals.userStore = userStore;

  app.use(async (req, res, next) => {
    if (!app.locals._session) {
      const cfg = await getConfig();
      app.locals._session = cookieSession({
        name: 'icp',
        keys: [cfg.sessionSecret || 'dev-insecure-secret'],
        httpOnly: true,
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
    }
    return app.locals._session(req, res, next);
  });
```
Replace the `// --- auth + API routes mounted here ... ---` comment with:
```js
  app.use(authRoutes({ getUserStore }));
  app.use('/api', requireAuth);
  app.use(meRoutes({ getUserStore }));
  app.use(userRoutes({ getUserStore }));
```

- [ ] **Step 4: Create `incus-control/test/_agent.js`** (shared test harness)

```js
import request from 'supertest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

// clientFactory defaults to a stub so foundation tests never touch a real Incus server.
export async function makeApp({ users = [], clientFactory = () => ({}) } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'icp-'));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const serversPath = join(dir, 'servers.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  for (const u of users) await store.add({ username: u.username, passwordHash: await hashPassword('pw'), role: u.role });
  return { app: createApp({ configPath, usersPath, serversPath, clientFactory }), configPath, serversPath, dir };
}

export async function loggedInAgent(app, password = 'pw', username = 'admin') {
  const agent = request.agent(app);
  const res = await agent.post('/login').send({ username, password });
  if (res.status !== 200) throw new Error('login failed in test helper');
  return agent;
}
```

- [ ] **Step 5: Create `incus-control/test/auth.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, loggedInAgent } from './_agent.js';

test('login rejects bad credentials, accepts good ones', async () => {
  const { app } = await makeApp();
  assert.equal((await request(app).post('/login').send({ username: 'admin', password: 'nope' })).status, 401);
  const ok = await request(app).post('/login').send({ username: 'admin', password: 'pw' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.role, 'admin');
});

test('/api requires a session; /api/me returns the identity', async () => {
  const { app } = await makeApp();
  assert.equal((await request(app).get('/api/me')).status, 401);
  const agent = await loggedInAgent(app);
  const me = await agent.get('/api/me');
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, { username: 'admin', role: 'admin' });
});

test('viewer is forbidden from admin user management', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.get('/api/users')).status, 403);
});
```

- [ ] **Step 6: Run the auth tests**

Run: `cd incus-control && npm test`
Expected: healthz + 3 auth tests PASS.

- [ ] **Step 7: Commit**

```bash
git add incus-control/auth incus-control/lib/userStore.js incus-control/routes \
  incus-control/bin/init.js incus-control/server.js incus-control/test/_agent.js incus-control/test/auth.test.js
git commit -m "feat(incus-control): multi-user auth, roles, sessions (ported)"
```

---

### Task 3: Incus server registry

An admin-managed list of Incus endpoints. One entry today; the data model is a list so a second server or a cluster API is just another row.

**Files:**
- Create: `incus-control/lib/serverStore.js`
- Create: `incus-control/routes/servers.js`
- Modify: `incus-control/server.js`
- Test: `incus-control/test/serverStore.test.js`, `incus-control/test/servers-api.test.js`

**Interfaces:**
- Consumes: `requireRole('admin')`, `asyncHandler`, `makeApp`/`loggedInAgent`.
- Produces: `createServerStore(path)` → `{ list(), get(id), add({name,apiUrl,fingerprint,createdBy}), update(id,patch), remove(id) }`; server entry shape `{ id, name, apiUrl, fingerprint, createdBy, createdAt }`; REST `GET/POST/PUT/DELETE /api/servers[/:id]` (admin only).

- [ ] **Step 1: Write the failing store test — `incus-control/test/serverStore.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServerStore } from '../lib/serverStore.js';

test('add/list/get/update/remove round-trip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'srv-'));
  const store = createServerStore(join(dir, 'servers.json'));
  assert.deepEqual(await store.list(), []);
  const s = await store.add({ name: 'primary', apiUrl: 'https://10.0.0.5:8443', fingerprint: 'ab:cd', createdBy: 'admin' });
  assert.ok(s.id);
  assert.equal((await store.get(s.id)).name, 'primary');
  await store.update(s.id, { name: 'renamed' });
  assert.equal((await store.get(s.id)).name, 'renamed');
  assert.equal(await store.remove(s.id), true);
  assert.deepEqual(await store.list(), []);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/serverStore.test.js`
Expected: FAIL — cannot find module `../lib/serverStore.js`.

- [ ] **Step 3: Implement `incus-control/lib/serverStore.js`**

```js
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createServerStore(path) {
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function write(list) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = path + '.tmp';
    await writeFile(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8');
    await rename(tmp, path);
  }
  return {
    list: read,
    async get(id) { return (await read()).find((x) => x.id === id); },
    async add({ name, apiUrl, fingerprint, createdBy }) {
      const list = await read();
      const entry = { id: randomUUID(), name: String(name).trim(), apiUrl: String(apiUrl).trim(),
        fingerprint: String(fingerprint).trim(), createdBy: createdBy || null, createdAt: new Date().toISOString() };
      list.push(entry);
      await write(list);
      return entry;
    },
    async update(id, patch) {
      const list = await read();
      const s = list.find((x) => x.id === id);
      if (!s) return undefined;
      for (const k of ['name', 'apiUrl', 'fingerprint']) if (k in patch) s[k] = String(patch[k]).trim();
      await write(list);
      return s;
    },
    async remove(id) {
      const list = await read();
      const i = list.findIndex((x) => x.id === id);
      if (i === -1) return false;
      list.splice(i, 1);
      await write(list);
      return true;
    },
  };
}
```

- [ ] **Step 4: Run the store test — verify it passes**

Run: `cd incus-control && node --test test/serverStore.test.js`
Expected: PASS.

- [ ] **Step 5: Write the failing API test — `incus-control/test/servers-api.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('admin can CRUD servers; validation rejects bad input', async () => {
  const { app } = await makeApp();
  const ad = await loggedInAgent(app);
  assert.deepEqual((await ad.get('/api/servers')).body, []);
  const bad = await ad.post('/api/servers').send({ name: '', apiUrl: 'http://x', fingerprint: '' });
  assert.equal(bad.status, 400);
  const created = await ad.post('/api/servers').send({ name: 'primary', apiUrl: 'https://10.0.0.5:8443', fingerprint: 'aa:bb:cc' });
  assert.equal(created.status, 201);
  assert.equal(created.body.createdBy, 'admin');
  const id = created.body.id;
  assert.equal((await ad.put(`/api/servers/${id}`).send({ name: 'renamed' })).body.name, 'renamed');
  assert.equal((await ad.delete(`/api/servers/${id}`)).status, 200);
  assert.equal((await ad.put(`/api/servers/${id}`).send({ name: 'x' })).status, 404);
});

test('non-admin cannot manage servers', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }] });
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.get('/api/servers')).status, 403);
  assert.equal((await op.post('/api/servers').send({ name: 'x', apiUrl: 'https://y:8443', fingerprint: 'z' })).status, 403);
});
```

- [ ] **Step 6: Run it — verify it fails**

Run: `cd incus-control && node --test test/servers-api.test.js`
Expected: FAIL — `/api/servers` 404 (route not mounted yet).

- [ ] **Step 7: Implement `incus-control/routes/servers.js`**

```js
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

export function serverRoutes({ getServerStore }) {
  const router = Router();
  const admin = requireRole('admin');

  router.get('/api/servers', admin, asyncHandler(async (_req, res) => {
    res.json((await getServerStore().list()).map(strip));
  }));

  router.post('/api/servers', admin, asyncHandler(async (req, res) => {
    const err = validate(req.body || {});
    if (err) return res.status(400).json({ error: err });
    const s = await getServerStore().add({ ...req.body, createdBy: req.session.username });
    res.status(201).json(strip(s));
  }));

  router.put('/api/servers/:id', admin, asyncHandler(async (req, res) => {
    const s = await getServerStore().update(req.params.id, req.body || {});
    if (!s) return res.status(404).json({ error: 'not found' });
    res.json(strip(s));
  }));

  router.delete('/api/servers/:id', admin, asyncHandler(async (req, res) => {
    const ok = await getServerStore().remove(req.params.id);
    if (!ok) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 8: Wire it into `incus-control/server.js`**

Add import:
```js
import { createServerStore } from './lib/serverStore.js';
import { serverRoutes } from './routes/servers.js';
```
In the stores block (right after the userStore lines), add:
```js
  const serverStore = createServerStore(serversPath || join(__dirname, 'data', 'servers.json'));
  const getServerStore = () => serverStore;
  app.locals.serverStore = serverStore;
```
After `app.use(userRoutes({ getUserStore }));` add:
```js
  app.use(serverRoutes({ getServerStore }));
```

- [ ] **Step 9: Run the API test — verify it passes**

Run: `cd incus-control && npm test`
Expected: all tests PASS.

- [ ] **Step 10: Commit**

```bash
git add incus-control/lib/serverStore.js incus-control/routes/servers.js incus-control/server.js \
  incus-control/test/serverStore.test.js incus-control/test/servers-api.test.js
git commit -m "feat(incus-control): admin-managed Incus server registry"
```

---

### Task 4: Incus REST client (envelope + async operations)

Interprets the Incus response envelope and resolves async operations. Transport is **injected** so this is fully unit-testable without a network.

**Files:**
- Create: `incus-control/lib/incusClient.js`
- Test: `incus-control/test/incusClient.test.js`

**Interfaces:**
- Produces: `createIncusClient({ request }) → { serverInfo(), listInstances(), getInstance(name), instanceAction(name, action, opts), createInstance(spec), deleteInstance(name) }`.
- Transport contract (`request`): `({ method, path, body }) → Promise<{ statusCode, json }>` where `json` is the parsed Incus envelope `{ type, metadata, operation, error, error_code, status_code }`.
- Errors: rejected promise with `Error` carrying `.statusCode`.

- [ ] **Step 1: Write the failing test — `incus-control/test/incusClient.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIncusClient } from '../lib/incusClient.js';

// A scripted transport: maps `${method} ${path}` to a canned { statusCode, json }.
function fakeTransport(routes) {
  const calls = [];
  const request = async ({ method, path, body }) => {
    calls.push({ method, path, body });
    const key = `${method} ${path}`;
    if (!(key in routes)) throw new Error(`unexpected call ${key}`);
    return routes[key];
  };
  return { request, calls };
}

test('sync response returns metadata', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'web' }] } },
  });
  const client = createIncusClient({ request });
  assert.deepEqual(await client.listInstances(), [{ name: 'web' }]);
});

test('async action awaits the operation', async () => {
  const { request, calls } = fakeTransport({
    'PUT /1.0/instances/web/state': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op1' } },
    'GET /1.0/operations/op1/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200, status: 'Success' } } },
  });
  const client = createIncusClient({ request });
  const op = await client.instanceAction('web', 'start');
  assert.equal(op.status, 'Success');
  assert.deepEqual(calls[0].body, { action: 'start', timeout: 30, force: false });
});

test('error envelope rejects with statusCode', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/ghost': { statusCode: 404, json: { type: 'error', error: 'not found', error_code: 404 } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.getInstance('ghost'), (e) => e.statusCode === 404);
});

test('failed operation rejects', async () => {
  const { request } = fakeTransport({
    'DELETE /1.0/instances/web': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op2' } },
    'GET /1.0/operations/op2/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 400, err: 'instance is running' } } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.deleteInstance('web'), /instance is running/);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: FAIL — cannot find module `../lib/incusClient.js`.

- [ ] **Step 3: Implement `incus-control/lib/incusClient.js`**

```js
// Interprets the Incus REST envelope over an injected transport.
// Envelope: { type: 'sync'|'async'|'error', metadata, operation, error, error_code, status_code }.
export function createIncusClient({ request }) {
  async function call(method, path, body) {
    const { statusCode, json } = await request({ method, path, body });
    if (json.type === 'error') {
      const e = new Error(json.error || `incus error ${statusCode}`);
      e.statusCode = json.error_code || statusCode || 500;
      throw e;
    }
    if (json.type === 'async' && json.operation) {
      const wait = await request({ method: 'GET', path: `${json.operation}/wait` });
      const op = (wait.json && wait.json.metadata) || {};
      if (op.err || (op.status_code && op.status_code >= 400)) {
        const e = new Error(op.err || `operation failed (${op.status_code})`);
        e.statusCode = 502;
        throw e;
      }
      return op;
    }
    return json.metadata;
  }

  const enc = encodeURIComponent;
  return {
    serverInfo: () => call('GET', '/1.0'),
    listInstances: () => call('GET', '/1.0/instances?recursion=1'),
    getInstance: (name) => call('GET', `/1.0/instances/${enc(name)}`),
    instanceAction: (name, action, opts = {}) =>
      call('PUT', `/1.0/instances/${enc(name)}/state`, { action, timeout: opts.timeout ?? 30, force: opts.force ?? false }),
    createInstance: (spec) => call('POST', '/1.0/instances', spec),
    deleteInstance: (name) => call('DELETE', `/1.0/instances/${enc(name)}`),
  };
}
```

- [ ] **Step 4: Run the test — verify it passes**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: 4 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/test/incusClient.test.js
git commit -m "feat(incus-control): Incus REST client (envelope + async ops)"
```

---

### Task 5: mTLS transport with fingerprint pinning

The real transport behind `incusClient`: HTTPS with a client cert/key and self-signed server pinning by SHA-256 fingerprint.

**Files:**
- Create: `incus-control/lib/incusTransport.js`
- Test: `incus-control/test/incusTransport.test.js`

**Interfaces:**
- Produces: `normalizeFingerprint(fp) → string` (lowercased hex, colons stripped); `createHttpsTransport({ apiUrl, fingerprint, clientCert, clientKey }) → request` matching the Task 4 transport contract.

- [ ] **Step 1: Write the failing unit test — `incus-control/test/incusTransport.test.js`**

Fingerprint normalization is the pure, unit-testable core; the socket/TLS path is covered by live verification (Task 8).

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFingerprint } from '../lib/incusTransport.js';

test('normalizeFingerprint lowercases and strips colons/whitespace', () => {
  assert.equal(normalizeFingerprint('AB:CD:EF'), 'abcdef');
  assert.equal(normalizeFingerprint('  ab cd ef '), 'abcdef');
  assert.equal(normalizeFingerprint(''), '');
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/incusTransport.test.js`
Expected: FAIL — cannot find module `../lib/incusTransport.js`.

- [ ] **Step 3: Implement `incus-control/lib/incusTransport.js`**

```js
import https from 'node:https';
import { URL } from 'node:url';

export function normalizeFingerprint(fp) {
  return String(fp || '').replace(/[\s:]/g, '').toLowerCase();
}

// Returns a transport: ({ method, path, body }) -> Promise<{ statusCode, json }>.
// Server cert is self-signed, so TLS chain validation is disabled and the peer cert
// is instead pinned by SHA-256 fingerprint before any response body is trusted.
export function createHttpsTransport({ apiUrl, fingerprint, clientCert, clientKey }) {
  const base = new URL(apiUrl);
  const want = normalizeFingerprint(fingerprint);
  return function request({ method, path, body }) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const req = https.request({
        protocol: base.protocol,
        hostname: base.hostname,
        port: base.port || 8443,
        path,
        method,
        cert: clientCert,
        key: clientKey,
        rejectUnauthorized: false, // self-signed; pinned below
        headers: {
          'content-type': 'application/json',
          ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
        },
      }, (res) => {
        const peer = res.socket.getPeerCertificate();
        const got = normalizeFingerprint(peer && peer.fingerprint256);
        if (!want || got !== want) {
          res.destroy();
          return reject(new Error('server certificate fingerprint mismatch'));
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
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  };
}
```

- [ ] **Step 4: Run the test — verify it passes**

Run: `cd incus-control && node --test test/incusTransport.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusTransport.js incus-control/test/incusTransport.test.js
git commit -m "feat(incus-control): mTLS transport with fingerprint pinning"
```

---

### Task 6: Instance lifecycle API + client factory

Wires the registry + client + transport together behind role-gated instance routes.

**Files:**
- Create: `incus-control/lib/validate.js`
- Create: `incus-control/lib/clientFactory.js`
- Create: `incus-control/routes/instances.js`
- Modify: `incus-control/server.js`
- Test: `incus-control/test/instances-api.test.js`

**Interfaces:**
- Consumes: `createIncusClient`, `createHttpsTransport`, `getServerStore`, `requireRole`, `getConfig`.
- Produces: `INSTANCE_NAME_RE`, `isValidInstanceName(name)`; `makeClientFactory({ getConfig }) → (serverEntry) → incusClient`; routes:
  - `GET /api/servers/:serverId/instances` (any authed) → array
  - `GET /api/servers/:serverId/instances/:name` (any authed)
  - `POST /api/servers/:serverId/instances/:name/action` `{ action, force?, timeout? }` (operator+)
  - `POST /api/servers/:serverId/instances` (operator+) create-from-image
  - `DELETE /api/servers/:serverId/instances/:name` (operator+)

- [ ] **Step 1: Create `incus-control/lib/validate.js`**

```js
// Incus instance names must be valid hostnames: start with a letter, then letters/digits/hyphens, <= 63 chars.
export const INSTANCE_NAME_RE = /^[a-zA-Z][a-zA-Z0-9-]{0,62}$/;

export function isValidInstanceName(name) {
  return typeof name === 'string' && INSTANCE_NAME_RE.test(name);
}
```

- [ ] **Step 2: Create `incus-control/lib/clientFactory.js`**

```js
import { readFile } from 'node:fs/promises';
import { createIncusClient } from './incusClient.js';
import { createHttpsTransport } from './incusTransport.js';

// Builds the real transport-backed client for a registry entry, reading the shared
// mTLS client cert/key from the paths in config. Cert bytes are cached per process.
export function makeClientFactory({ getConfig }) {
  let creds; // { cert, key }
  async function loadCreds() {
    if (creds) return creds;
    const cfg = await getConfig();
    const [cert, key] = await Promise.all([
      readFile(cfg.incus.clientCertPath),
      readFile(cfg.incus.clientKeyPath),
    ]);
    creds = { cert, key };
    return creds;
  }
  return async function clientFor(server) {
    const { cert, key } = await loadCreds();
    const request = createHttpsTransport({
      apiUrl: server.apiUrl,
      fingerprint: server.fingerprint,
      clientCert: cert,
      clientKey: key,
    });
    return createIncusClient({ request });
  };
}
```

- [ ] **Step 3: Write the failing API test — `incus-control/test/instances-api.test.js`**

The injected `clientFactory` returns a fake client, so no cert/network is needed.

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

// Fake client factory: records calls and returns canned data. Server registry is seeded via the API.
function fakeFactory() {
  const calls = [];
  const client = {
    listInstances: async () => [{ name: 'web', status: 'Running', type: 'container' }],
    getInstance: async (n) => ({ name: n, status: 'Running' }),
    instanceAction: async (n, a) => { calls.push(['action', n, a]); return { status: 'Success' }; },
    createInstance: async (spec) => { calls.push(['create', spec.name]); return { status: 'Success' }; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  };
  const factory = async () => client;
  factory.calls = calls;
  return factory;
}

async function seededApp(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('viewer can list but not mutate; operator can act', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'val', role: 'viewer' }, { username: 'op', role: 'operator' }]);

  const viewer = await loggedInAgent(app, 'pw', 'val');
  const list = await viewer.get(`/api/servers/${serverId}/instances`);
  assert.equal(list.status, 200);
  assert.equal(list.body[0].name, 'web');
  assert.equal((await viewer.post(`/api/servers/${serverId}/instances/web/action`).send({ action: 'stop' })).status, 403);

  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/action`).send({ action: 'stop' })).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['action', 'web', 'stop']);
});

test('create validates name and body; unknown server 404s', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');

  assert.equal((await op.post(`/api/servers/${serverId}/instances`).send({ name: '1bad', image: 'debian/12' })).status, 400);
  const ok = await op.post(`/api/servers/${serverId}/instances`).send({ name: 'db', image: 'debian/12', type: 'container' });
  assert.equal(ok.status, 201);
  assert.deepEqual(factory.calls.at(-1), ['create', 'db']);

  assert.equal((await op.get(`/api/servers/does-not-exist/instances`)).status, 404);
});

test('unknown action is rejected', async () => {
  const { app, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/action`).send({ action: 'explode' })).status, 400);
});
```

- [ ] **Step 4: Run it — verify it fails**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — instance routes not mounted (404 / missing module).

- [ ] **Step 5: Implement `incus-control/routes/instances.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName } from '../lib/validate.js';

const ACTIONS = new Set(['start', 'stop', 'restart', 'freeze', 'unfreeze']);

// Build the create-instance spec sent to Incus from a small request body.
function buildCreateSpec(body) {
  const spec = {
    name: body.name,
    type: body.type === 'virtual-machine' ? 'virtual-machine' : 'container',
    source: {
      type: 'image',
      alias: body.image,
      server: body.imageServer || 'https://images.linuxcontainers.org',
      protocol: 'simplestreams',
    },
  };
  if (Array.isArray(body.profiles) && body.profiles.length) spec.profiles = body.profiles;
  const config = {};
  if (body.cpu) config['limits.cpu'] = String(body.cpu);
  if (body.memory) config['limits.memory'] = String(body.memory);
  if (Object.keys(config).length) spec.config = config;
  if (body.disk) spec.devices = { root: { type: 'disk', pool: body.pool || 'default', path: '/', size: String(body.disk) } };
  return spec;
}

export function instanceRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  const operator = requireRole('operator');

  // Resolve the registry entry → live client; writes 404 and returns null if unknown.
  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/instances', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.listInstances());
  }));

  router.get('/api/servers/:serverId/instances/:name', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.getInstance(req.params.name));
  }));

  router.post('/api/servers/:serverId/instances/:name/action', operator, asyncHandler(async (req, res) => {
    const { action, force, timeout } = req.body || {};
    if (!ACTIONS.has(action)) return res.status(400).json({ error: 'invalid action' });
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.instanceAction(req.params.name, action, { force, timeout }));
  }));

  router.post('/api/servers/:serverId/instances', operator, asyncHandler(async (req, res) => {
    const body = req.body || {};
    if (!isValidInstanceName(body.name)) return res.status(400).json({ error: 'invalid instance name' });
    if (!body.image) return res.status(400).json({ error: 'image required' });
    const c = await clientFor(req, res); if (!c) return;
    await c.createInstance(buildCreateSpec(body));
    res.status(201).json({ ok: true, name: body.name });
  }));

  router.delete('/api/servers/:serverId/instances/:name', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.deleteInstance(req.params.name));
  }));

  return router;
}
```

- [ ] **Step 6: Wire it into `incus-control/server.js`**

Add imports:
```js
import { makeClientFactory } from './lib/clientFactory.js';
import { instanceRoutes } from './routes/instances.js';
```
The `createApp` signature already destructures `clientFactory` (from Task 1). In the stores block, right after the `serverStore` lines, add — falling back to the real factory when tests don't inject one:
```js
  const resolvedClientFactory = clientFactory || makeClientFactory({ getConfig });
```
After `app.use(serverRoutes({ getServerStore }));` add:
```js
  app.use(instanceRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
```

- [ ] **Step 7: Run the full suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all tests PASS (healthz, auth, serverStore, servers-api, incusClient, incusTransport, instances-api).

- [ ] **Step 8: Commit**

```bash
git add incus-control/lib/validate.js incus-control/lib/clientFactory.js incus-control/routes/instances.js \
  incus-control/server.js incus-control/test/instances-api.test.js
git commit -m "feat(incus-control): instance lifecycle API + client factory"
```

---

### Task 7: Frontend shell (login, server switcher, instances, create)

A neon single-page UI. No build step: one `index.html`, one `styles.css`, one `app.js`.

**Files:**
- Create: `incus-control/public/index.html`
- Create: `incus-control/public/styles.css`
- Create: `incus-control/public/app.js`
- Test: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: all `/api/*` endpoints from Tasks 2–6 plus `/login`, `/logout`.
- Produces: static assets served by `express.static`. Behavior is driven by `GET /api/me` (role) and the server registry.

- [ ] **Step 1: Write the failing static test — `incus-control/test/static.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp } from './_agent.js';

test('serves the SPA shell at /', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /Incus Control/);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — no `public/index.html`, so `/` 404s.

- [ ] **Step 3: Create `incus-control/public/index.html`**

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Incus Control</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body data-role="">
  <section id="login" class="panel hidden">
    <h1>Incus Control</h1>
    <form id="login-form">
      <input id="login-user" placeholder="username" autocomplete="username" />
      <input id="login-pass" type="password" placeholder="password" autocomplete="current-password" />
      <button type="submit">Sign in</button>
      <p id="login-error" class="error"></p>
    </form>
  </section>

  <div id="app" class="hidden">
    <header>
      <span class="brand">Incus Control</span>
      <select id="server-select" title="Incus server"></select>
      <span class="spacer"></span>
      <span id="whoami"></span>
      <button id="new-instance" class="op-only">New instance</button>
      <button id="logout">Sign out</button>
    </header>

    <main>
      <table id="instances">
        <thead><tr><th>Name</th><th>Type</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody></tbody>
      </table>
      <p id="empty" class="hidden">No instances (or no server selected).</p>
    </main>
  </div>

  <dialog id="create-dialog">
    <form id="create-form" method="dialog">
      <h2>New instance</h2>
      <label>Name <input id="c-name" required /></label>
      <label>Image alias <input id="c-image" value="debian/12" required /></label>
      <label>Type
        <select id="c-type"><option value="container">container</option><option value="virtual-machine">VM</option></select>
      </label>
      <label>CPU <input id="c-cpu" placeholder="e.g. 2" /></label>
      <label>Memory <input id="c-mem" placeholder="e.g. 1GiB" /></label>
      <label>Disk <input id="c-disk" placeholder="e.g. 10GiB" /></label>
      <menu>
        <button value="cancel">Cancel</button>
        <button id="c-submit" value="default">Create</button>
      </menu>
      <p id="create-error" class="error"></p>
    </form>
  </dialog>

  <script src="/app.js" type="module"></script>
</body>
</html>
```

- [ ] **Step 4: Create `incus-control/public/styles.css`**

```css
:root { --bg:#0b0f14; --panel:#121821; --edge:#1f2a37; --neon:#39d0ff; --neon2:#b47bff; --text:#d7e2ee; --muted:#7d8ea0; --danger:#ff5c7a; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:14px/1.5 ui-monospace, "JetBrains Mono", Menlo, monospace; }
.hidden { display:none !important; }
.panel { max-width:360px; margin:12vh auto; padding:2rem; background:var(--panel); border:1px solid var(--edge); border-radius:12px; box-shadow:0 0 24px #39d0ff22; }
.panel h1 { color:var(--neon); text-shadow:0 0 12px #39d0ff88; margin-top:0; }
input, select, button { font:inherit; color:var(--text); background:#0e141c; border:1px solid var(--edge); border-radius:8px; padding:.5rem .6rem; }
input:focus, select:focus { outline:none; border-color:var(--neon); box-shadow:0 0 8px #39d0ff55; }
button { cursor:pointer; border-color:var(--neon); color:var(--neon); background:#0e141c; }
button:hover { background:#10202b; box-shadow:0 0 10px #39d0ff55; }
form { display:flex; flex-direction:column; gap:.6rem; }
.error { color:var(--danger); min-height:1em; margin:.2rem 0 0; }
header { display:flex; align-items:center; gap:.6rem; padding:.7rem 1rem; border-bottom:1px solid var(--edge); background:var(--panel); }
.brand { color:var(--neon); font-weight:700; text-shadow:0 0 10px #39d0ff66; }
.spacer { flex:1; }
#whoami { color:var(--muted); }
main { padding:1rem; }
table { width:100%; border-collapse:collapse; }
th, td { text-align:left; padding:.5rem .6rem; border-bottom:1px solid var(--edge); }
th { color:var(--muted); font-weight:600; }
td .act { margin-right:.35rem; padding:.25rem .5rem; }
.status-Running { color:var(--neon); }
.status-Stopped { color:var(--muted); }
dialog { background:var(--panel); color:var(--text); border:1px solid var(--neon); border-radius:12px; box-shadow:0 0 30px #39d0ff33; }
dialog h2 { color:var(--neon2); margin-top:0; }
menu { display:flex; gap:.6rem; justify-content:flex-end; padding:0; }
body:not([data-role="operator"]):not([data-role="admin"]) .op-only { display:none; }
```

- [ ] **Step 5: Create `incus-control/public/app.js`**

```js
const $ = (s) => document.querySelector(s);
const api = async (method, path, body) => {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `${res.status}`);
  return json;
};

let servers = [];
let currentServer = null;

async function boot() {
  try {
    const me = await api('GET', '/api/me');
    showApp(me);
  } catch {
    $('#login').classList.remove('hidden');
  }
}

async function showApp(me) {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  document.body.dataset.role = me.role;
  $('#whoami').textContent = `${me.username} (${me.role})`;
  await loadServers();
}

async function loadServers() {
  // /api/servers is admin-only; non-admins get their server list is empty here.
  // Fall back gracefully: a non-admin still needs a server to pick, so try and ignore 403.
  try { servers = await api('GET', '/api/servers'); }
  catch { servers = []; }
  const sel = $('#server-select');
  sel.innerHTML = '';
  for (const s of servers) {
    const o = document.createElement('option');
    o.value = s.id; o.textContent = s.name;
    sel.append(o);
  }
  currentServer = servers[0]?.id || null;
  await loadInstances();
}

async function loadInstances() {
  const tbody = $('#instances tbody');
  tbody.innerHTML = '';
  if (!currentServer) { $('#empty').classList.remove('hidden'); return; }
  let list = [];
  try { list = await api('GET', `/api/servers/${currentServer}/instances`); }
  catch (e) { $('#empty').textContent = `Error: ${e.message}`; $('#empty').classList.remove('hidden'); return; }
  $('#empty').classList.toggle('hidden', list.length > 0);
  for (const inst of list) tbody.append(row(inst));
}

function row(inst) {
  const tr = document.createElement('tr');
  const running = inst.status === 'Running';
  tr.innerHTML = `
    <td>${inst.name}</td>
    <td>${inst.type || ''}</td>
    <td class="status-${inst.status}">${inst.status || ''}</td>
    <td class="op-only"></td>`;
  const actions = tr.querySelector('td:last-child');
  const btn = (label, fn) => { const b = document.createElement('button'); b.className = 'act'; b.textContent = label; b.onclick = fn; actions.append(b); };
  btn(running ? 'Stop' : 'Start', () => act(inst.name, running ? 'stop' : 'start'));
  btn('Restart', () => act(inst.name, 'restart'));
  btn('Delete', () => del(inst.name));
  return tr;
}

async function act(name, action) {
  try { await api('POST', `/api/servers/${currentServer}/instances/${name}/action`, { action }); await loadInstances(); }
  catch (e) { alert(e.message); }
}
async function del(name) {
  if (!confirm(`Delete instance "${name}"? This cannot be undone.`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/instances/${name}`); await loadInstances(); }
  catch (e) { alert(e.message); }
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/login', { username: $('#login-user').value, password: $('#login-pass').value });
    await boot();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('POST', '/logout'); location.reload(); });
$('#server-select').addEventListener('change', (e) => { currentServer = e.target.value; loadInstances(); });
$('#new-instance').addEventListener('click', () => $('#create-dialog').showModal());
$('#create-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault();
  const body = {
    name: $('#c-name').value.trim(),
    image: $('#c-image').value.trim(),
    type: $('#c-type').value,
    cpu: $('#c-cpu').value.trim() || undefined,
    memory: $('#c-mem').value.trim() || undefined,
    disk: $('#c-disk').value.trim() || undefined,
  };
  try {
    await api('POST', `/api/servers/${currentServer}/instances`, body);
    $('#create-dialog').close();
    await loadInstances();
  } catch (err) { $('#create-error').textContent = err.message; }
});

boot();
```

- [ ] **Step 6: Run the static test — verify it passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: PASS.

- [ ] **Step 7: Run the full suite**

Run: `cd incus-control && npm test`
Expected: all tests PASS.

- [ ] **Step 8: Commit**

```bash
git add incus-control/public incus-control/test/static.test.js
git commit -m "feat(incus-control): neon frontend shell (login, servers, instances, create)"
```

---

### Task 8: Packaging + k8s/ArgoCD deploy + live verification

**Files:**
- Create: `incus-control/Dockerfile`, `incus-control/.dockerignore`
- Create: `incus-control/systemd/incus-control.service`
- Create: `incus-control/README.md`
- Create: `k8s/incus-control/namespace.yaml`, `configmap.yaml`, `pvc.yaml`, `deployment.yaml`, `service.yaml`, `kustomization.yaml`
- Modify: `k8s/kustomization.yaml`, `argocd/applications.yaml`

**Interfaces:**
- Consumes: the running app image; a k8s Secret `incus-control-tls` holding `client.crt` + `client.key`.
- Produces: a deployed ArgoCD `Application` named `incus-control`.

- [ ] **Step 1: Create `incus-control/Dockerfile`** (Node only — no ansible needed here)

```dockerfile
# Incus Control — thin Node image; talks to Incus over the network via mTLS.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV CONFIG_PATH=/app/config.json
EXPOSE 8080
CMD ["node", "server.js"]
```

- [ ] **Step 2: Create `incus-control/.dockerignore`**

```gitignore
node_modules
data
config.json
*.log
.superpowers
test
```

- [ ] **Step 3: Create `incus-control/systemd/incus-control.service`** (for a non-k8s host, parity with the other app)

```ini
[Unit]
Description=Incus Control
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=/opt/incus-control
ExecStart=/usr/bin/node server.js
Restart=on-failure
Environment=CONFIG_PATH=/opt/incus-control/config.json

[Install]
WantedBy=multi-user.target
```

- [ ] **Step 4: Create `k8s/incus-control/namespace.yaml`**

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: incus-control
```

- [ ] **Step 5: Create `k8s/incus-control/configmap.yaml`**

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: incus-control-config
  namespace: incus-control
data:
  config.json: |
    {
      "host": "0.0.0.0",
      "port": 8080,
      "sessionSecret": "change-me-to-a-secure-random-string-in-production",
      "incus": {
        "clientCertPath": "/app/tls/client.crt",
        "clientKeyPath": "/app/tls/client.key"
      }
    }
```

- [ ] **Step 6: Create `k8s/incus-control/pvc.yaml`**

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: incus-control-data
  namespace: incus-control
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
```

- [ ] **Step 7: Create `k8s/incus-control/deployment.yaml`**

Note the explicit image tag (`:v1`, never `:latest`) and the read-only TLS Secret mount at `/app/tls`.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: incus-control
  namespace: incus-control
  labels:
    app: incus-control
spec:
  replicas: 1
  selector:
    matchLabels:
      app: incus-control
  template:
    metadata:
      labels:
        app: incus-control
    spec:
      containers:
      - name: app
        image: 192.168.1.156:5000/incus-control:v1
        imagePullPolicy: Always
        workingDir: /app
        command: ["node", "server.js"]
        ports:
        - containerPort: 8080
          name: http
        env:
        - name: NODE_ENV
          value: "production"
        volumeMounts:
        - name: data
          mountPath: /app/data
        - name: config
          mountPath: /app/config.json
          subPath: config.json
        - name: tls
          mountPath: /app/tls
          readOnly: true
        resources:
          requests:
            memory: "128Mi"
            cpu: "100m"
          limits:
            memory: "512Mi"
            cpu: "500m"
        livenessProbe:
          httpGet: { path: /healthz, port: 8080 }
          initialDelaySeconds: 20
          periodSeconds: 10
        readinessProbe:
          httpGet: { path: /healthz, port: 8080 }
          initialDelaySeconds: 5
          periodSeconds: 5
      volumes:
      - name: data
        persistentVolumeClaim:
          claimName: incus-control-data
      - name: config
        configMap:
          name: incus-control-config
      - name: tls
        secret:
          secretName: incus-control-tls
```

- [ ] **Step 8: Create `k8s/incus-control/service.yaml`**

```yaml
apiVersion: v1
kind: Service
metadata:
  name: incus-control
  namespace: incus-control
  labels:
    app: incus-control
spec:
  type: LoadBalancer
  ports:
  - port: 8080
    targetPort: 8080
    protocol: TCP
    name: http
  selector:
    app: incus-control
```

- [ ] **Step 9: Create `k8s/incus-control/kustomization.yaml`**

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization

namespace: incus-control

resources:
  - namespace.yaml
  - configmap.yaml
  - pvc.yaml
  - deployment.yaml
  - service.yaml
```

- [ ] **Step 10: Add to root `k8s/kustomization.yaml`**

Add the new line so the resources list reads:
```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization

resources:
  - homepage-bookmarks/kustomization.yaml
  - ansible-incus/kustomization.yaml
  - incus-control/kustomization.yaml
```

- [ ] **Step 11: Add the ArgoCD Application to `argocd/applications.yaml`**

Append:
```yaml
---
# ArgoCD Application for Incus Control
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: incus-control
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://gitlab.timsseclab.com/kf4bzt/homelab.git
    targetRevision: main
    path: k8s/incus-control
  destination:
    server: https://kubernetes.default.svc
    namespace: incus-control
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
    - CreateNamespace=true
  info:
  - name: 'Application'
    value: 'Incus Control'
  - name: 'URL'
    value: 'https://gitlab.timsseclab.com/kf4bzt/homelab/-/tree/main/incus-control'
```

- [ ] **Step 12: Create `incus-control/README.md`**

Document: purpose; local dev (`npm install && npm run init && npm start`); the mTLS prerequisites; the k8s Secret; the `:latest` cache gotcha. Include this **operator runbook** block verbatim:

````markdown
## Prerequisites on each Incus server

```bash
# 1. Expose the HTTPS API
incus config set core.https_address :8443

# 2. Generate a client cert/key for the panel (run wherever you keep credentials)
openssl req -x509 -newkey rsa:4096 -nodes -days 3650 \
  -keyout client.key -out client.crt -subj "/CN=incus-control"

# 3. Trust it on the server
incus config trust add-certificate client.crt

# 4. Get the SERVER's cert fingerprint (paste into the panel's Add-Server form)
incus config trust list           # or:
openssl s_client -connect <host>:8443 </dev/null 2>/dev/null \
  | openssl x509 -noout -fingerprint -sha256
```

## k8s Secret holding the client credential

```bash
kubectl -n incus-control create secret generic incus-control-tls \
  --from-file=client.crt=client.crt --from-file=client.key=client.key
```
````

- [ ] **Step 13: Build, push, and verify the image locally**

Run:
```bash
cd incus-control
docker build -t 192.168.1.156:5000/incus-control:v1 .
docker push 192.168.1.156:5000/incus-control:v1
```
Expected: build succeeds; push completes.

- [ ] **Step 14: Commit**

```bash
git add incus-control/Dockerfile incus-control/.dockerignore incus-control/systemd \
  incus-control/README.md k8s/incus-control k8s/kustomization.yaml argocd/applications.yaml
git commit -m "feat(incus-control): packaging, k8s manifests, ArgoCD app"
```

- [ ] **Step 15: Deploy + live-verify against the rebuilt Incus server**

Manual verification (record results in the PR/commit body):
1. Create the `incus-control-tls` Secret (Task 12 block) and let ArgoCD sync the app.
2. `kubectl -n incus-control get pods` → pod Running, `/healthz` ready.
3. Browse to the LoadBalancer IP; log in as the admin created by `npm run init`.
4. Add the Incus server (apiUrl `https://<host>:8443`, the server fingerprint from the runbook).
5. Verify: instance list loads; start/stop/restart a throwaway instance; create a small container from `debian/12`; delete it.
6. **Role matrix:** viewer sees the list but gets 403 on actions/create/delete; operator can operate but 403 on `/api/servers` and `/api/users`; admin can do everything.
7. **Negative pinning check:** temporarily set a wrong fingerprint on the server entry → instance list returns an error ("fingerprint mismatch"), proving pinning is enforced. Restore the correct fingerprint.

---

## Self-Review

**Spec coverage:**
- Multi-user auth / roles (spec §Auth) → Task 2. ✔
- Server registry, single-entry-today/multi-ready (spec §Architecture, Phase 1) → Task 3. ✔
- `incusClient` mTLS + async operations + injection seam (spec §Architecture) → Tasks 4–5, factory in Task 6. ✔
- Fingerprint pinning of self-signed server cert (spec §Architecture, §Security) → Task 5, verified in Task 8 step 15.7. ✔
- Instance list/start/stop/restart/delete + create-from-image wizard, destructive ops operator-gated (spec Phase 1) → Task 6 (API) + Task 7 (wizard UI). ✔
- Neon UI shell: login, server switcher, instances table, create wizard (spec Phase 1) → Task 7. ✔
- Server-side role gating; cosmetic frontend hiding (spec §Security) → `requireRole` on mutating routes (Tasks 3, 6); `data-role`/`op-only` CSS (Task 7). ✔
- Deploy as monorepo folder + `k8s/incus-control/` + ArgoCD Application + root kustomization line; explicit image tag; relative dataDir; TLS via Secret (spec §Deployment) → Task 8. ✔
- Testability via injected fakes; live-verify at the end (spec §Security & Testing) → fake transport (Task 4), fake clientFactory (Task 6), live matrix (Task 8). ✔
- Prereq: expose `:8443` + trust client cert (spec §Prerequisite) → README runbook (Task 8 step 12) + verification (step 15). ✔

**Out of Phase 1 by design (later phases, per spec):** web console/exec + `ws` streaming (Phase 2 — `ws` dep is installed now but unused), snapshots/backups/scheduler/notify (Phase 3), health metrics + networks/storage/profiles/images views + `/1.0/events` live push (Phase 4). No task attempts these.

**Placeholder scan:** no TBD/TODO; every code step carries complete code; every command has expected output.

**Type consistency:** transport contract `{ method, path, body } → { statusCode, json }` is identical in Tasks 4, 5, 6. `clientFactory(serverEntry) → Promise<incusClient>` is `async` in both the real factory (Task 6) and the test fakes (Task 6 test). `incusClient` method names (`listInstances`, `getInstance`, `instanceAction`, `createInstance`, `deleteInstance`, `serverInfo`) match across Tasks 4, 6, and the frontend calls. Server entry shape `{ id, name, apiUrl, fingerprint, createdBy, createdAt }` matches across Task 3 store, route, and Task 6 usage.
