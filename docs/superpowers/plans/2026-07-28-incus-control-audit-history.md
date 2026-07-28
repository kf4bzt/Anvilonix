# Audit / Event History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record every mutation (and login/logout, including failures) into the existing operational audit store via one generic middleware, and add an admin-only Audit center to view it.

**Architecture:** A pure classifier (`lib/auditLog.js`) turns a request into a semantic event; a single middleware in `server.js` records it at `res.on('finish')` (fire-and-forget, never logs bodies). `listAudit` gains an `outcome` filter. The frontend adds an admin Audit center reusing the existing center shell.

**Tech Stack:** Node.js ESM, Express, `node --test` + `supertest`, vanilla browser JS (no build step).

## Global Constraints

- ESM only; Node 22; no new dependencies.
- The audit middleware records only method/path/status/user/role — **never `req.body`** (no password capture). The only `req.body` read is the attempted username on `/login`, via `auditActor`.
- Audit writes are fire-and-forget after the response (`res.on('finish')`) and must never affect or fail the request.
- The audit viewer is admin-only: nav entry `.admin-only` and the API already uses `requireRole('admin')`.
- Frontend interpolation into `innerHTML` must wrap every value in the existing `escapeHtml()` (XSS) — matches the other centers.
- Event shape: `{ id, timestamp, type, action, resource, serverId, path, method, status, outcome, username, role }` (`id`/`timestamp` added by `appendAudit`).

---

### Task 1: Pure audit classifier (`lib/auditLog.js`)

**Files:**
- Create: `incus-control/lib/auditLog.js`
- Test: `incus-control/test/auditLog.test.js`

**Interfaces:**
- Produces:
  - `isAuditable(method, path) -> boolean`
  - `classifyAudit(method, path) -> { type, action, resource, serverId }`
  - `auditActor(req) -> string`
  - `buildAuditEntry(req, res, actor, classification) -> entry object`

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/auditLog.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAuditable, classifyAudit, auditActor, buildAuditEntry } from '../lib/auditLog.js';

test('isAuditable: mutations on /api and auth paths only', () => {
  assert.equal(isAuditable('GET', '/api/servers'), false);
  assert.equal(isAuditable('POST', '/api/servers'), true);
  assert.equal(isAuditable('DELETE', '/api/servers/abc/instances/web'), true);
  assert.equal(isAuditable('POST', '/login'), true);
  assert.equal(isAuditable('POST', '/logout'), true);
  assert.equal(isAuditable('POST', '/healthz'), false);
  assert.equal(isAuditable('GET', '/login'), false);
});

test('classifyAudit: auth, server, user', () => {
  assert.deepEqual(classifyAudit('POST', '/login'), { type: 'auth', action: 'auth.login', resource: undefined, serverId: undefined });
  assert.equal(classifyAudit('POST', '/logout').action, 'auth.logout');
  assert.equal(classifyAudit('POST', '/api/servers').action, 'server.add');
  assert.equal(classifyAudit('DELETE', '/api/servers/s1').action, 'server.remove');
  assert.equal(classifyAudit('PUT', '/api/servers/s1').action, 'server.update');
  assert.equal(classifyAudit('POST', '/api/users').action, 'user.create');
  assert.deepEqual(classifyAudit('DELETE', '/api/users/u1'), { type: 'user', action: 'user.delete', resource: 'u1', serverId: undefined });
});

test('classifyAudit: instance + snapshot + resource carry serverId/resource', () => {
  assert.deepEqual(classifyAudit('POST', '/api/servers/s1/instances'), { type: 'instance', action: 'instance.create', resource: undefined, serverId: 's1' });
  assert.deepEqual(classifyAudit('POST', '/api/servers/s1/instances/web/action'), { type: 'instance', action: 'instance.action', resource: 'web', serverId: 's1' });
  assert.equal(classifyAudit('PUT', '/api/servers/s1/instances/web/config').action, 'instance.config');
  assert.equal(classifyAudit('DELETE', '/api/servers/s1/instances/web').action, 'instance.delete');
  assert.equal(classifyAudit('POST', '/api/servers/s1/instances/web/snapshots').action, 'snapshot.create');
  assert.equal(classifyAudit('DELETE', '/api/servers/s1/instances/web/snapshots/s').action, 'snapshot.delete');
  assert.equal(classifyAudit('POST', '/api/servers/s1/networks').action, 'resource.networks.create');
  assert.deepEqual(classifyAudit('DELETE', '/api/servers/s1/storage-pools/p1'), { type: 'resource', action: 'resource.storage-pools.delete', resource: 'p1', serverId: 's1' });
  assert.equal(classifyAudit('PUT', '/api/operations/recommendations/k1').action, 'recommendation.update');
});

test('classifyAudit: unknown path falls back to generic', () => {
  assert.deepEqual(classifyAudit('POST', '/api/whatever/x'), { type: 'api', action: 'POST /api/whatever/x', resource: undefined, serverId: undefined });
});

test('auditActor: session, then login body username, then anonymous', () => {
  assert.equal(auditActor({ session: { username: 'admin' }, path: '/api/users' }), 'admin');
  assert.equal(auditActor({ session: {}, path: '/login', body: { username: 'eve' } }), 'eve');
  assert.equal(auditActor({ session: {}, path: '/api/servers', body: {} }), 'anonymous');
});

test('buildAuditEntry maps status→outcome and never includes body', () => {
  const req = { path: '/api/servers/s1/instances/web/action', method: 'POST', session: { role: 'viewer' }, body: { secret: 'nope' } };
  const entry = buildAuditEntry(req, { statusCode: 403 }, 'viewer1', classifyAudit('POST', req.path));
  assert.equal(entry.outcome, 'failure');
  assert.equal(entry.status, 403);
  assert.equal(entry.username, 'viewer1');
  assert.equal(entry.role, 'viewer');
  assert.equal(entry.action, 'instance.action');
  assert.equal(entry.path, '/api/servers/s1/instances/web/action');
  assert.equal('body' in entry, false);
  assert.equal(buildAuditEntry({ path: '/x', method: 'POST', session: null }, { statusCode: 200 }, 'a', { type: 'api', action: 'x' }).role, null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/auditLog.test.js`
Expected: FAIL — `Cannot find module '../lib/auditLog.js'`.

- [ ] **Step 3: Write minimal implementation**

Create `incus-control/lib/auditLog.js`:

```js
// Pure audit helpers: classify a mutating request into a semantic event.
// No I/O — consumed by the audit middleware in server.js, unit-tested here.

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isAuditable(method, path) {
  if (!MUTATING.has(method)) return false;
  return path === '/login' || path === '/logout' || path.startsWith('/api/');
}

const S = '([^/]+)'; // one path segment
// Ordered rules; first match wins. action(method, match) -> string.
const RULES = [
  { re: /^\/login$/, type: 'auth', action: () => 'auth.login' },
  { re: /^\/logout$/, type: 'auth', action: () => 'auth.logout' },

  { re: /^\/api\/servers$/, type: 'server', action: () => 'server.add' },
  { re: new RegExp(`^/api/servers/${S}$`), type: 'server', action: (m) => (m === 'DELETE' ? 'server.remove' : 'server.update'), resource: (x) => x[1] },

  { re: /^\/api\/users$/, type: 'user', action: () => 'user.create' },
  { re: new RegExp(`^/api/users/${S}$`), type: 'user', action: (m) => (m === 'DELETE' ? 'user.delete' : 'user.update'), resource: (x) => x[1] },

  { re: new RegExp(`^/api/servers/${S}/instances$`), type: 'instance', action: () => 'instance.create', serverId: (x) => x[1] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/action$`), type: 'instance', action: () => 'instance.action', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/config$`), type: 'instance', action: () => 'instance.config', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/ports`), type: 'instance', action: () => 'instance.ports', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/nics`), type: 'instance', action: () => 'instance.nics', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/profiles$`), type: 'instance', action: () => 'instance.profiles', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/snapshots`), type: 'snapshot', action: (m) => (m === 'DELETE' ? 'snapshot.delete' : m === 'PUT' ? 'snapshot.restore' : 'snapshot.create'), serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}$`), type: 'instance', action: (m) => (m === 'DELETE' ? 'instance.delete' : 'instance.update'), serverId: (x) => x[1], resource: (x) => x[2] },

  { re: new RegExp(`^/api/servers/${S}/(profiles|networks|storage-pools)$`), type: 'resource', action: (m, x) => `resource.${x[2]}.create`, serverId: (x) => x[1] },
  { re: new RegExp(`^/api/servers/${S}/(profiles|networks|storage-pools)/${S}$`), type: 'resource', action: (m, x) => `resource.${x[2]}.${m === 'DELETE' ? 'delete' : 'update'}`, serverId: (x) => x[1], resource: (x) => x[3] },

  { re: new RegExp(`^/api/operations/recommendations/${S}$`), type: 'recommendation', action: () => 'recommendation.update', resource: (x) => x[1] },
];

export function classifyAudit(method, path) {
  for (const rule of RULES) {
    const match = path.match(rule.re);
    if (match) {
      return {
        type: rule.type,
        action: rule.action(method, match),
        resource: rule.resource ? rule.resource(match) : undefined,
        serverId: rule.serverId ? rule.serverId(match) : undefined,
      };
    }
  }
  return { type: 'api', action: `${method} ${path}`, resource: undefined, serverId: undefined };
}

export function auditActor(req) {
  if (req.session && req.session.username) return req.session.username;
  if (req.path === '/login' && req.body && typeof req.body.username === 'string') return req.body.username;
  return 'anonymous';
}

export function buildAuditEntry(req, res, actor, classification) {
  return {
    type: classification.type,
    action: classification.action,
    resource: classification.resource,
    serverId: classification.serverId,
    path: req.path,
    method: req.method,
    status: res.statusCode,
    outcome: res.statusCode < 400 ? 'success' : 'failure',
    username: actor,
    role: (req.session && req.session.role) || null,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/auditLog.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/auditLog.js incus-control/test/auditLog.test.js
git commit -m "feat(incus-control): pure audit-event classifier lib"
```

---

### Task 2: Audit middleware + store/route/harness wiring

**Files:**
- Modify: `incus-control/server.js` (import + middleware after the session block)
- Modify: `incus-control/lib/operationalStore.js` (`listAudit` outcome filter + `flush()`)
- Modify: `incus-control/routes/operations.js` (pass `outcome`; remove redundant `appendAudit`)
- Modify: `incus-control/test/_agent.js` (thread `operationalDataPath`)
- Test: `incus-control/test/audit-api.test.js`

**Interfaces:**
- Consumes: Task 1's `isAuditable`, `classifyAudit`, `auditActor`, `buildAuditEntry`; the in-scope `operationalStore` in `createApp`.
- Produces: `operationalStore.flush()` (awaits pending writes — used by tests); `listAudit({ …, outcome })`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/audit-api.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('mutations, forbidden attempts, and failed logins are audited; GETs and bodies are not', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const admin = await loggedInAgent(app); // admin
  const viewer = await loggedInAgent(app, 'pw', 'val');

  // success: add a server (admin)
  const srv = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  assert.equal(srv.status, 201);
  // forbidden: viewer tries an instance action -> 403
  const forbidden = await viewer.post(`/api/servers/${srv.body.id}/instances/web/action`).send({ action: 'stop' });
  assert.equal(forbidden.status, 403);
  // failed login (records attempted username, no password)
  const badLogin = await loggedInAgent(app, 'wrong', 'val').catch(() => null);
  assert.equal(badLogin, null);
  // a GET that must NOT be audited
  await admin.get('/api/servers');

  await app.locals.operationalStore.flush(); // ensure fire-and-forget writes landed

  const audit = (await admin.get('/api/operations/audit?limit=500')).body;
  const serialized = JSON.stringify(audit);
  assert.ok(!serialized.includes('"password"') && !serialized.includes('wrong'), 'no password/body captured');

  const addEvent = audit.find((e) => e.action === 'server.add');
  assert.equal(addEvent.outcome, 'success');
  assert.equal(addEvent.username, 'admin');

  const denied = audit.find((e) => e.action === 'instance.action');
  assert.equal(denied.outcome, 'failure');
  assert.equal(denied.status, 403);
  assert.equal(denied.username, 'val');

  const failedLogin = audit.find((e) => e.action === 'auth.login' && e.outcome === 'failure');
  assert.equal(failedLogin.username, 'val');

  assert.ok(!audit.some((e) => e.method === 'GET'), 'GETs are not audited');
});

test('audit outcome filter + admin gate', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  await viewer.post(`/api/servers/${srv.body.id}/instances/web/action`).send({ action: 'stop' }); // 403
  await app.locals.operationalStore.flush();

  const failures = (await admin.get('/api/operations/audit?outcome=failure')).body;
  assert.ok(failures.length >= 1 && failures.every((e) => e.outcome === 'failure'));

  assert.equal((await viewer.get('/api/operations/audit')).status, 403); // non-admin blocked
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/audit-api.test.js`
Expected: FAIL — `app.locals.operationalStore.flush` is not a function / no audit entries recorded.

- [ ] **Step 3a: Thread `operationalDataPath` in the test harness**

In `incus-control/test/_agent.js`, inside `makeApp`, add the operational path and pass it to `createApp`. Change the block that defines `serversPath` and the `return`:

```js
  const serversPath = join(dir, 'servers.json');
  const operationalDataPath = join(dir, 'operations.json');
```
and:
```js
  return { app: createApp({ configPath, usersPath, serversPath, operationalDataPath, clientFactory, fetchRemoteImages }), configPath, serversPath, operationalDataPath, dir };
```

- [ ] **Step 3b: Add `outcome` filter and `flush()` to the store**

In `incus-control/lib/operationalStore.js`, replace the `listAudit` method with:

```js
    async listAudit({ limit = 100, type, username, outcome } = {}) {
      const data = await read();
      return (data.audit || []).filter((e) => (!type || e.type === type) && (!username || e.username === username) && (!outcome || e.outcome === outcome)).slice(0, Math.min(Number(limit) || 100, 500));
    },
    async flush() { return queue; },
```

(`queue` is the module-scope serialization promise already defined at the top of `createOperationalStore`; `flush()` resolves once all pending `appendAudit`/mutations settle.)

- [ ] **Step 3c: Pass `outcome` through and drop the redundant audit call**

In `incus-control/routes/operations.js`:
- In the PUT recommendations handler, DELETE the line:
  `await getOperationalStore().appendAudit({ type: 'recommendation', action: status, username: req.session.username, role: req.session.role, serverId, resource: decodeURIComponent(req.params.key), outcome: 'success' });`
  (the middleware now records this mutation.)
- In the GET `/api/operations/audit` handler, add `outcome`:
  ```js
    res.json(await getOperationalStore().listAudit({ limit: req.query.limit, type: req.query.type, username: req.query.username, outcome: req.query.outcome }));
  ```

- [ ] **Step 3d: Add the middleware in `server.js`**

Add the import near the other `./lib/*` imports at the top of `incus-control/server.js`:

```js
import { isAuditable, classifyAudit, auditActor, buildAuditEntry } from './lib/auditLog.js';
```

Then insert this middleware immediately AFTER the session middleware block (the `app.use(async (req, res, next) => { … return app.locals._session(req, res, next); });` that ends just before `app.use(authRoutes(...))`) and BEFORE `app.use(authRoutes({ getUserStore }));`:

```js
  // Audit every mutation (and login/logout) after the response is sent. Fire-and-forget:
  // never blocks the request, never logs request bodies (no password capture).
  app.use((req, res, next) => {
    if (!isAuditable(req.method, req.path)) return next();
    res.on('finish', () => {
      const classification = classifyAudit(req.method, req.path);
      Promise.resolve(operationalStore.appendAudit(buildAuditEntry(req, res, auditActor(req), classification))).catch(() => {});
    });
    next();
  });
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/audit-api.test.js test/auditLog.test.js`
Expected: PASS (both files). Then run the full suite: `node --test` — expect all pass.

- [ ] **Step 5: Commit**

```bash
git add incus-control/server.js incus-control/lib/operationalStore.js incus-control/routes/operations.js incus-control/test/_agent.js incus-control/test/audit-api.test.js
git commit -m "feat(incus-control): audit middleware + outcome filter + store flush"
```

---

### Task 3: Admin Audit center (frontend)

**Files:**
- Modify: `incus-control/public/index.html` (nav entry in the Administration group)
- Modify: `incus-control/public/app.js` (`centerMeta`, `openCenter` guard+dispatch, `loadAuditCenter`/`refreshAudit`, nav listener)
- Modify: `incus-control/test/static.test.js` (assert `id="nav-audit"`)
- Test: `incus-control/test/audit-center-ui.test.js`

**Interfaces:**
- Consumes: `openCenter(kind)`, `centerMeta`, `api(method, path)`, `escapeHtml(v)`, `$(sel)`, the center panel ids (`#center-overview`, `#center-health`, `#center-resources`, `#center-actions`), `#center-health-label`/`#center-health-score`/`#center-recommendation-title`/`#center-recommendation-text`.
- Produces: `loadAuditCenter()`, `refreshAudit()`; DOM ids `nav-audit`, `audit-type`, `audit-user`, `audit-outcome`, `audit-refresh`, `audit-rows`.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/static.test.js` (before the closing `});` of the existing test):

```js
  assert.match(res.text, /id="nav-audit"/);
```

Create `incus-control/test/audit-center-ui.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('admin Audit center is wired and admin-gated', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="nav-audit"[^>]*class="[^"]*admin-only/);
  assert.match(js, /function loadAuditCenter\(/);
  assert.match(js, /nav-audit'\)\.addEventListener\('click', \(\) => openCenter\('audit'\)\)/);
  assert.match(js, /audit:\s*\{\s*title:/);              // centerMeta entry
  assert.match(js, /kind !== 'audit' && !currentServer/); // global-center guard bypass
  assert.match(js, /\/api\/operations\/audit\?/);         // fetch with filters
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/static.test.js test/audit-center-ui.test.js`
Expected: FAIL — new ids/functions absent.

- [ ] **Step 3a: Add the nav entry**

In `incus-control/public/index.html`, inside the Administration `nav-group` (the `<div class="nav-group-items">` that contains `id="users-btn"`), add after the users button:

```html
            <button id="nav-audit" class="nav-item admin-only" type="button" title="Audit history"><span>☰</span>Audit</button>
```

- [ ] **Step 3b: Add the `centerMeta` entry**

In `incus-control/public/app.js`, in the `const centerMeta = { … }` object, add an `audit` entry (e.g. after `operations`):

```js
  audit: { title: 'Audit Center', eyebrow: 'Administration workspace', description: 'Review recorded events across the environment — who did what, and the outcome.' },
```

- [ ] **Step 3c: Let `openCenter` handle the global audit center**

In `incus-control/public/app.js`, in `openCenter(kind)`:
- Change the guard line `if (!currentServer) { alert('Select a server first.'); return; }` to:
  ```js
  if (kind !== 'audit' && !currentServer) { alert('Select a server first.'); return; }
  ```
- In the dispatch `try { … }`, add an audit branch before the final `else await loadResourceCenter(kind);`:
  ```js
    else if (kind === 'audit') await loadAuditCenter();
  ```

- [ ] **Step 3d: Add `loadAuditCenter` + `refreshAudit`**

In `incus-control/public/app.js`, add near the other center loaders (e.g. after `renderOperationsCenter`):

```js
const AUDIT_TYPES = ['auth', 'server', 'user', 'instance', 'snapshot', 'resource', 'recommendation', 'api'];
async function loadAuditCenter() {
  $('#center-health-label').textContent = 'Recorded'; $('#center-health-score').textContent = '✓';
  $('#center-recommendation-title').textContent = 'Audit history';
  $('#center-recommendation-text').textContent = 'Every change, login, and denied attempt is recorded here.';
  ['center-health', 'center-resources', 'center-actions'].forEach((id) => { $('#' + id).innerHTML = '<div class="center-empty">The audit history is shown in the Overview tab.</div>'; });
  const typeOpts = ['<option value="">All types</option>', ...AUDIT_TYPES.map((t) => `<option value="${t}">${t}</option>`)].join('');
  $('#center-overview').innerHTML = `
    <div class="audit-filters">
      <select id="audit-type">${typeOpts}</select>
      <input id="audit-user" placeholder="user" />
      <select id="audit-outcome"><option value="">Any outcome</option><option value="success">success</option><option value="failure">failure</option></select>
      <button type="button" id="audit-refresh">Refresh</button>
    </div>
    <div class="center-table-wrap">
      <table><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th><th>Resource</th><th>Result</th></tr></thead><tbody id="audit-rows"></tbody></table>
    </div>`;
  $('#audit-refresh').addEventListener('click', refreshAudit);
  $('#audit-type').addEventListener('change', refreshAudit);
  $('#audit-outcome').addEventListener('change', refreshAudit);
  $('#audit-user').addEventListener('keydown', (e) => { if (e.key === 'Enter') refreshAudit(); });
  await refreshAudit();
}
async function refreshAudit() {
  const type = $('#audit-type').value, username = $('#audit-user').value.trim(), outcome = $('#audit-outcome').value;
  const qs = new URLSearchParams({ limit: '500' });
  if (type) qs.set('type', type);
  if (username) qs.set('username', username);
  if (outcome) qs.set('outcome', outcome);
  let rows;
  try { rows = await api('GET', `/api/operations/audit?${qs.toString()}`); }
  catch (e) { $('#audit-rows').innerHTML = `<tr><td colspan="6" class="center-empty">${escapeHtml(e.message)}</td></tr>`; return; }
  $('#audit-rows').innerHTML = (Array.isArray(rows) ? rows : []).map((e) => `<tr class="${e.outcome === 'failure' ? 'audit-fail' : ''}"><td>${escapeHtml(new Date(e.timestamp).toLocaleString())}</td><td>${escapeHtml(e.username)}</td><td>${escapeHtml(e.role || '')}</td><td>${escapeHtml(e.action)}</td><td>${escapeHtml(e.resource || '')}</td><td>${escapeHtml(e.outcome)} (${escapeHtml(String(e.status))})</td></tr>`).join('') || '<tr><td colspan="6" class="center-empty">No audit events match.</td></tr>';
}
```

- [ ] **Step 3e: Wire the nav listener**

In `incus-control/public/app.js`, near `$('#nav-networks').addEventListener('click', () => openCenter('networks'));`, add:

```js
$('#nav-audit').addEventListener('click', () => openCenter('audit'));
```

- [ ] **Step 4: Run the checks**

Run: `cd incus-control && node --test test/static.test.js test/audit-center-ui.test.js && node --check public/app.js`
Expected: PASS both test files; `node --check` prints nothing.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/static.test.js incus-control/test/audit-center-ui.test.js
git commit -m "feat(incus-control): admin Audit center UI"
```

---

### Task 4: Docs — CHANGELOG, ROADMAP note, version bump

**Files:**
- Modify: `incus-control/CHANGELOG.md`
- Modify: `incus-control/ROADMAP.md`
- Modify: `incus-control/package.json`

- [ ] **Step 1: CHANGELOG entry**

In `incus-control/CHANGELOG.md`, add as the new top block:

```markdown
## v0.2.0-alpha.25 — Audit / Event History

- Added a generic audit middleware recording every mutation (and login/logout, including failures) with who/action/resource/outcome — request bodies are never logged.
- Added an admin-only Audit center with type, user, and outcome filters.
- Extended the audit API with an `outcome` filter. First of the Milestone 3 (Infrastructure Management) sub-projects.

```

- [ ] **Step 2: ROADMAP note**

In `incus-control/ROADMAP.md`, under `## Milestone 3 — Infrastructure Management (v0.4)`, mark the audit item delivered by replacing the line `- Audit/event history` with:

```markdown
- Audit/event history — ✅ Delivered (v0.2.0-alpha.25)
```

(Leave the other Milestone 3 items unchanged — they remain to do.)

- [ ] **Step 3: Version bump**

In `incus-control/package.json`, change `"version": "0.2.0-alpha.24"` to `"version": "0.2.0-alpha.25"`.

- [ ] **Step 4: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS — all tests.

- [ ] **Step 5: Commit**

```bash
git add incus-control/CHANGELOG.md incus-control/ROADMAP.md incus-control/package.json
git commit -m "docs(incus-control): audit history changelog + roadmap + version bump"
```

---

## Delivery (after all tasks merge to main)

Runtime change — build/push a new image and bump the manifest, same GitOps path as `:v31`:

```bash
podman build -t 192.168.1.156:5000/incus-control:v32 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v32
# then bump k8s/incus-control/deployment.yaml :v31 -> :v32 and push main; ArgoCD rolls it out
```

Separate, user-gated step — do not build/deploy without confirmation.
