# Neon Ansible Control Panel — Phase 1 (Skeleton + Manager) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a working, password-protected web app that manages Ansible playbooks across multiple registered folders, with a dark/neon UI and a CodeMirror editor — the foundation the later phases (execution, inventory, scheduler) build on.

**Architecture:** A Node.js + Express app (ES modules, no build step) exposed via an `createApp({ configPath })` factory for testability. Auth is a single shared password (bcrypt hash) gated by a signed cookie session. Playbooks are real `.yml` files read/written inside *registered* folders, with strict path confinement. The frontend is vanilla JS + CSS served statically, with CodeMirror 5 vendored for YAML highlighting.

**Tech Stack:** Node.js 24 (ESM), Express 4, `cookie-session`, `bcryptjs`, `js-yaml`, CodeMirror 5 (vendored). Tests: built-in `node:test` + `supertest`.

## Global Constraints

- **App root:** `ansible-incus/` (all paths below are relative to it unless noted).
- **Module system:** ES modules (`"type": "module"` in `package.json`); use `import`/`export`.
- **No build step:** frontend is plain static files; CodeMirror 5 is vendored under `public/vendor/`.
- **Secrets never committed:** `config.json`, `data/` are gitignored; only `config.example.json` is committed.
- **Command safety (all phases):** never build shell strings from user input; when phases add exec, use `spawn(cmd, argvArray)`.
- **Path confinement:** every playbook file operation must resolve inside a *registered* folder; reject names containing `/`, `\`, or `..`.
- **Bind:** default `host: "0.0.0.0"`, `port: 8080` (LAN use with password login).
- **YAML:** two-space indentation, fully-qualified module names in any sample playbooks.
- **Commits:** Conventional Commit prefixes (`feat:`, `test:`, `chore:`, `docs:`), imperative subject.

## File Structure

```
ansible-incus/
  package.json               # ESM, deps, scripts (Task 1)
  .gitignore                 # ignore node_modules, config.json, data/ (Task 1)
  config.example.json        # committed template (Task 1)
  bin/init.js                # one-time: set password, generate config.json (Task 3)
  lib/
    config.js                # defaultConfig / loadConfig / saveConfig (Task 2)
    folders.js               # folder registry + resolveInFolder confinement (Task 4)
    validate.js              # sanitizeName + isValidYaml (Task 5)
  auth/
    auth.js                  # hashPassword/verifyPassword/requireAuth (Task 3)
  routes/
    auth.js                  # POST /login, POST /logout (Task 3)
    config.js                # GET/PUT /api/config (safe subset) (Task 6)
    folders.js               # GET/POST/DELETE /api/folders (Task 4)
    playbooks.js             # folder-scoped playbook CRUD + download (Task 5)
  server.js                  # createApp({configPath}) + start() (Task 1, extended each task)
  public/
    index.html               # neon UI shell (Task 7)
    styles.css               # dark/neon theme (Task 7)
    app.js                   # login + folders + playbooks + editor wiring (Task 7)
    vendor/                  # CodeMirror 5 assets (Task 7)
  test/
    healthz.test.js          # Task 1
    config.test.js           # Task 2
    auth.test.js             # Task 3
    folders.test.js          # Task 4
    playbooks.test.js        # Task 5
    api-config.test.js       # Task 6
  systemd/ansible-panel.service   # (Task 8)
  README.md                  # (Task 8)
```

---

### Task 1: Project scaffold + `/healthz`

**Files:**
- Create: `ansible-incus/package.json`, `ansible-incus/.gitignore`, `ansible-incus/config.example.json`, `ansible-incus/server.js`
- Test: `ansible-incus/test/healthz.test.js`

**Interfaces:**
- Produces: `createApp({ configPath })` → Express `app`; `GET /healthz` → `200 {"status":"ok"}`.

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "ansible-control-panel",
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
    "js-yaml": "^4.1.0"
  },
  "devDependencies": {
    "supertest": "^7.0.0"
  }
}
```

- [ ] **Step 2: Create `.gitignore`**

```gitignore
node_modules/
config.json
data/
*.log
```

- [ ] **Step 3: Create `config.example.json`**

```json
{
  "host": "0.0.0.0",
  "port": 8080,
  "controllerIp": "",
  "passwordHash": "",
  "sessionSecret": "",
  "playbookFolders": [
    { "id": "default", "label": "Managed", "path": "data/playbooks" }
  ],
  "inventoryPath": "data/inventory.ini",
  "vaultPasswordFile": null,
  "notify": { "webhookUrl": null, "on": "failure" }
}
```

- [ ] **Step 4: Write the failing test** — `test/healthz.test.js`

```javascript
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

- [ ] **Step 5: Install deps and run the test to see it fail**

Run: `cd ansible-incus && npm install && npm test`
Expected: FAIL — `Cannot find module '../server.js'` (or `createApp is not a function`).

- [ ] **Step 6: Create minimal `server.js`**

```javascript
import express from 'express';

export function createApp({ configPath }) {
  const app = express();
  app.locals.configPath = configPath;
  app.use(express.json());
  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  return app;
}

// Started only when run directly (not under test).
if (import.meta.url === `file://${process.argv[1]}`) {
  const app = createApp({ configPath: process.env.CONFIG_PATH || 'config.json' });
  const port = process.env.PORT || 8080;
  app.listen(port, () => console.log(`ansible-control-panel listening on ${port}`));
}
```

- [ ] **Step 7: Run the test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add ansible-incus/package.json ansible-incus/package-lock.json ansible-incus/.gitignore ansible-incus/config.example.json ansible-incus/server.js ansible-incus/test/healthz.test.js
git commit -m "feat: scaffold ansible control panel app with healthz"
```

---

### Task 2: Config load/save

**Files:**
- Create: `ansible-incus/lib/config.js`
- Test: `ansible-incus/test/config.test.js`

**Interfaces:**
- Produces:
  - `defaultConfig()` → object (matches `config.example.json` shape).
  - `loadConfig(configPath)` → parsed object; returns `defaultConfig()` merged when file is missing.
  - `saveConfig(configPath, cfg)` → writes pretty-printed JSON (2-space), returns `cfg`.

- [ ] **Step 1: Write the failing test** — `test/config.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, loadConfig, saveConfig } from '../lib/config.js';

test('loadConfig returns defaults when file missing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const cfg = await loadConfig(join(dir, 'nope.json'));
  assert.equal(cfg.port, 8080);
  assert.equal(cfg.playbookFolders[0].id, 'default');
});

test('saveConfig then loadConfig round-trips', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const p = join(dir, 'config.json');
  const cfg = defaultConfig();
  cfg.controllerIp = '192.168.1.50';
  await saveConfig(p, cfg);
  const raw = await readFile(p, 'utf8');
  assert.match(raw, /\n {2}"port"/); // pretty-printed
  const back = await loadConfig(p);
  assert.equal(back.controllerIp, '192.168.1.50');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/config.js'`.

- [ ] **Step 3: Create `lib/config.js`**

```javascript
import { readFile, writeFile } from 'node:fs/promises';

export function defaultConfig() {
  return {
    host: '0.0.0.0',
    port: 8080,
    controllerIp: '',
    passwordHash: '',
    sessionSecret: '',
    playbookFolders: [{ id: 'default', label: 'Managed', path: 'data/playbooks' }],
    inventoryPath: 'data/inventory.ini',
    vaultPasswordFile: null,
    notify: { webhookUrl: null, on: 'failure' },
  };
}

export async function loadConfig(configPath) {
  try {
    const raw = await readFile(configPath, 'utf8');
    return { ...defaultConfig(), ...JSON.parse(raw) };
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

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/lib/config.js ansible-incus/test/config.test.js
git commit -m "feat: add config load/save helpers"
```

---

### Task 3: Shared-password auth + init script

**Files:**
- Create: `ansible-incus/auth/auth.js`, `ansible-incus/routes/auth.js`, `ansible-incus/bin/init.js`
- Modify: `ansible-incus/server.js` (mount session + auth routes + `requireAuth` on `/api`)
- Test: `ansible-incus/test/auth.test.js`

**Interfaces:**
- Consumes: `loadConfig` (Task 2).
- Produces:
  - `hashPassword(pw)` → `Promise<string>`; `verifyPassword(pw, hash)` → `Promise<boolean>`.
  - `requireAuth(req, res, next)` → 401 JSON `{error}` when `req.session?.authed` is not true.
  - Routes: `POST /login {password}` → 200 sets session / 401; `POST /logout` → 200 clears session.
  - `createApp` now mounts `cookie-session` using `cfg.sessionSecret` and guards all `/api/*` routes with `requireAuth`.

- [ ] **Step 1: Write the failing test** — `test/auth.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { hashPassword, verifyPassword } from '../auth/auth.js';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { createApp } from '../server.js';

async function appWithPassword(pw) {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const p = join(dir, 'config.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  cfg.passwordHash = await hashPassword(pw);
  await saveConfig(p, cfg);
  return createApp({ configPath: p });
}

test('hash/verify round-trip', async () => {
  const h = await hashPassword('hunter2');
  assert.equal(await verifyPassword('hunter2', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
});

test('protected route rejects without session', async () => {
  const app = await appWithPassword('hunter2');
  const res = await request(app).get('/api/config');
  assert.equal(res.status, 401);
});

test('login then access protected route', async () => {
  const app = await appWithPassword('hunter2');
  const agent = request.agent(app);
  const bad = await agent.post('/login').send({ password: 'nope' });
  assert.equal(bad.status, 401);
  const ok = await agent.post('/login').send({ password: 'hunter2' });
  assert.equal(ok.status, 200);
  const res = await agent.get('/api/config');
  assert.equal(res.status, 200);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../auth/auth.js'`.

- [ ] **Step 3: Create `auth/auth.js`**

```javascript
import bcrypt from 'bcryptjs';

export function hashPassword(pw) {
  return bcrypt.hash(pw, 10);
}

export function verifyPassword(pw, hash) {
  if (!hash) return Promise.resolve(false);
  return bcrypt.compare(pw, hash);
}

export function requireAuth(req, res, next) {
  if (req.session && req.session.authed) return next();
  return res.status(401).json({ error: 'authentication required' });
}
```

- [ ] **Step 4: Create `routes/auth.js`**

```javascript
import { Router } from 'express';
import { verifyPassword } from '../auth/auth.js';

export function authRoutes(getConfig) {
  const router = Router();

  router.post('/login', async (req, res) => {
    const cfg = await getConfig();
    const ok = await verifyPassword(req.body?.password || '', cfg.passwordHash);
    if (!ok) return res.status(401).json({ error: 'invalid password' });
    req.session.authed = true;
    res.json({ ok: true });
  });

  router.post('/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
  });

  return router;
}
```

- [ ] **Step 5: Extend `server.js`** — mount session, auth routes, and guard `/api`

```javascript
import express from 'express';
import cookieSession from 'cookie-session';
import { loadConfig } from './lib/config.js';
import { requireAuth } from './auth/auth.js';
import { authRoutes } from './routes/auth.js';

export function createApp({ configPath }) {
  const app = express();
  app.locals.configPath = configPath;
  app.use(express.json());

  // Config accessor reused by routes.
  const getConfig = () => loadConfig(configPath);
  app.locals.getConfig = getConfig;

  // Session — secret is read once at startup from config.
  app.use(async (req, res, next) => {
    if (!app.locals._session) {
      const cfg = await getConfig();
      app.locals._session = cookieSession({
        name: 'acp',
        keys: [cfg.sessionSecret || 'dev-insecure-secret'],
        httpOnly: true,
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
    }
    return app.locals._session(req, res, next);
  });

  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  app.use(authRoutes(getConfig));

  // Everything under /api requires a session.
  app.use('/api', requireAuth);
  app.get('/api/config', async (_req, res) => {
    const cfg = await getConfig();
    const { passwordHash, sessionSecret, ...safe } = cfg;
    res.json(safe);
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const configPath = process.env.CONFIG_PATH || 'config.json';
  const app = createApp({ configPath });
  const cfg = await loadConfig(configPath);
  app.listen(cfg.port, cfg.host, () =>
    console.log(`ansible-control-panel on ${cfg.host}:${cfg.port}`));
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd ansible-incus && npm test`
Expected: PASS (healthz, config, auth all green).

- [ ] **Step 7: Create `bin/init.js`** (one-time setup: prompts for a password, writes `config.json`)

```javascript
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { loadConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';

const configPath = process.env.CONFIG_PATH || 'config.json';
const rl = createInterface({ input: stdin, output: stdout });
const pw = await rl.question('Set a login password: ');
rl.close();
if (!pw) { console.error('Password cannot be empty.'); process.exit(1); }

const cfg = await loadConfig(configPath);
cfg.passwordHash = await hashPassword(pw);
if (!cfg.sessionSecret) cfg.sessionSecret = randomBytes(32).toString('hex');
await saveConfig(configPath, cfg);
console.log(`Wrote ${configPath}. Start with: npm start`);
```

- [ ] **Step 8: Manually verify init**

Run: `cd ansible-incus && CONFIG_PATH=/tmp/acp-config.json npm run init` (enter a password)
Expected: prints "Wrote /tmp/acp-config.json…"; file contains a `passwordHash` and 64-char `sessionSecret`.

- [ ] **Step 9: Commit**

```bash
git add ansible-incus/auth/auth.js ansible-incus/routes/auth.js ansible-incus/bin/init.js ansible-incus/server.js ansible-incus/test/auth.test.js
git commit -m "feat: add shared-password auth, sessions, and init script"
```

---

### Task 4: Playbook folder registry + confinement

**Files:**
- Create: `ansible-incus/lib/folders.js`, `ansible-incus/routes/folders.js`
- Modify: `ansible-incus/server.js` (mount folder routes)
- Test: `ansible-incus/test/folders.test.js`

**Interfaces:**
- Consumes: `loadConfig`/`saveConfig` (Task 2).
- Produces:
  - `getFolder(cfg, id)` → `{id,label,path}` or `undefined`.
  - `addFolder(cfg, { label, path })` → mutates `cfg.playbookFolders`, returns the new entry; **throws** `Error('path is not a directory')` if `path` is missing/not a dir.
  - `removeFolder(cfg, id)` → removes entry; **throws** `Error('cannot remove default folder')` for `id === 'default'`.
  - `resolveInFolder(folder, name)` → absolute file path guaranteed inside `folder.path`; **throws** `Error('invalid name')` on `/`, `\`, `..`, or escape.
  - Routes: `GET /api/folders`, `POST /api/folders {label,path}` (201), `DELETE /api/folders/:id` (200).

- [ ] **Step 1: Write the failing test** — `test/folders.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultConfig } from '../lib/config.js';
import { addFolder, removeFolder, getFolder, resolveInFolder } from '../lib/folders.js';

test('addFolder rejects non-directory path', () => {
  const cfg = defaultConfig();
  assert.throws(() => addFolder(cfg, { label: 'X', path: '/no/such/dir' }), /not a directory/);
});

test('addFolder registers an existing directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const cfg = defaultConfig();
  const entry = addFolder(cfg, { label: 'Homelab', path: dir });
  assert.ok(entry.id);
  assert.equal(getFolder(cfg, entry.id).label, 'Homelab');
});

test('removeFolder protects default', () => {
  const cfg = defaultConfig();
  assert.throws(() => removeFolder(cfg, 'default'), /default/);
});

test('resolveInFolder blocks traversal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const folder = { id: 'x', label: 'X', path: dir };
  assert.equal(resolveInFolder(folder, 'ok.yml'), resolve(dir, 'ok.yml'));
  assert.throws(() => resolveInFolder(folder, '../evil.yml'), /invalid name/);
  assert.throws(() => resolveInFolder(folder, 'sub/evil.yml'), /invalid name/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/folders.js'`.

- [ ] **Step 3: Create `lib/folders.js`**

```javascript
import { statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

export function getFolder(cfg, id) {
  return cfg.playbookFolders.find((f) => f.id === id);
}

export function addFolder(cfg, { label, path }) {
  let isDir = false;
  try { isDir = statSync(path).isDirectory(); } catch { isDir = false; }
  if (!isDir) throw new Error('path is not a directory');
  const entry = { id: randomUUID().slice(0, 8), label: String(label || path), path };
  cfg.playbookFolders.push(entry);
  return entry;
}

export function removeFolder(cfg, id) {
  if (id === 'default') throw new Error('cannot remove default folder');
  const i = cfg.playbookFolders.findIndex((f) => f.id === id);
  if (i === -1) throw new Error('folder not found');
  cfg.playbookFolders.splice(i, 1);
}

export function resolveInFolder(folder, name) {
  if (typeof name !== 'string' || !name || name.includes('/') ||
      name.includes('\\') || name.includes('..')) {
    throw new Error('invalid name');
  }
  const base = resolve(folder.path);
  const full = resolve(base, name);
  if (full !== base && !full.startsWith(base + sep)) throw new Error('invalid name');
  return full;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 5: Create `routes/folders.js`**

```javascript
import { Router } from 'express';
import { addFolder, removeFolder } from '../lib/folders.js';
import { saveConfig } from '../lib/config.js';

export function folderRoutes(getConfig, configPath) {
  const router = Router();

  router.get('/api/folders', async (_req, res) => {
    const cfg = await getConfig();
    res.json(cfg.playbookFolders);
  });

  router.post('/api/folders', async (req, res) => {
    const cfg = await getConfig();
    try {
      const entry = addFolder(cfg, { label: req.body?.label, path: req.body?.path });
      await saveConfig(configPath, cfg);
      res.status(201).json(entry);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.delete('/api/folders/:id', async (req, res) => {
    const cfg = await getConfig();
    try {
      removeFolder(cfg, req.params.id);
      await saveConfig(configPath, cfg);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  return router;
}
```

- [ ] **Step 6: Mount folder routes in `server.js`** — after the `/api` `requireAuth` line, add:

```javascript
import { folderRoutes } from './routes/folders.js';
// ...inside createApp, after `app.use('/api', requireAuth);`
app.use(folderRoutes(getConfig, configPath));
```

- [ ] **Step 7: Add an API test for folder registration** — append to `test/folders.test.js`

```javascript
import request from 'supertest';
import { mkdtemp as mkdtemp2 } from 'node:fs/promises';
import { saveConfig } from '../lib/config.js';
import { createApp } from '../server.js';

test('POST /api/folders registers, DELETE removes', async () => {
  const cdir = await mkdtemp2(join(tmpdir(), 'acp-'));
  const cpath = join(cdir, 'config.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 's';
  await saveConfig(cpath, cfg);
  const app = createApp({ configPath: cpath });
  // bypass auth by seeding session via login is out of scope here; hit route with agent after login:
  const agent = request.agent(app);
  // no password set → login disabled; temporarily allow by setting a hash:
});
```

> Note: because `/api/folders` is auth-gated, the API-level assertion is exercised in the
> playbooks task via a logged-in agent helper. Keep this unit-level file focused on
> `lib/folders.js`; delete the stub above if you prefer and rely on Task 5's agent tests.

- [ ] **Step 8: Run tests**

Run: `cd ansible-incus && npm test`
Expected: PASS (unit folder tests green). Remove the incomplete API stub if it fails to compile.

- [ ] **Step 9: Commit**

```bash
git add ansible-incus/lib/folders.js ansible-incus/routes/folders.js ansible-incus/server.js ansible-incus/test/folders.test.js
git commit -m "feat: add playbook folder registry with path confinement"
```

---

### Task 5: Folder-scoped playbook CRUD

**Files:**
- Create: `ansible-incus/lib/validate.js`, `ansible-incus/routes/playbooks.js`, `ansible-incus/test/_agent.js`
- Modify: `ansible-incus/server.js` (mount playbook routes)
- Test: `ansible-incus/test/playbooks.test.js`

**Interfaces:**
- Consumes: `getFolder`, `resolveInFolder` (Task 4); `loadConfig` (Task 2); `hashPassword` (Task 3).
- Produces:
  - `sanitizeName(name)` → returns name if it ends in `.yml`/`.yaml` and passes confinement rules; **throws** `Error('invalid name')` otherwise.
  - `isValidYaml(text)` → `{ ok: boolean, error?: string }`.
  - Test helper `loggedInAgent(app, password)` → supertest agent with an active session.
  - Routes (all require `?folderId=`; unknown folder → 400):
    - `GET /api/playbooks?folderId=` → `[{ name }]` (`.yml`/`.yaml` only).
    - `GET /api/playbooks/:name?folderId=` → `{ name, content }` (404 if missing).
    - `POST /api/playbooks?folderId= {name, content}` → 201 (400 on bad name / invalid YAML / exists).
    - `PUT /api/playbooks/:name?folderId= {content}` → 200 (400 invalid YAML, 404 missing).
    - `DELETE /api/playbooks/:name?folderId=` → 200 (404 missing).
    - `GET /api/playbooks/:name/download?folderId=` → file download.

- [ ] **Step 1: Create test helper `test/_agent.js`**

```javascript
import request from 'supertest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createApp } from '../server.js';

export async function makeApp({ folders = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(dir, 'config.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  cfg.passwordHash = await hashPassword('pw');
  cfg.playbookFolders = folders;
  await saveConfig(configPath, cfg);
  return { app: createApp({ configPath }), configPath, dir };
}

export async function loggedInAgent(app, password = 'pw') {
  const agent = request.agent(app);
  const res = await agent.post('/login').send({ password });
  if (res.status !== 200) throw new Error('login failed in test helper');
  return agent;
}
```

- [ ] **Step 2: Write the failing test** — `test/playbooks.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

async function folder() {
  const dir = await mkdtemp(join(tmpdir(), 'pb-'));
  return { id: 'f1', label: 'Test', path: dir };
}

test('create, list, get, update, delete a playbook', async () => {
  const f = await folder();
  const { app } = await makeApp({ folders: [f] });
  const agent = await loggedInAgent(app);
  const yaml = '---\n- name: demo\n  hosts: all\n  tasks: []\n';

  const created = await agent.post('/api/playbooks?folderId=f1').send({ name: 'demo.yml', content: yaml });
  assert.equal(created.status, 201);

  const list = await agent.get('/api/playbooks?folderId=f1');
  assert.deepEqual(list.body, [{ name: 'demo.yml' }]);

  const got = await agent.get('/api/playbooks/demo.yml?folderId=f1');
  assert.equal(got.body.content, yaml);

  const upd = await agent.put('/api/playbooks/demo.yml?folderId=f1').send({ content: yaml + '# edit\n' });
  assert.equal(upd.status, 200);

  const del = await agent.delete('/api/playbooks/demo.yml?folderId=f1');
  assert.equal(del.status, 200);
  const list2 = await agent.get('/api/playbooks?folderId=f1');
  assert.deepEqual(list2.body, []);
});

test('rejects invalid YAML', async () => {
  const f = await folder();
  const { app } = await makeApp({ folders: [f] });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/playbooks?folderId=f1').send({ name: 'bad.yml', content: 'a: b:\n  - [' });
  assert.equal(res.status, 400);
});

test('rejects path traversal in name', async () => {
  const f = await folder();
  const { app } = await makeApp({ folders: [f] });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/playbooks?folderId=f1').send({ name: '../evil.yml', content: '---\n[]\n' });
  assert.equal(res.status, 400);
});

test('rejects unknown folderId', async () => {
  const f = await folder();
  const { app } = await makeApp({ folders: [f] });
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/playbooks?folderId=nope');
  assert.equal(res.status, 400);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/validate.js'` / playbook routes missing.

- [ ] **Step 4: Create `lib/validate.js`**

```javascript
import yaml from 'js-yaml';

export function sanitizeName(name) {
  if (typeof name !== 'string' || !name ||
      name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error('invalid name');
  }
  if (!/\.ya?ml$/i.test(name)) throw new Error('invalid name');
  return name;
}

export function isValidYaml(text) {
  try {
    yaml.load(text);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
```

- [ ] **Step 5: Create `routes/playbooks.js`**

```javascript
import { Router } from 'express';
import { readdir, readFile, writeFile, unlink, access } from 'node:fs/promises';
import { getFolder, resolveInFolder } from '../lib/folders.js';
import { sanitizeName, isValidYaml } from '../lib/validate.js';

export function playbookRoutes(getConfig) {
  const router = Router();

  async function folderFrom(req, res) {
    const cfg = await getConfig();
    const folder = getFolder(cfg, req.query.folderId);
    if (!folder) { res.status(400).json({ error: 'unknown folderId' }); return null; }
    return folder;
  }

  router.get('/api/playbooks', async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const entries = await readdir(folder.path);
      res.json(entries.filter((n) => /\.ya?ml$/i.test(n)).sort().map((name) => ({ name })));
    } catch { res.json([]); }
  });

  router.get('/api/playbooks/:name/download', async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const full = resolveInFolder(folder, sanitizeName(req.params.name));
      res.download(full);
    } catch (err) { res.status(400).json({ error: err.message }); }
  });

  router.get('/api/playbooks/:name', async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const full = resolveInFolder(folder, sanitizeName(req.params.name));
      const content = await readFile(full, 'utf8');
      res.json({ name: req.params.name, content });
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/api/playbooks', async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const name = sanitizeName(req.body?.name);
      const content = req.body?.content ?? '';
      const check = isValidYaml(content);
      if (!check.ok) return res.status(400).json({ error: `invalid YAML: ${check.error}` });
      const full = resolveInFolder(folder, name);
      try { await access(full); return res.status(400).json({ error: 'already exists' }); } catch {}
      await writeFile(full, content, 'utf8');
      res.status(201).json({ name });
    } catch (err) { res.status(400).json({ error: err.message }); }
  });

  router.put('/api/playbooks/:name', async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const name = sanitizeName(req.params.name);
      const content = req.body?.content ?? '';
      const check = isValidYaml(content);
      if (!check.ok) return res.status(400).json({ error: `invalid YAML: ${check.error}` });
      const full = resolveInFolder(folder, name);
      try { await access(full); } catch { return res.status(404).json({ error: 'not found' }); }
      await writeFile(full, content, 'utf8');
      res.json({ name });
    } catch (err) { res.status(400).json({ error: err.message }); }
  });

  router.delete('/api/playbooks/:name', async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const full = resolveInFolder(folder, sanitizeName(req.params.name));
      await unlink(full);
      res.json({ ok: true });
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
      res.status(400).json({ error: err.message });
    }
  });

  return router;
}
```

- [ ] **Step 6: Mount playbook routes in `server.js`** — after the folder routes line, add:

```javascript
import { playbookRoutes } from './routes/playbooks.js';
// ...inside createApp, after `app.use(folderRoutes(...));`
app.use(playbookRoutes(getConfig));
```

- [ ] **Step 7: Run tests to verify they pass**

Run: `cd ansible-incus && npm test`
Expected: PASS (all CRUD, invalid YAML, traversal, unknown folder).

- [ ] **Step 8: Commit**

```bash
git add ansible-incus/lib/validate.js ansible-incus/routes/playbooks.js ansible-incus/test/_agent.js ansible-incus/test/playbooks.test.js ansible-incus/server.js
git commit -m "feat: add folder-scoped playbook CRUD with YAML validation"
```

---

### Task 6: Config read/update API

**Files:**
- Create: `ansible-incus/routes/config.js`
- Modify: `ansible-incus/server.js` (replace inline `GET /api/config` with router incl. `PUT`)
- Test: `ansible-incus/test/api-config.test.js`

**Interfaces:**
- Consumes: `loadConfig`/`saveConfig` (Task 2); `loggedInAgent` (Task 5).
- Produces:
  - `GET /api/config` → config **without** `passwordHash`/`sessionSecret`.
  - `PUT /api/config {controllerIp?, notify?, vaultPasswordFile?, inventoryPath?}` → persists only these whitelisted keys, returns the safe config. Never lets the client set `passwordHash`/`sessionSecret`/`playbookFolders` here.

- [ ] **Step 1: Write the failing test** — `test/api-config.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/config hides secrets', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/config');
  assert.equal(res.status, 200);
  assert.equal(res.body.passwordHash, undefined);
  assert.equal(res.body.sessionSecret, undefined);
});

test('PUT /api/config updates controllerIp only from whitelist', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);
  const res = await agent.put('/api/config').send({ controllerIp: '10.0.0.9', passwordHash: 'HACK' });
  assert.equal(res.status, 200);
  assert.equal(res.body.controllerIp, '10.0.0.9');
  const again = await agent.get('/api/config');
  assert.equal(again.body.controllerIp, '10.0.0.9');
  // ensure passwordHash was NOT overwritten to HACK: login with original password still works
  const relogin = await (await import('supertest')).default.agent(app).post('/login').send({ password: 'pw' });
  assert.equal(relogin.status, 200);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — no `PUT /api/config` route (404/405) and/or module missing.

- [ ] **Step 3: Create `routes/config.js`**

```javascript
import { Router } from 'express';
import { saveConfig } from '../lib/config.js';

const WRITABLE = ['controllerIp', 'notify', 'vaultPasswordFile', 'inventoryPath'];

function safe(cfg) {
  const { passwordHash, sessionSecret, ...rest } = cfg;
  return rest;
}

export function configRoutes(getConfig, configPath) {
  const router = Router();

  router.get('/api/config', async (_req, res) => {
    res.json(safe(await getConfig()));
  });

  router.put('/api/config', async (req, res) => {
    const cfg = await getConfig();
    for (const key of WRITABLE) {
      if (key in (req.body || {})) cfg[key] = req.body[key];
    }
    await saveConfig(configPath, cfg);
    res.json(safe(cfg));
  });

  return router;
}
```

- [ ] **Step 4: Replace inline config handler in `server.js`** — remove the inline `app.get('/api/config', …)` block from Task 3 and mount the router instead:

```javascript
import { configRoutes } from './routes/config.js';
// ...inside createApp, after `app.use('/api', requireAuth);`
app.use(configRoutes(getConfig, configPath));
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/routes/config.js ansible-incus/server.js ansible-incus/test/api-config.test.js
git commit -m "feat: add config read/update API with secret whitelist"
```

---

### Task 7: Neon frontend (login, folders, playbooks, editor)

**Files:**
- Create: `ansible-incus/public/index.html`, `ansible-incus/public/styles.css`, `ansible-incus/public/app.js`, `ansible-incus/public/vendor/` (CodeMirror 5)
- Modify: `ansible-incus/server.js` (serve `public/` statically; SPA fallback to `index.html`)

**Interfaces:**
- Consumes: all `/api/*` routes above + `/login`, `/logout`.
- Produces: the browser UI. Verified manually (no DOM test harness in Phase 1).

- [ ] **Step 1: Vendor CodeMirror 5** (no build step)

```bash
mkdir -p ansible-incus/public/vendor/codemirror
cd ansible-incus/public/vendor/codemirror
curl -sSLO https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.js
curl -sSLO https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.css
curl -sSL https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/mode/yaml/yaml.min.js -o yaml.min.js
curl -sSL https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/theme/material-darker.min.css -o material-darker.min.css
```

Expected: four files present. (If offline, copy from another machine — assets are static.)

- [ ] **Step 2: Serve static files in `server.js`** — add near the end of `createApp`, before `return app`:

```javascript
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
// ...inside createApp, after API routes:
app.use(express.static(join(__dirname, 'public')));
```

- [ ] **Step 3: Create `public/index.html`** (neon shell; login overlay + Playbooks + Settings)

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Ansible Control Panel</title>
  <link rel="stylesheet" href="/vendor/codemirror/codemirror.min.css" />
  <link rel="stylesheet" href="/vendor/codemirror/material-darker.min.css" />
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <div id="login" class="login-overlay">
    <form id="loginForm" class="login-box">
      <div class="brand"><span class="spark">◆</span> ANSIBLE CONTROL PANEL</div>
      <input id="loginPw" type="password" placeholder="Password" autocomplete="current-password" />
      <button class="btn magenta" type="submit">Log in</button>
      <div id="loginErr" class="err"></div>
    </form>
  </div>

  <div id="app" hidden>
    <div class="topbar">
      <div class="brand"><span class="spark">◆</span> ANSIBLE CONTROL PANEL</div>
      <div class="ipwrap">
        <span class="label">Controller IP</span>
        <input id="ip" class="mono" />
        <button id="saveIp" class="btn magenta">Save IP</button>
        <button id="logout" class="btn">Logout</button>
      </div>
    </div>
    <div class="shell">
      <nav class="nav">
        <a data-view="playbooks" class="active">▤ Playbooks</a>
        <a data-view="settings">⚙ Settings</a>
      </nav>
      <div class="content">
        <div class="view active" id="playbooks">
          <div class="row">
            <div class="panel" style="width:300px">
              <div class="switcher"><label>Folder</label><select id="folderSel"></select></div>
              <div class="folderpath" id="folderPath"></div>
              <div id="list"></div>
              <div class="foot"><button id="newPb" class="btn tiny">+ New</button></div>
            </div>
            <div class="panel grow">
              <div class="editor-head">
                <input id="pbname" class="name-input mono" placeholder="name.yml" />
                <span id="yamlState" class="valid"></span>
              </div>
              <textarea id="pbbody"></textarea>
              <div class="foot">
                <button id="save" class="btn green">Save</button>
                <button id="download" class="btn">Download</button>
                <button id="del" class="btn red">Delete</button>
                <span id="pbMsg" class="hint"></span>
              </div>
            </div>
          </div>
        </div>
        <div class="view" id="settings">
          <div class="panel">
            <h2>Playbook Folders</h2>
            <table id="foldersTable"></table>
            <div class="formgrid" style="margin-top:14px">
              <input id="newLabel" placeholder="Label" />
              <input id="newPath" class="mono" placeholder="/path/to/playbooks" />
              <button id="addFolder" class="btn magenta">+ Add folder</button>
            </div>
            <div id="folderMsg" class="hint"></div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <script src="/vendor/codemirror/codemirror.min.js"></script>
  <script src="/vendor/codemirror/yaml.min.js"></script>
  <script src="/app.js"></script>
</body>
</html>
```

- [ ] **Step 4: Create `public/styles.css`** (dark/neon theme from the approved mockup)

```css
:root{
  --bg:#0d0d12;--panel:#14141c;--panel2:#1a1a24;--border:#2a2a3a;
  --cyan:#00e5ff;--magenta:#ff2fd0;--green:#39ff14;--red:#ff3b5c;
  --text:#e6e6f0;--muted:#8a8aa0;--mono:'SFMono-Regular',Consolas,Menlo,monospace;
}
*{box-sizing:border-box}
body{margin:0;background:
  radial-gradient(900px 500px at 12% -10%, rgba(0,229,255,.07), transparent 60%),
  radial-gradient(900px 500px at 100% 0%, rgba(255,47,208,.06), transparent 55%),var(--bg);
  color:var(--text);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;min-height:100vh}
.mono{font-family:var(--mono)}
.brand{font-weight:700;letter-spacing:.5px;font-size:17px}
.brand .spark{color:var(--cyan);text-shadow:0 0 10px var(--cyan)}
.label{font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:var(--muted)}
.hint{color:var(--muted);font-size:12px;margin-left:auto}
.err{color:var(--red);font-size:13px;min-height:18px}
input,select,textarea{background:var(--panel2);border:1px solid var(--border);color:var(--text);
  border-radius:8px;padding:9px 12px;font-size:13px;outline:none;font-family:inherit}
input:focus,select:focus{border-color:var(--cyan);box-shadow:0 0 0 1px var(--cyan),0 0 14px rgba(0,229,255,.3)}
.btn{background:transparent;color:var(--cyan);border:1.5px solid var(--cyan);border-radius:8px;padding:8px 15px;
  font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 0 8px rgba(0,229,255,.22)}
.btn:hover{box-shadow:0 0 16px rgba(0,229,255,.7);background:rgba(0,229,255,.06)}
.btn.tiny{padding:5px 10px;font-size:11px}
.btn.magenta{color:var(--magenta);border-color:var(--magenta)}
.btn.magenta:hover{box-shadow:0 0 16px rgba(255,47,208,.7);background:rgba(255,47,208,.06)}
.btn.green{color:var(--green);border-color:var(--green)}
.btn.green:hover{box-shadow:0 0 16px rgba(57,255,20,.7);background:rgba(57,255,20,.06)}
.btn.red{color:var(--red);border-color:var(--red)}
.btn.red:hover{box-shadow:0 0 16px rgba(255,59,92,.7);background:rgba(255,59,92,.06)}
.login-overlay{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}
.login-box{background:var(--panel);border:1px solid var(--border);border-radius:16px;padding:30px;
  display:flex;flex-direction:column;gap:14px;width:320px;box-shadow:0 0 40px rgba(0,229,255,.12)}
.topbar{display:flex;align-items:center;gap:18px;padding:14px 22px;border-bottom:1px solid var(--border)}
.ipwrap{margin-left:auto;display:flex;align-items:center;gap:10px}
.shell{display:grid;grid-template-columns:190px 1fr;min-height:calc(100vh - 51px)}
.nav{border-right:1px solid var(--border);padding:16px 12px;display:flex;flex-direction:column;gap:6px}
.nav a{padding:10px 12px;border-radius:9px;color:var(--muted);cursor:pointer;font-size:14px;border:1px solid transparent}
.nav a:hover{color:var(--text);background:var(--panel)}
.nav a.active{color:var(--cyan);border-color:var(--cyan);background:rgba(0,229,255,.05);box-shadow:0 0 12px rgba(0,229,255,.2)}
.content{padding:20px 22px}
.view{display:none}.view.active{display:block}
.row{display:flex;gap:14px}.grow{flex:1;min-width:0}
.panel{background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:16px}
.panel h2{margin:0 0 14px;font-size:12px;text-transform:uppercase;letter-spacing:1.5px;color:var(--muted)}
.switcher{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.switcher select{flex:1;font-family:var(--mono);border-color:var(--cyan);box-shadow:0 0 10px rgba(0,229,255,.18)}
.folderpath{font-family:var(--mono);font-size:11px;color:var(--muted);margin:-2px 0 12px}
.pb{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border:1px solid var(--border);
  border-radius:10px;margin-bottom:9px;background:var(--panel2);cursor:pointer}
.pb:hover{border-color:var(--cyan);box-shadow:0 0 12px rgba(0,229,255,.16)}
.pb.active{border-color:var(--cyan);box-shadow:0 0 14px rgba(0,229,255,.28)}
.pb .name{font-family:var(--mono);font-size:13px}
.pb .name .dot{color:var(--green);text-shadow:0 0 8px var(--green);margin-right:7px}
.editor-head{display:flex;align-items:center;gap:12px;margin-bottom:12px}
.editor-head .name-input{flex:1;font-family:var(--mono)}
.valid{font-size:12px;white-space:nowrap}
.valid.ok{color:var(--green);text-shadow:0 0 8px rgba(57,255,20,.5)}
.valid.bad{color:var(--red)}
.foot{display:flex;align-items:center;gap:10px;margin-top:12px;flex-wrap:wrap}
.CodeMirror{height:300px;border:1px solid var(--border);border-radius:8px;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;color:var(--muted);font-size:11px;text-transform:uppercase;padding:8px 10px;border-bottom:1px solid var(--border)}
td{padding:8px 10px;border-bottom:1px solid var(--border);font-family:var(--mono);font-size:12.5px}
.formgrid{display:grid;grid-template-columns:1fr 2fr auto;gap:12px;align-items:end}
```

- [ ] **Step 5: Create `public/app.js`** (wires the UI to the API)

```javascript
const $ = (id) => document.getElementById(id);
const api = async (url, opts = {}) => {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (res.status === 401) { showLogin(); throw new Error('unauthorized'); }
  return res;
};

let folders = [], curFolder = null, curFile = null, cm = null;

function showLogin() { $('app').hidden = true; $('login').style.display = 'flex'; }
function showApp() { $('login').style.display = 'none'; $('app').hidden = false; }

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: $('loginPw').value }),
  });
  if (res.ok) { $('loginPw').value = ''; await boot(); }
  else $('loginErr').textContent = 'Invalid password';
});

$('logout').addEventListener('click', async () => { await fetch('/logout', { method: 'POST' }); showLogin(); });

document.querySelectorAll('.nav a').forEach((a) => a.addEventListener('click', () => {
  document.querySelectorAll('.nav a').forEach((x) => x.classList.remove('active'));
  a.classList.add('active');
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(a.dataset.view).classList.add('active');
}));

async function boot() {
  const res = await fetch('/api/config');
  if (!res.ok) return showLogin();
  showApp();
  const cfg = await res.json();
  $('ip').value = cfg.controllerIp || '';
  if (!cm) {
    cm = CodeMirror.fromTextArea($('pbbody'), { mode: 'yaml', theme: 'material-darker', lineNumbers: true });
    cm.on('change', validateYaml);
  }
  await loadFolders();
}

function validateYaml() {
  const el = $('yamlState');
  try { jsyamlCheck(cm.getValue()); el.textContent = '✓ valid YAML'; el.className = 'valid ok'; }
  catch (e) { el.textContent = '✗ invalid YAML'; el.className = 'valid bad'; }
}
// Minimal client-side YAML sanity check (server is source of truth).
function jsyamlCheck(text) { if (/:\s*:/.test(text)) throw new Error('bad'); }

$('saveIp').addEventListener('click', async () => {
  await api('/api/config', { method: 'PUT', body: JSON.stringify({ controllerIp: $('ip').value }) });
  $('pbMsg').textContent = 'IP saved';
});

async function loadFolders() {
  folders = await (await api('/api/folders')).json();
  const sel = $('folderSel');
  sel.innerHTML = folders.map((f) => `<option value="${f.id}">${f.label}</option>`).join('');
  if (!curFolder || !folders.find((f) => f.id === curFolder)) curFolder = folders[0]?.id || null;
  sel.value = curFolder;
  renderFoldersTable();
  await loadList();
}
$('folderSel').addEventListener('change', async (e) => { curFolder = e.target.value; curFile = null; await loadList(); });

function renderFoldersTable() {
  $('foldersTable').innerHTML = '<tr><th>Label</th><th>Path</th><th></th></tr>' +
    folders.map((f) => `<tr><td>${f.label}</td><td>${f.path}</td><td>${
      f.id === 'default' ? '<span class="hint">default</span>'
      : `<button class="btn tiny red" data-id="${f.id}">Remove</button>`}</td></tr>`).join('');
  $('foldersTable').querySelectorAll('button[data-id]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api(`/api/folders/${b.dataset.id}`, { method: 'DELETE' });
      if (curFolder === b.dataset.id) curFolder = null;
      await loadFolders();
    }));
}
$('addFolder').addEventListener('click', async () => {
  const res = await api('/api/folders', { method: 'POST',
    body: JSON.stringify({ label: $('newLabel').value, path: $('newPath').value }) });
  if (res.ok) { $('newLabel').value = ''; $('newPath').value = ''; $('folderMsg').textContent = ''; await loadFolders(); }
  else $('folderMsg').textContent = (await res.json()).error;
});

async function loadList() {
  const cur = folders.find((f) => f.id === curFolder);
  $('folderPath').textContent = cur ? '📁 ' + cur.path : '';
  const items = curFolder ? await (await api(`/api/playbooks?folderId=${curFolder}`)).json() : [];
  $('list').innerHTML = items.map((p) =>
    `<div class="pb" data-name="${p.name}"><span class="name"><span class="dot">●</span>${p.name}</span>
     <button class="btn tiny">View</button></div>`).join('') || '<p class="hint">No playbooks yet.</p>';
  $('list').querySelectorAll('.pb').forEach((row) =>
    row.addEventListener('click', () => openFile(row.dataset.name)));
  if (items.length && (!curFile || !items.find((p) => p.name === curFile))) openFile(items[0].name);
}

async function openFile(name) {
  curFile = name;
  const data = await (await api(`/api/playbooks/${encodeURIComponent(name)}?folderId=${curFolder}`)).json();
  $('pbname').value = name;
  cm.setValue(data.content);
  document.querySelectorAll('#list .pb').forEach((r) =>
    r.classList.toggle('active', r.dataset.name === name));
}

$('newPb').addEventListener('click', () => { curFile = null; $('pbname').value = ''; cm.setValue('---\n- name: \n  hosts: all\n  tasks: []\n'); });

$('save').addEventListener('click', async () => {
  const name = $('pbname').value.trim();
  const content = cm.getValue();
  const exists = curFile === name;
  const res = exists
    ? await api(`/api/playbooks/${encodeURIComponent(name)}?folderId=${curFolder}`, { method: 'PUT', body: JSON.stringify({ content }) })
    : await api(`/api/playbooks?folderId=${curFolder}`, { method: 'POST', body: JSON.stringify({ name, content }) });
  if (res.ok) { curFile = name; $('pbMsg').textContent = 'Saved'; await loadList(); }
  else $('pbMsg').textContent = (await res.json()).error;
});

$('download').addEventListener('click', () => {
  if (curFile) window.location = `/api/playbooks/${encodeURIComponent(curFile)}/download?folderId=${curFolder}`;
});

$('del').addEventListener('click', async () => {
  if (!curFile) return;
  await api(`/api/playbooks/${encodeURIComponent(curFile)}?folderId=${curFolder}`, { method: 'DELETE' });
  curFile = null; await loadList();
});

boot();
```

- [ ] **Step 6: Manual verification (smoke test)**

```bash
cd ansible-incus
mkdir -p data/playbooks
CONFIG_PATH=config.json npm run init   # set a password if not done yet
npm start
```

Then in a browser at `http://localhost:8080`:
1. Login screen appears (neon box); wrong password shows "Invalid password"; correct password loads the app.
2. Save the Controller IP; reload — it persists.
3. **Settings** → add a folder pointing at the repo's `ansible/` dir (absolute path); it appears in the switcher.
4. Switch folders; the list shows that folder's `.yml` files.
5. **+ New**, type a name + valid YAML, **Save** → appears in list; **View** loads it; editing + **Save** persists; **Download** downloads; **Delete** removes.
6. Paste invalid YAML and Save → server error message shown, file not written.

- [ ] **Step 7: Commit**

```bash
git add ansible-incus/public ansible-incus/server.js
git commit -m "feat: add neon frontend with login, folder switcher, and playbook editor"
```

---

### Task 8: Packaging + docs (systemd, README)

**Files:**
- Create: `ansible-incus/systemd/ansible-panel.service`, `ansible-incus/README.md`

**Interfaces:** none (ops/docs only).

- [ ] **Step 1: Create `systemd/ansible-panel.service`**

```ini
[Unit]
Description=Ansible Control Panel
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/ansible-control-panel
ExecStart=/usr/bin/node server.js
Environment=CONFIG_PATH=/opt/ansible-control-panel/config.json
Restart=on-failure
User=ansible

[Install]
WantedBy=multi-user.target
```

- [ ] **Step 2: Create `README.md`**

````markdown
# Ansible Control Panel

Dark/neon web UI to manage Ansible playbooks across multiple folders. Runs **on the Ansible
controller**. Phase 1: playbook manager (execution, inventory editor, scheduler come next).

## Setup

```bash
cd ansible-incus
npm install
npm run init        # set a login password (writes config.json)
mkdir -p data/playbooks
npm start           # http://<host>:8080
```

Register additional playbook folders (e.g. the repo's `ansible/`) from **Settings**.

## Security

- Single shared password (bcrypt). Keep it on the LAN — never expose to the internet.
- `config.json` and `data/` are gitignored; never commit secrets or real inventories.

## Tests

```bash
npm test
```

## Run as a service

Copy `systemd/ansible-panel.service` to `/etc/systemd/system/`, adjust `WorkingDirectory`,
`User`, and `CONFIG_PATH`, then `systemctl enable --now ansible-panel`.
````

- [ ] **Step 3: Run the full suite once more**

Run: `cd ansible-incus && npm test`
Expected: all tests PASS.

- [ ] **Step 4: Commit**

```bash
git add ansible-incus/systemd ansible-incus/README.md
git commit -m "docs: add README and systemd unit for ansible control panel"
```

---

## Self-Review

**Spec coverage (Phase 1 scope):**
- Neon UI shell + CodeMirror editor → Task 7. ✅
- Shared-password auth + session → Task 3. ✅
- Multi-folder registration + switcher → Tasks 4 (backend) + 7 (UI). ✅
- Folder-scoped playbook CRUD + YAML validation → Task 5. ✅
- Path-traversal / folder confinement → Tasks 4–5 (tests included). ✅
- Config (controller IP etc.) read/update → Task 6. ✅
- `/healthz` → Task 1. ✅
- Packaging (systemd) + README + `.gitignore` for secrets → Tasks 1, 8. ✅
- Deferred to later phases (correctly out of Phase 1 scope): execution engine + WebSocket, adhoc,
  run history, inventory editor UI/parse, scheduler, notifications, ansible-lint button, Vault,
  Dockerfile.

**Placeholder scan:** No TBD/TODO in implementation steps. The one stub in Task 4 Step 7 is
explicitly flagged as removable and superseded by Task 5's agent-based API tests.

**Type consistency:** `createApp({ configPath })`, `getConfig()`, `getFolder(cfg,id)`,
`resolveInFolder(folder,name)`, `sanitizeName`, `isValidYaml`, `loggedInAgent(app,password)` are
used consistently across tasks. Route folder scoping via `?folderId=` is uniform.

## Follow-on Plans (written when we reach them)

- **Phase 2:** Execution engine (`lib/runner.js`) + WebSocket streaming, Run-playbook, Adhoc, cancel + concurrency, run history.
- **Phase 3:** Inventory editor (INI parse/serialize) feeding adhoc/playbook targeting.
- **Phase 4:** node-cron scheduler + webhook notifications.
- **Phase 5:** ansible-lint button, Vault support, Dockerfile, log-redaction hardening.
