# Multi-User Accounts (Roles) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single shared password with individual accounts and three roles (admin / operator / viewer) on a shared workspace, with per-route authorization, run/schedule attribution, user management, and a seamless migration of the existing password to an `admin` account.

**Architecture:** A file-backed `userStore` (`data/users.json`) holds `{id,username,passwordHash,role}`. Login is by username+password; the session carries `{userId,username,role}`. A `requireRole(minRole)` middleware ranks roles (admin>operator>viewer) and is applied per-handler by HTTP method across the existing routers. A `routes/users.js` gives admins CRUD over users (with last-admin / self-delete guards). The frontend logs in by username, fetches `GET /api/me`, and shows/hides controls by role (server guards are the real enforcement). On startup an empty user store + legacy `config.passwordHash` seeds an `admin` user.

**Tech Stack:** Node.js 24 (ESM), Express 4, `bcryptjs` (existing). No new dependencies. Tests: `node:test` + `supertest` with the existing injected-fake harness.

## Global Constraints

- **App root:** `ansible-incus/` (paths relative to it). ES modules. No new npm dependencies.
- **Roles & rank:** `viewer(1) < operator(2) < admin(3)`. `requireRole(min)` → `403 {error:'forbidden'}` below threshold.
- **Session shape:** `{ userId, username, role }` (replaces the bare `authed` flag). Signed `httpOnly`, `SameSite=Strict` cookie (unchanged).
- **Login:** `POST /login {username,password}` — username matched **case-insensitively**; unknown user or bad password → `401` with a **generic** message (no user enumeration).
- **Permission matrix (enforced server-side, per handler):**
  - Viewer-and-up (`requireAuth` only): all `GET` list/read/history/log/inventory/config(safe) endpoints + `GET /api/ws-ticket` + `GET /api/me` + `PUT /api/me/password`.
  - Operator-and-up (`requireRole('operator')`): `POST /api/run/playbook`, `POST /api/run/adhoc`, `POST /api/run/:id/cancel`, `POST /api/playbooks/:name/lint`, playbook `POST/PUT/DELETE`, `PUT /api/inventory`, schedules `POST/PUT/DELETE`, vault `decrypt`/`encrypt`.
  - Admin-only (`requireRole('admin')`): folders `POST/DELETE`, `PUT /api/config`, all `/api/users`.
- **Users file:** `data/users.json` (gitignored under `data/`). Usernames unique (case-insensitive), non-empty, charset `[A-Za-z0-9._-]`.
- **Guardrails:** cannot delete/demote the **last admin**; cannot delete **yourself**; own-password change requires the correct current password.
- **Attribution:** runs record `user` (launching username; scheduled runs → `'scheduler'`); schedules record `createdBy`.
- **`createApp`** gains a `usersPath` dep (defaults to `data/users.json`); tests inject a temp path. Migration runs at the **entry point / explicitly in tests**, never inside `createApp`.
- **Commits:** Conventional Commit prefixes; imperative subject; end body with `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`. `git add` only the task's files.
- **Sandbox note:** if a `git commit` is blocked for the implementer, `git add` the task's files and report the staged list; the controller commits.

## File Structure

```
ansible-incus/
  lib/userStore.js       # createUserStore(path) — users persistence (atomic writes)   [Task 1]
  lib/migrateAdmin.js    # seedAdminFromLegacy({userStore,cfg})                          [Task 2]
  auth/auth.js           # + ROLE_RANK, requireRole; requireAuth checks session.username [Task 2]
  routes/auth.js         # login-by-username (userStore)                                 [Task 2]
  routes/me.js           # GET /api/me, PUT /api/me/password                             [Task 2]
  routes/users.js        # admin user CRUD                                               [Task 5]
  routes/*.js            # add requireRole guards per matrix                             [Task 3]
  routes/runs.js, schedules.js  # + attribution                                          [Task 4]
  lib/runner.js, runStore.js, scheduleStore.js  # + user/createdBy fields               [Task 4]
  server.js              # build userStore, mount auth/me/users, entry-point migration   [Tasks 2,3,5]
  bin/init.js            # create first admin (username+password)                        [Task 2]
  public/                # username login, role show/hide, Users panel, attribution cols [Task 6]
  README.md, ARCHITECTURE.md                                                             [Task 7]
  test/                  # userStore, auth-roles, authz, users, attribution, static
```

---

### Task 1: `lib/userStore.js` — user persistence

**Files:**
- Create: `ansible-incus/lib/userStore.js`
- Test: `ansible-incus/test/userStore.test.js`

**Interfaces:**
- Produces: `createUserStore(path)` → `{ list, getByUsername, get, add, update, remove }`.
  - `add({username,passwordHash,role})` → entry `{id,username,passwordHash,role,createdAt}`; **throws** `Error('username exists')` on a case-insensitive duplicate.
  - `getByUsername(username)` → entry or `undefined` (case-insensitive). `get(id)` → entry or `undefined`.
  - `update(id,{role?,passwordHash?})` → updated entry or `undefined`. `remove(id)` → boolean. `list()` → array (`[]` if file missing). Atomic writes (temp→rename).

- [ ] **Step 1: Write the failing test** — `test/userStore.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUserStore } from '../lib/userStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'users-'));
  return createUserStore(join(dir, 'users.json'));
}

test('add + getByUsername (case-insensitive) + list', async () => {
  const s = await store();
  const u = await s.add({ username: 'Alice', passwordHash: 'h', role: 'operator' });
  assert.match(u.id, /^[0-9a-f-]{36}$/i);
  assert.equal(u.role, 'operator');
  assert.equal((await s.getByUsername('alice')).id, u.id);
  assert.equal((await s.list()).length, 1);
});

test('duplicate username (case-insensitive) throws', async () => {
  const s = await store();
  await s.add({ username: 'bob', passwordHash: 'h', role: 'viewer' });
  await assert.rejects(s.add({ username: 'BOB', passwordHash: 'h2', role: 'admin' }), /exists/);
});

test('update role/password; remove', async () => {
  const s = await store();
  const u = await s.add({ username: 'carol', passwordHash: 'h', role: 'viewer' });
  assert.equal((await s.update(u.id, { role: 'admin', passwordHash: 'h2' })).role, 'admin');
  assert.equal((await s.get(u.id)).passwordHash, 'h2');
  assert.equal(await s.update('nope', { role: 'admin' }), undefined);
  assert.equal(await s.remove(u.id), true);
  assert.deepEqual(await s.list(), []);
  assert.equal(await s.remove('nope'), false);
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Cannot find module '../lib/userStore.js'`)

Run: `cd ansible-incus && npm test`

- [ ] **Step 3: Create `lib/userStore.js`**

```javascript
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const norm = (u) => String(u || '').trim().toLowerCase();

export function createUserStore(path) {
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
    async getByUsername(username) {
      const u = norm(username);
      return (await read()).find((x) => norm(x.username) === u);
    },
    async get(id) { return (await read()).find((x) => x.id === id); },
    async add({ username, passwordHash, role }) {
      const list = await read();
      if (list.some((x) => norm(x.username) === norm(username))) throw new Error('username exists');
      const entry = { id: randomUUID(), username: String(username).trim(), passwordHash, role, createdAt: new Date().toISOString() };
      list.push(entry);
      await write(list);
      return entry;
    },
    async update(id, patch) {
      const list = await read();
      const u = list.find((x) => x.id === id);
      if (!u) return undefined;
      if ('role' in patch) u.role = patch.role;
      if ('passwordHash' in patch) u.passwordHash = patch.passwordHash;
      await write(list);
      return u;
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

- [ ] **Step 4: Run it — expect PASS**

Run: `cd ansible-incus && npm test`

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/lib/userStore.js ansible-incus/test/userStore.test.js
git commit -m "feat: add user store for multi-user accounts"
```

---

### Task 2: Auth core — roles, login-by-username, `/api/me`, migration, init

**Files:**
- Modify: `ansible-incus/auth/auth.js` (add `ROLE_RANK`, `requireRole`; `requireAuth` checks `session.username`)
- Modify: `ansible-incus/routes/auth.js` (login by username against the user store)
- Create: `ansible-incus/routes/me.js`, `ansible-incus/lib/migrateAdmin.js`
- Modify: `ansible-incus/server.js` (build `userStore`, thread it into auth/me, entry-point migration)
- Modify: `ansible-incus/bin/init.js` (create first admin)
- Test: `ansible-incus/test/auth-roles.test.js`

**Interfaces:**
- Consumes: `createUserStore` (T1), `hashPassword`/`verifyPassword`.
- Produces:
  - `ROLE_RANK = { viewer:1, operator:2, admin:3 }`; `requireRole(minRole)` → Express middleware (403 below threshold).
  - `requireAuth` passes when `req.session?.username` is set.
  - `authRoutes({ getUserStore })` — `POST /login {username,password}` sets session `{userId,username,role}`; `POST /logout`.
  - `meRoutes({ getUserStore })` — `GET /api/me` → `{username,role}`; `PUT /api/me/password {currentPassword,newPassword}`.
  - `seedAdminFromLegacy({ userStore, cfg })` → `true` if it seeded an `admin` from `cfg.passwordHash` (empty store + legacy hash), else `false`.
  - `createApp({ ..., usersPath })` exposes `app.locals.userStore` and `getUserStore`.

- [ ] **Step 1: Extend `auth/auth.js`** (append the role helpers; change `requireAuth`)

```javascript
export const ROLE_RANK = { viewer: 1, operator: 2, admin: 3 };

export function requireRole(minRole) {
  const min = ROLE_RANK[minRole];
  return (req, res, next) => {
    const rank = ROLE_RANK[req.session?.role];
    if (rank && rank >= min) return next();
    return res.status(403).json({ error: 'forbidden' });
  };
}
```

Change `requireAuth` to:

```javascript
export function requireAuth(req, res, next) {
  if (req.session && req.session.username) return next();
  return res.status(401).json({ error: 'authentication required' });
}
```

- [ ] **Step 2: Rewrite `routes/auth.js`** to authenticate against the user store

```javascript
import { Router } from 'express';
import { verifyPassword } from '../auth/auth.js';
import { asyncHandler } from '../lib/asyncHandler.js';

export function authRoutes({ getUserStore }) {
  const router = Router();

  router.post('/login', asyncHandler(async (req, res) => {
    const user = await getUserStore().getByUsername(req.body?.username || '');
    const ok = user && (await verifyPassword(req.body?.password || '', user.passwordHash));
    if (!ok) return res.status(401).json({ error: 'invalid username or password' });
    req.session = { userId: user.id, username: user.username, role: user.role };
    res.json({ ok: true, username: user.username, role: user.role });
  }));

  router.post('/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
  });

  return router;
}
```

- [ ] **Step 3: Create `routes/me.js`**

```javascript
import { Router } from 'express';
import { verifyPassword, hashPassword } from '../auth/auth.js';
import { asyncHandler } from '../lib/asyncHandler.js';

export function meRoutes({ getUserStore }) {
  const router = Router();

  router.get('/api/me', asyncHandler(async (req, res) => {
    res.json({ username: req.session.username, role: req.session.role });
  }));

  router.put('/api/me/password', asyncHandler(async (req, res) => {
    const store = getUserStore();
    const user = await store.get(req.session.userId);
    if (!user) return res.status(401).json({ error: 'unknown user' });
    const ok = await verifyPassword(req.body?.currentPassword || '', user.passwordHash);
    if (!ok) return res.status(400).json({ error: 'current password incorrect' });
    if (!req.body?.newPassword) return res.status(400).json({ error: 'new password required' });
    await store.update(user.id, { passwordHash: await hashPassword(req.body.newPassword) });
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 4: Create `lib/migrateAdmin.js`**

```javascript
// Seed a single 'admin' user from a legacy single-password config, once.
export async function seedAdminFromLegacy({ userStore, cfg }) {
  const users = await userStore.list();
  if (users.length === 0 && cfg?.passwordHash) {
    await userStore.add({ username: 'admin', passwordHash: cfg.passwordHash, role: 'admin' });
    return true;
  }
  return false;
}
```

- [ ] **Step 5: Wire into `server.js`** — build the user store, thread it into auth/me, run migration at the entry point.

Add imports:

```javascript
import { createUserStore } from './lib/userStore.js';
import { meRoutes } from './routes/me.js';
import { seedAdminFromLegacy } from './lib/migrateAdmin.js';
```

Change the signature to include `usersPath` and, near the top of `createApp` (with the other stores), add:

```javascript
  const userStore = createUserStore(usersPath || join(__dirname, 'data', 'users.json'));
  const getUserStore = () => userStore;
  app.locals.userStore = userStore;
```

Change the `authRoutes` mount from `authRoutes(getConfig)` to `authRoutes({ getUserStore })`, and mount `meRoutes` **under** the `/api` guard (alongside the other `/api` routers):

```javascript
  app.use(authRoutes({ getUserStore }));      // public /login, /logout (was authRoutes(getConfig))
  // ...
  app.use('/api', requireAuth);
  app.use(meRoutes({ getUserStore }));         // /api/me, /api/me/password (viewer-and-up)
  // ...existing routers...
```

In the entry-point block, after `const cfg = await loadConfig(configPath);` and before `listen`, add:

```javascript
  await seedAdminFromLegacy({ userStore: app.locals.userStore, cfg });
```

- [ ] **Step 6: Rewrite `bin/init.js`** to create the first admin

```javascript
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { loadConfig, saveConfig } from '../lib/config.js';
import { createUserStore } from '../lib/userStore.js';
import { hashPassword } from '../auth/auth.js';

const configPath = process.env.CONFIG_PATH || 'config.json';
const usersPath = process.env.USERS_PATH || 'data/users.json';
const rl = createInterface({ input: stdin, output: stdout });
const username = (await rl.question('Admin username: ')).trim();
const pw = await rl.question('Admin password: ');
rl.close();
if (!username || !pw) { console.error('Username and password are required.'); process.exit(1); }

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

- [ ] **Step 7: Write the failing test** — `test/auth-roles.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword, requireRole, ROLE_RANK } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { seedAdminFromLegacy } from '../lib/migrateAdmin.js';
import { createApp } from '../server.js';

async function appWithUsers(users = []) {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's';
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  for (const u of users) await store.add({ username: u.username, passwordHash: await hashPassword(u.pw), role: u.role });
  return { app: createApp({ configPath, usersPath }), configPath, usersPath };
}
async function login(app, username, pw) {
  const a = request.agent(app);
  const r = await a.post('/login').send({ username, password: pw });
  return { agent: a, res: r };
}

test('ROLE_RANK ordering + requireRole 403 below threshold', () => {
  assert.ok(ROLE_RANK.admin > ROLE_RANK.operator && ROLE_RANK.operator > ROLE_RANK.viewer);
  const mw = requireRole('operator');
  let code; const res = { status(c) { code = c; return this; }, json() {} };
  mw({ session: { role: 'viewer' } }, res, () => { code = 'next'; });
  assert.equal(code, 403);
  let ok = false; mw({ session: { role: 'admin' } }, res, () => { ok = true; });
  assert.equal(ok, true);
});

test('login by username (case-insensitive), bad password 401 generic, /api/me', async () => {
  const { app } = await appWithUsers([{ username: 'Alice', pw: 'pw', role: 'operator' }]);
  assert.equal((await request(app).post('/login').send({ username: 'alice', password: 'nope' })).status, 401);
  const { agent, res } = await login(app, 'ALICE', 'pw');
  assert.equal(res.status, 200);
  assert.equal(res.body.role, 'operator');
  const me = await agent.get('/api/me');
  assert.deepEqual(me.body, { username: 'Alice', role: 'operator' });
});

test('change own password then re-login', async () => {
  const { app } = await appWithUsers([{ username: 'bob', pw: 'old', role: 'viewer' }]);
  const { agent } = await login(app, 'bob', 'old');
  assert.equal((await agent.put('/api/me/password').send({ currentPassword: 'wrong', newPassword: 'new' })).status, 400);
  assert.equal((await agent.put('/api/me/password').send({ currentPassword: 'old', newPassword: 'new' })).status, 200);
  assert.equal((await request(app).post('/login').send({ username: 'bob', password: 'new' })).status, 200);
});

test('seedAdminFromLegacy migrates the old shared password to an admin user', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const usersPath = join(dir, 'users.json');
  const store = createUserStore(usersPath);
  const cfg = defaultConfig(); cfg.passwordHash = await hashPassword('legacy');
  assert.equal(await seedAdminFromLegacy({ userStore: store, cfg }), true);
  const app = createApp({ configPath: 'config.example.json', usersPath });
  const r = await request(app).post('/login').send({ username: 'admin', password: 'legacy' });
  assert.equal(r.status, 200);
  assert.equal(r.body.role, 'admin');
  // idempotent: no second seed once a user exists
  assert.equal(await seedAdminFromLegacy({ userStore: store, cfg }), false);
});
```

- [ ] **Step 8: Run tests — expect FAIL then PASS**

Run: `cd ansible-incus && npm test`
Expected: after Steps 1–6, PASS. **Existing `auth.test.js` (single-password) will now fail** — it tests the retired shared-password login. Update `test/auth.test.js`: its app-builder should create a user via `createUserStore` and log in with `{username,password}` instead of setting `cfg.passwordHash`; keep the hash/verify and unauth-401 and logout-clears-session assertions. (This is expected churn from replacing the auth mechanism, not a regression.)

- [ ] **Step 9: Commit**

```bash
git add ansible-incus/auth/auth.js ansible-incus/routes/auth.js ansible-incus/routes/me.js ansible-incus/lib/migrateAdmin.js ansible-incus/server.js ansible-incus/bin/init.js ansible-incus/test/auth-roles.test.js ansible-incus/test/auth.test.js
git commit -m "feat: accounts, roles, login-by-username, /api/me, and legacy-password migration"
```

---

### Task 3: Per-route authorization guards

**Files:**
- Modify: `ansible-incus/routes/runs.js`, `routes/playbooks.js`, `routes/inventory.js`, `routes/schedules.js`, `routes/folders.js`, `routes/config.js`, `routes/lint.js`, `routes/vault.js`
- Test: `ansible-incus/test/authz.test.js`

**Interfaces:**
- Consumes: `requireRole` (T2). Applied as route-level middleware **before** each write/execute handler per the matrix. GET/read handlers keep only the ambient `requireAuth`.

- [ ] **Step 1: Add the guard to each router.** In every listed route file, add `import { requireRole } from '../auth/auth.js';` and insert `requireRole('operator')` or `requireRole('admin')` as the middleware argument before `asyncHandler(...)` on the matching handlers:

  - `routes/runs.js`: `POST /api/run/playbook`, `POST /api/run/adhoc`, `POST /api/run/:id/cancel` → `requireRole('operator')`. (Leave `GET /api/ws-ticket`, `GET /api/history`, `GET /api/history/:id/log` on `requireAuth` only.)
  - `routes/playbooks.js`: `POST /api/playbooks`, `PUT /api/playbooks/:name`, `DELETE /api/playbooks/:name` → `requireRole('operator')`. (Leave the `GET` list/get/download.)
  - `routes/inventory.js`: `PUT /api/inventory` → `requireRole('operator')`. (Leave `GET`.)
  - `routes/schedules.js`: `POST /api/schedules`, `PUT /api/schedules/:id`, `DELETE /api/schedules/:id` → `requireRole('operator')`. (Leave `GET`.)
  - `routes/lint.js`: `POST /api/playbooks/:name/lint` → `requireRole('operator')`.
  - `routes/vault.js`: `POST /api/vault/decrypt`, `POST /api/vault/encrypt` → `requireRole('operator')`.
  - `routes/folders.js`: `POST /api/folders`, `DELETE /api/folders/:id` → `requireRole('admin')`. (Leave `GET`.)
  - `routes/config.js`: `PUT /api/config` → `requireRole('admin')`. (Leave `GET`.)

  Example shape (playbooks POST):

```javascript
  router.post('/api/playbooks', requireRole('operator'), asyncHandler(async (req, res) => { /* unchanged body */ }));
```

- [ ] **Step 2: Write the failing test** — `test/authz.test.js`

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
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

function fakeChild() {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  queueMicrotask(() => { c.stdout.emit('data', Buffer.from('ok\n')); c.emit('close', 0, null); });
  return c;
}
async function app() {
  const dir = await mkdtemp(join(tmpdir(), 'authz-'));
  const pb = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pb, 'a.yml'), '---\n[]\n');
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's';
  cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pb }];
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'v', passwordHash: await hashPassword('pw'), role: 'viewer' });
  await store.add({ username: 'o', passwordHash: await hashPassword('pw'), role: 'operator' });
  await store.add({ username: 'a', passwordHash: await hashPassword('pw'), role: 'admin' });
  return createApp({ configPath, usersPath, spawn: () => fakeChild() });
}
async function as(a, name) { const ag = request.agent(a); await ag.post('/login').send({ username: name, password: 'pw' }); return ag; }

test('viewer: reads ok, run/edit/vault forbidden', async () => {
  const a = await app(); const v = await as(a, 'v');
  assert.equal((await v.get('/api/playbooks?folderId=f1')).status, 200);
  assert.equal((await v.get('/api/history')).status, 200);
  assert.equal((await v.get('/api/ws-ticket')).status, 200);
  assert.equal((await v.post('/api/run/playbook').send({ folderId: 'f1', name: 'a.yml' })).status, 403);
  assert.equal((await v.post('/api/playbooks?folderId=f1').send({ name: 'b.yml', content: '---\n[]\n' })).status, 403);
  assert.equal((await v.post('/api/vault/decrypt').send({ folderId: 'f1', name: 'a.yml' })).status, 403);
});

test('operator: run/edit ok, users/config/folders forbidden', async () => {
  const a = await app(); const o = await as(a, 'o');
  assert.equal((await o.post('/api/run/playbook').send({ folderId: 'f1', name: 'a.yml' })).status, 202);
  assert.equal((await o.post('/api/playbooks?folderId=f1').send({ name: 'b.yml', content: '---\n[]\n' })).status, 201);
  assert.equal((await o.put('/api/config').send({ controllerIp: '10.0.0.1' })).status, 403);
  assert.equal((await o.post('/api/folders').send({ label: 'x', path: '/tmp' })).status, 403);
});

test('admin: config + folders allowed', async () => {
  const a = await app(); const ad = await as(a, 'a');
  assert.equal((await ad.put('/api/config').send({ controllerIp: '10.0.0.2' })).status, 200);
});
```

- [ ] **Step 3: Run tests — expect FAIL then PASS**

Run: `cd ansible-incus && npm test`
Expected: PASS after Step 1. All prior tests (which now log in as an operator/admin-capable user via the updated helpers) stay green — see note: any pre-existing route test that logs in must create a user with a sufficient role. **Update the shared `test/_agent.js` `makeApp`/`loggedInAgent` helper** to seed an `admin` user and log in as it, so existing runs/playbooks/inventory/schedules/config tests keep passing unchanged.

- [ ] **Step 4: Commit**

```bash
git add ansible-incus/routes/runs.js ansible-incus/routes/playbooks.js ansible-incus/routes/inventory.js ansible-incus/routes/schedules.js ansible-incus/routes/folders.js ansible-incus/routes/config.js ansible-incus/routes/lint.js ansible-incus/routes/vault.js ansible-incus/test/authz.test.js ansible-incus/test/_agent.js
git commit -m "feat: enforce role-based authorization on every API route"
```

---

### Task 4: Attribution — who launched a run / created a schedule

**Files:**
- Modify: `ansible-incus/lib/runner.js` (accept `user`), `lib/runStore.js` (`user` field), `routes/runs.js` (pass `req.session.username`), `server.js` (`runScheduledPlaybook` → `user:'scheduler'`), `lib/scheduleStore.js` (`createdBy`), `routes/schedules.js` (pass `req.session.username`)
- Test: `ansible-incus/test/attribution.test.js`

**Interfaces:**
- `runner.start({type,target,cmd,args,user})` — `user` (string|null) stored on the run.
- `runStore.create({type,target,user})` → run record gains `user` (default `null`).
- `scheduleStore.add({...,createdBy})` → schedule gains `createdBy` (default `null`).

- [ ] **Step 1: `runStore.create`** — add `user` to the record. In `lib/runStore.js`, change the `create` signature and object:

```javascript
    create({ type, target, user = null }) {
      return withLock(async () => {
        const run = {
          id: randomUUID(), type, target, user, status: 'running',
          exitCode: null, startedAt: new Date().toISOString(), endedAt: null,
        };
        const list = await readIndex();
        list.unshift(run);
        await writeIndex(list);
        return run;
      });
    },
```

- [ ] **Step 2: `runner.start`** — thread `user` into `store.create`. In `lib/runner.js`, change the signature to `start({ type, target, cmd, args, env = {}, user = null })` and the create call to `await store.create({ type, target, user });`.

- [ ] **Step 3: Run routes** — pass the session user. In `routes/runs.js`, both run handlers add `user: req.session.username` to `runner.start({...})`:

```javascript
      const run = await runner.start({ type: 'playbook', ...spec, user: req.session.username });
      // ...and for adhoc:
      const run = await runner.start({ type: 'adhoc', target: `adhoc:${pattern}:${module}`, cmd, args, user: req.session.username });
```

- [ ] **Step 4: Scheduled runs** — in `server.js`, `runScheduledPlaybook` passes `user: 'scheduler'`:

```javascript
    const run = await runner.start({ type: 'scheduled', ...spec, user: 'scheduler' });
```

- [ ] **Step 5: Schedules `createdBy`** — in `lib/scheduleStore.js` `add`, include `createdBy`:

```javascript
    async add({ folderId, playbook, cron, enabled = true, createdBy = null }) {
      const entry = { id: randomUUID(), folderId, playbook, cron, enabled, createdBy, lastRun: null, lastResult: null };
      // ...unchanged write + return
    },
```

  And in `routes/schedules.js` `POST`, pass `createdBy: req.session.username` into `store.add({...})`.

- [ ] **Step 6: Write the failing test** — `test/attribution.test.js`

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
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';
import { setTimeout as sleep } from 'node:timers/promises';

function fakeChild() {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  queueMicrotask(() => { c.stdout.emit('data', Buffer.from('ok\n')); c.emit('close', 0, null); });
  return c;
}
async function app() {
  const dir = await mkdtemp(join(tmpdir(), 'attr-'));
  const pb = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pb, 'a.yml'), '---\n[]\n');
  const configPath = join(dir, 'config.json'); const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's'; cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pb }];
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'opX', passwordHash: await hashPassword('pw'), role: 'operator' });
  return createApp({ configPath, usersPath, schedulesPath: join(dir, 'sch.json'), spawn: () => fakeChild(),
    cron: { validate: () => true, schedule: () => ({ stop() {} }) } });
}

test('a run records the launching user', async () => {
  const a = request.agent(await app()); await a.post('/login').send({ username: 'opX', password: 'pw' });
  await a.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' });
  for (let i = 0; i < 20 && (await a.get('/api/history')).body[0]?.status === 'running'; i++) await sleep(10);
  assert.equal((await a.get('/api/history')).body[0].user, 'opX');
});

test('a schedule records createdBy', async () => {
  const a = request.agent(await app()); await a.post('/login').send({ username: 'opX', password: 'pw' });
  const r = await a.post('/api/schedules').send({ folderId: 'f1', playbook: 'a.yml', cron: '0 2 * * *' });
  assert.equal(r.body.createdBy, 'opX');
});
```

- [ ] **Step 7: Run tests — expect FAIL then PASS**

Run: `cd ansible-incus && npm test`

- [ ] **Step 8: Commit**

```bash
git add ansible-incus/lib/runner.js ansible-incus/lib/runStore.js ansible-incus/routes/runs.js ansible-incus/server.js ansible-incus/lib/scheduleStore.js ansible-incus/routes/schedules.js ansible-incus/test/attribution.test.js
git commit -m "feat: attribute runs and schedules to the acting user"
```

---

### Task 5: `routes/users.js` — admin user management

**Files:**
- Create: `ansible-incus/routes/users.js`
- Modify: `ansible-incus/server.js` (mount, admin-guarded)
- Test: `ansible-incus/test/users.test.js`

**Interfaces:**
- Consumes: `userStore` (T1), `hashPassword`, `requireRole('admin')`.
- Produces: `userRoutes({ getUserStore })` → Router (all handlers `requireRole('admin')`):
  - `GET /api/users` → `[{id,username,role,createdAt}]` (no hashes).
  - `POST /api/users {username,password,role}` → 201 (400 bad username/role/empty password; 409 duplicate).
  - `PUT /api/users/:id {role?,password?}` → 200 (404 missing; 400 would-demote-last-admin).
  - `DELETE /api/users/:id` → 200 (404 missing; 400 last-admin or self).

- [ ] **Step 1: Create `routes/users.js`**

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole, ROLE_RANK } from '../auth/auth.js';
import { hashPassword } from '../auth/auth.js';

const USERNAME_RE = /^[A-Za-z0-9._-]+$/;
const strip = (u) => ({ id: u.id, username: u.username, role: u.role, createdAt: u.createdAt });

export function userRoutes({ getUserStore }) {
  const router = Router();
  const admin = requireRole('admin');

  router.get('/api/users', admin, asyncHandler(async (_req, res) => {
    res.json((await getUserStore().list()).map(strip));
  }));

  router.post('/api/users', admin, asyncHandler(async (req, res) => {
    const { username, password, role } = req.body || {};
    if (!username || !USERNAME_RE.test(username)) return res.status(400).json({ error: 'invalid username' });
    if (!password) return res.status(400).json({ error: 'password required' });
    if (!ROLE_RANK[role]) return res.status(400).json({ error: 'invalid role' });
    try {
      const u = await getUserStore().add({ username, passwordHash: await hashPassword(password), role });
      res.status(201).json(strip(u));
    } catch (err) {
      if (err.message === 'username exists') return res.status(409).json({ error: 'username exists' });
      throw err;
    }
  }));

  router.put('/api/users/:id', admin, asyncHandler(async (req, res) => {
    const store = getUserStore();
    const target = await store.get(req.params.id);
    if (!target) return res.status(404).json({ error: 'not found' });
    const patch = {};
    if ('role' in (req.body || {})) {
      if (!ROLE_RANK[req.body.role]) return res.status(400).json({ error: 'invalid role' });
      // Don't demote the last admin.
      if (target.role === 'admin' && req.body.role !== 'admin') {
        const admins = (await store.list()).filter((u) => u.role === 'admin');
        if (admins.length <= 1) return res.status(400).json({ error: 'cannot demote the last admin' });
      }
      patch.role = req.body.role;
    }
    if (req.body?.password) patch.passwordHash = await hashPassword(req.body.password);
    const u = await store.update(req.params.id, patch);
    res.json(strip(u));
  }));

  router.delete('/api/users/:id', admin, asyncHandler(async (req, res) => {
    const store = getUserStore();
    const target = await store.get(req.params.id);
    if (!target) return res.status(404).json({ error: 'not found' });
    if (target.id === req.session.userId) return res.status(400).json({ error: 'cannot delete yourself' });
    if (target.role === 'admin') {
      const admins = (await store.list()).filter((u) => u.role === 'admin');
      if (admins.length <= 1) return res.status(400).json({ error: 'cannot delete the last admin' });
    }
    await store.remove(req.params.id);
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 2: Mount in `server.js`** — `import { userRoutes } from './routes/users.js';` and `app.use(userRoutes({ getUserStore }));` alongside the other `/api` routers (after the `/api` requireAuth guard; the handlers self-guard with `admin`).

- [ ] **Step 3: Write the failing test** — `test/users.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

async function app(extra = []) {
  const dir = await mkdtemp(join(tmpdir(), 'usr-'));
  const configPath = join(dir, 'config.json'); const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's'; await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'root', passwordHash: await hashPassword('pw'), role: 'admin' });
  for (const u of extra) await store.add({ username: u.username, passwordHash: await hashPassword('pw'), role: u.role });
  return { app: createApp({ configPath, usersPath }), store };
}
async function admin(a) { const ag = request.agent(a); await ag.post('/login').send({ username: 'root', password: 'pw' }); return ag; }

test('admin CRUD: create, list, dup 409, role change, delete', async () => {
  const { app: a } = await app();
  const ad = await admin(a);
  const created = await ad.post('/api/users').send({ username: 'jo', password: 'pw', role: 'operator' });
  assert.equal(created.status, 201);
  assert.equal(created.body.passwordHash, undefined);
  assert.equal((await ad.post('/api/users').send({ username: 'jo', password: 'pw', role: 'viewer' })).status, 409);
  assert.equal((await ad.put(`/api/users/${created.body.id}`).send({ role: 'viewer' })).body.role, 'viewer');
  assert.equal((await ad.delete(`/api/users/${created.body.id}`)).status, 200);
});

test('guardrails: last admin cannot be demoted/deleted; cannot delete self', async () => {
  const { app: a, store } = await app();
  const ad = await admin(a);
  const root = await store.getByUsername('root');
  assert.equal((await ad.put(`/api/users/${root.id}`).send({ role: 'operator' })).status, 400);
  assert.equal((await ad.delete(`/api/users/${root.id}`)).status, 400); // also self
});

test('non-admin is forbidden', async () => {
  const { app: a } = await app([{ username: 'op', role: 'operator' }]);
  const ag = request.agent(a); await ag.post('/login').send({ username: 'op', password: 'pw' });
  assert.equal((await ag.get('/api/users')).status, 403);
});
```

- [ ] **Step 4: Run tests — expect FAIL then PASS**

Run: `cd ansible-incus && npm test`

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/routes/users.js ansible-incus/server.js ansible-incus/test/users.test.js
git commit -m "feat: add admin user-management API with last-admin/self guards"
```

---

### Task 6: Frontend — username login, role-aware UI, Users panel

**Files:**
- Modify: `ansible-incus/public/index.html`, `ansible-incus/public/app.js`, `ansible-incus/public/styles.css`
- Test: `ansible-incus/test/static.test.js` (extend)

**Interfaces:**
- Consumes: `POST /login {username,password}`, `GET /api/me`, `PUT /api/me/password`, `GET/POST/PUT/DELETE /api/users`; reuses `$`, `api`, `esc`.
- Produces: username login, role-driven show/hide, a Users panel (admin), a change-password control, and attribution columns. Verified manually + a static assertion.

- [ ] **Step 1: `index.html`** — add a username field to the login form, mark role-gated controls, and add the Users + change-password panels.

Login form — add above the password input (`#loginPw`):

```html
      <input id="loginUser" type="text" placeholder="Username" autocomplete="username" />
```

Tag the operator/admin-only controls so JS can hide them for viewers — add `data-role="operator"` to the buttons `#run`, `#save`, `#del`, `#newPb`, `#lint`, `#scAdd`, `#invAddGroup`, `#invAddHost`, `#invSave`, and `data-role="admin"` to `#addFolder`, `#saveIp`, `#ip`, and the folder-table container. (Add the attribute inline on each element, e.g. `<button id="run" class="btn green" data-role="operator">▶ Run now</button>`.)

Add, inside the `#settings` view (after the Notifications panel), an admin Users panel and a change-password panel:

```html
          <div class="panel" data-role="admin" id="usersPanel">
            <h2>Users</h2>
            <table id="usersTable"></table>
            <div class="formgrid" style="grid-template-columns:1.5fr 1.5fr 1fr auto;margin-top:12px">
              <input id="nuName" placeholder="username" />
              <input id="nuPass" type="password" placeholder="password" />
              <select id="nuRole"><option value="viewer">viewer</option><option value="operator">operator</option><option value="admin">admin</option></select>
              <button id="nuAdd" class="btn magenta">+ Add user</button>
            </div>
            <div id="usersMsg" class="hint"></div>
          </div>
          <div class="panel">
            <h2>My account</h2>
            <div class="formgrid" style="grid-template-columns:1.5fr 1.5fr auto">
              <input id="cpCur" type="password" placeholder="current password" />
              <input id="cpNew" type="password" placeholder="new password" />
              <button id="cpSave" class="btn">Change password</button>
            </div>
            <div id="cpMsg" class="hint"></div>
          </div>
```

- [ ] **Step 2: `styles.css`** — hide role-gated elements when the body signals a lower role:

```css
body[data-role="viewer"] [data-role="operator"],
body[data-role="viewer"] [data-role="admin"],
body[data-role="operator"] [data-role="admin"]{ display:none !important; }
```

- [ ] **Step 3: `app.js`** — send the username on login, apply the role to `<body>` in `boot()`, and wire the Users + change-password panels.

Change the login submit handler to send the username:

```javascript
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: $('loginUser').value, password: $('loginPw').value }),
  });
  if (res.ok) { $('loginPw').value = ''; await boot(); }
  else $('loginErr').textContent = 'Invalid username or password';
});
```

In `boot()` (after confirming the session, where `cfg` is fetched), apply the role and load users if admin:

```javascript
  const me = await (await api('/api/me')).json();
  document.body.dataset.role = me.role;                 // CSS hides controls above this role
  if (me.role === 'admin') loadUsers();
```

Append the Users + change-password logic:

```javascript
async function loadUsers() {
  const rows = await (await api('/api/users')).json();
  $('usersTable').innerHTML = '<tr><th>User</th><th>Role</th><th></th></tr>' +
    rows.map((u) => `<tr><td>${esc(u.username)}</td>
      <td><select data-role-for="${esc(u.id)}">${['viewer','operator','admin'].map((r) =>
        `<option value="${r}"${r === u.role ? ' selected' : ''}>${r}</option>`).join('')}</select></td>
      <td><button class="btn tiny red" data-del-user="${esc(u.id)}">Delete</button></td></tr>`).join('');
  $('usersTable').querySelectorAll('select[data-role-for]').forEach((sel) =>
    sel.addEventListener('change', async () => {
      const res = await api(`/api/users/${sel.dataset.roleFor}`, { method: 'PUT', body: JSON.stringify({ role: sel.value }) });
      $('usersMsg').textContent = res.ok ? 'Updated' : ((await res.json()).error || 'error'); loadUsers();
    }));
  $('usersTable').querySelectorAll('button[data-del-user]').forEach((b) =>
    b.addEventListener('click', async () => {
      const res = await api(`/api/users/${b.dataset.delUser}`, { method: 'DELETE' });
      $('usersMsg').textContent = res.ok ? 'Deleted' : ((await res.json()).error || 'error'); loadUsers();
    }));
}
$('nuAdd').addEventListener('click', async () => {
  const res = await api('/api/users', { method: 'POST',
    body: JSON.stringify({ username: $('nuName').value.trim(), password: $('nuPass').value, role: $('nuRole').value }) });
  if (res.ok) { $('nuName').value = ''; $('nuPass').value = ''; $('usersMsg').textContent = ''; loadUsers(); }
  else $('usersMsg').textContent = (await res.json()).error || 'error';
});
$('cpSave').addEventListener('click', async () => {
  const res = await api('/api/me/password', { method: 'PUT',
    body: JSON.stringify({ currentPassword: $('cpCur').value, newPassword: $('cpNew').value }) });
  $('cpMsg').textContent = res.ok ? 'Password changed' : ((await res.json()).error || 'error');
  if (res.ok) { $('cpCur').value = ''; $('cpNew').value = ''; }
});
```

Add attribution columns you already fetch: in the History render, add a `${esc(r.user || '')}` cell; in the Schedules render (`loadSchedules`), add a `${esc(s.createdBy || '')}` cell. (Add a matching `<th>` to each table's header row.)

- [ ] **Step 4: Extend `test/static.test.js`**

```javascript
test('GET / includes the username field and users panel', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /id="loginUser"/);
  assert.match(res.text, /id="usersPanel"/);
  assert.match(res.text, /id="cpSave"/);
});
```

- [ ] **Step 5: Run tests + manual smoke**

Run: `cd ansible-incus && npm test` → all green (incl. the new static assertion).
Manual: log in as `admin`; **Settings → Users** add an `operator` and a `viewer`; log in as the viewer in a private window → no Run/Save/Delete buttons, and a direct `POST` returns 403; log in as operator → can run/edit but no Users panel or config save; change your password and re-log-in.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/public/index.html ansible-incus/public/app.js ansible-incus/public/styles.css ansible-incus/test/static.test.js
git commit -m "feat: username login, role-aware UI, users panel, and attribution columns"
```

---

### Task 7: Docs — accounts, roles, migration

**Files:**
- Modify: `ansible-incus/README.md`, `ansible-incus/ARCHITECTURE.md`

- [ ] **Step 1: `README.md`** — replace the single-password framing in **Setup** and **Security** with accounts.

Under Setup, replace the `npm run init` line's meaning and add:

```markdown
`npm run init` creates the **first admin** account (prompts for a username + password). If you're
upgrading from the single-password version, your existing password automatically becomes the `admin`
account on first start (no action needed).
```

Add an **Accounts & roles** section:

```markdown
## Accounts & roles

Each person logs in with their own username + password. Three roles:

- **admin** — everything, including managing users, playbook folders, and config.
- **operator** — run playbooks & adhoc commands, edit playbooks/inventory, manage schedules, lint,
  and use Vault. Cannot manage users/folders/config.
- **viewer** — read-only: browse playbooks, watch live runs, and see history. No running or editing.

Admins manage users under **Settings → Users**; everyone can change their own password there. Runs and
schedules are attributed to the user who launched/created them.

Roles limit blast radius but this is still an RCE tool — keep it on the LAN / behind a VPN.
```

- [ ] **Step 2: `ARCHITECTURE.md`** — update the **Security model** section: replace "one shared password / bare `authed` flag" with "per-user accounts in `data/users.json`; login by username+password; session `{userId,username,role}`; `requireRole(min)` ranks admin>operator>viewer and guards each write/execute handler." Add a one-line pointer to the spec's permission matrix.

- [ ] **Step 3: Confirm suite still green**

Run: `cd ansible-incus && npm test`
Expected: all tests PASS (no code changed).

- [ ] **Step 4: Commit**

```bash
git add ansible-incus/README.md ansible-incus/ARCHITECTURE.md
git commit -m "docs: document accounts, roles, and migration"
```

---

## Self-Review

**Spec coverage:**
- Data model / `data/users.json` / `userStore` → Task 1. ✅
- Login-by-username, session `{userId,username,role}`, `requireAuth` change, `requireRole` → Task 2. ✅
- `GET /api/me`, `PUT /api/me/password` → Task 2. ✅
- Migration (legacy hash → admin) + `init` rewrite → Task 2. ✅
- Permission matrix enforced per handler → Task 3. ✅
- Attribution (`user` on runs incl. `'scheduler'`; `createdBy` on schedules) → Task 4. ✅
- User-management API + guardrails (last-admin, self-delete, dup 409) → Task 5. ✅
- UI: username login, role show/hide, Users panel, change-password, attribution columns → Task 6. ✅
- Docs (README + ARCHITECTURE) → Task 7. ✅
- Testing across userStore / requireRole / login / authz / users / migration / attribution → Tasks 1–6. ✅
- YAGNI honored: no private workspaces, self-registration, SSO, email reset.

**Merge-as-a-unit:** the spec requires accounts (Task 2) and enforcement (Task 3) to land together — this plan is executed and merged as one branch, so the intermediate state never ships.

**Placeholder scan:** no TBD/TODO; every code/test step has real content. Two tasks legitimately update *existing* tests to the new auth mechanism (Task 2 → `auth.test.js`; Task 3 → `test/_agent.js` helper) — these are explicit, required edits, not vague hand-waving.

**Type consistency:** `createUserStore(path) → {list,getByUsername,get,add,update,remove}`; session `{userId,username,role}`; `requireRole(min)`; `ROLE_RANK`; `authRoutes({getUserStore})`/`meRoutes({getUserStore})`/`userRoutes({getUserStore})`; `seedAdminFromLegacy({userStore,cfg})`; `runner.start({...,user})`; `runStore.create({...,user})`; `scheduleStore.add({...,createdBy})`; `createApp({...,usersPath})` are used consistently across tasks.
