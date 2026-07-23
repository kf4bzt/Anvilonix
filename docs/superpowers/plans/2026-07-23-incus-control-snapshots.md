# Incus Control — Phase 3: Snapshots + Scheduling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-instance snapshot management (list/create/delete/restore) plus native Incus scheduled snapshots + retention, ships as `:v12`.

**Architecture:** New `incusClient` snapshot methods over the existing envelope client; a pure `lib/snapshot.js` (normalize + schedule config); `routes/snapshots.js` reusing the injected `clientFactory`; a per-instance Snapshots modal.

**Tech Stack:** Node 22, Express 4, `node:test`, `supertest`. No build step; plain ESM.

## Global Constraints

- No build step; plain ESM.
- **Validated Incus shapes (do not change):** snapshot object `{ name, created_at, stateful, expires_at, size }`; create `POST …/snapshots {name, stateful}`; delete `DELETE …/snapshots/<snap>`; restore `PUT /1.0/instances/<n> {restore:"<snap>"}` (works on a running instance); schedule `PATCH /1.0/instances/<n> {config:{"snapshots.schedule","snapshots.expiry","snapshots.pattern"}}`. Incus zero-time is `0001-01-01T00:00:00Z` → treat as "no expiry".
- **Roles:** list = any authed; create/delete/restore/schedule = `requireRole('operator')`.
- Snapshots are **stateless** (`stateful:false`). No backups/export, no app-side cron, no notify.
- Snapshot names URL-encoded in client paths; validated server-side (`isValidSnapshotName`).
- Image tag explicit; bump `:v11 → :v12`. Deployment uses `strategy: Recreate`.

---

### Task 1: incusClient snapshot methods

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Modify: `incus-control/test/incusClient.test.js` (add cases)

**Interfaces:**
- Produces: `listSnapshots(name)`, `createSnapshot(name, snap, stateful=false)`, `deleteSnapshot(name, snap)`, `restoreSnapshot(name, snap)`, `patchInstance(name, patch)`.

- [ ] **Step 1: Add a failing test to `incus-control/test/incusClient.test.js`**

Append (reuses the `fakeTransport` helper + its recorded `calls` at the top of the file):

```js
test('snapshot + patch methods hit the right method/path/body', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0/instances/web/snapshots?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'snap0' }] } },
    'POST /1.0/instances/web/snapshots': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/o1' } },
    'GET /1.0/operations/o1/wait': { statusCode: 200, json: { type: 'sync', metadata: { status: 'Success' } } },
    'PUT /1.0/instances/web': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/o2' } },
    'GET /1.0/operations/o2/wait': { statusCode: 200, json: { type: 'sync', metadata: { status: 'Success' } } },
    'PATCH /1.0/instances/web': { statusCode: 200, json: { type: 'sync', metadata: {} } },
    'DELETE /1.0/instances/web/snapshots/snap0': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/o3' } },
    'GET /1.0/operations/o3/wait': { statusCode: 200, json: { type: 'sync', metadata: { status: 'Success' } } },
  });
  const c = createIncusClient({ request });
  assert.equal((await c.listSnapshots('web'))[0].name, 'snap0');
  await c.createSnapshot('web', 'snap0', false);
  assert.deepEqual(calls.find((x) => x.method === 'POST' && x.path === '/1.0/instances/web/snapshots').body, { name: 'snap0', stateful: false });
  await c.restoreSnapshot('web', 'snap0');
  assert.deepEqual(calls.find((x) => x.method === 'PUT' && x.path === '/1.0/instances/web').body, { restore: 'snap0' });
  await c.patchInstance('web', { config: { 'snapshots.schedule': '@daily' } });
  assert.deepEqual(calls.find((x) => x.method === 'PATCH').body, { config: { 'snapshots.schedule': '@daily' } });
  await c.deleteSnapshot('web', 'snap0');
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: FAIL — `c.listSnapshots is not a function`.

- [ ] **Step 3: Add the methods in `incus-control/lib/incusClient.js`**

In the returned object (after `deleteInstance`), add:

```js
    listSnapshots: (name) => call('GET', `/1.0/instances/${enc(name)}/snapshots?recursion=1`),
    createSnapshot: (name, snap, stateful = false) => call('POST', `/1.0/instances/${enc(name)}/snapshots`, { name: snap, stateful }),
    deleteSnapshot: (name, snap) => call('DELETE', `/1.0/instances/${enc(name)}/snapshots/${enc(snap)}`),
    restoreSnapshot: (name, snap) => call('PUT', `/1.0/instances/${enc(name)}`, { restore: snap }),
    patchInstance: (name, patch) => call('PATCH', `/1.0/instances/${enc(name)}`, patch),
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/test/incusClient.test.js
git commit -m "feat(incus-control): incusClient snapshot + patchInstance methods"
```

---

### Task 2: Snapshot pure helpers

**Files:**
- Create: `incus-control/lib/snapshot.js`
- Test: `incus-control/test/snapshot.test.js`

**Interfaces:**
- Produces: `normalizeSnapshot(s)`, `scheduleFromConfig(config)`, `buildScheduleConfig({schedule,expiry,pattern})`, `isValidSnapshotName(name)`.

- [ ] **Step 1: Write `incus-control/test/snapshot.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSnapshot, scheduleFromConfig, buildScheduleConfig, isValidSnapshotName } from '../lib/snapshot.js';

test('normalizeSnapshot maps fields; zero-time expiry → null', () => {
  assert.deepEqual(
    normalizeSnapshot({ name: 'snap0', created_at: '2026-07-23T20:09:51Z', stateful: false, expires_at: '0001-01-01T00:00:00Z' }),
    { name: 'snap0', createdAt: '2026-07-23T20:09:51Z', stateful: false, expiresAt: null },
  );
  assert.equal(normalizeSnapshot({ name: 'x', expires_at: '2026-08-01T00:00:00Z' }).expiresAt, '2026-08-01T00:00:00Z');
});

test('scheduleFromConfig reads snapshots.* keys, defaulting to empty', () => {
  assert.deepEqual(scheduleFromConfig({ 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w', 'snapshots.pattern': 'auto-%d' }), { schedule: '@daily', expiry: '4w', pattern: 'auto-%d' });
  assert.deepEqual(scheduleFromConfig({}), { schedule: '', expiry: '', pattern: '' });
  assert.deepEqual(scheduleFromConfig(undefined), { schedule: '', expiry: '', pattern: '' });
});

test('buildScheduleConfig emits the three keys; empty schedule clears it', () => {
  assert.deepEqual(buildScheduleConfig({ schedule: '@daily', expiry: '4w', pattern: 'auto-%d' }), { 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w', 'snapshots.pattern': 'auto-%d' });
  assert.deepEqual(buildScheduleConfig({}), { 'snapshots.schedule': '', 'snapshots.expiry': '', 'snapshots.pattern': '' });
});

test('isValidSnapshotName rejects empty, whitespace, slashes, dot-dot', () => {
  assert.equal(isValidSnapshotName('snap0'), true);
  assert.equal(isValidSnapshotName('my-snap.1'), true);
  assert.equal(isValidSnapshotName(''), false);
  assert.equal(isValidSnapshotName('a b'), false);
  assert.equal(isValidSnapshotName('a/b'), false);
  assert.equal(isValidSnapshotName('..'), false);
  assert.equal(isValidSnapshotName(5), false);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/snapshot.test.js`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Implement `incus-control/lib/snapshot.js`**

```js
export function normalizeSnapshot(s) {
  const exp = s.expires_at;
  return {
    name: s.name || '',
    createdAt: s.created_at || '',
    stateful: !!s.stateful,
    expiresAt: !exp || exp.startsWith('0001-01-01') ? null : exp,
  };
}

export function scheduleFromConfig(config) {
  const c = config || {};
  return {
    schedule: c['snapshots.schedule'] || '',
    expiry: c['snapshots.expiry'] || '',
    pattern: c['snapshots.pattern'] || '',
  };
}

export function buildScheduleConfig({ schedule, expiry, pattern } = {}) {
  return {
    'snapshots.schedule': schedule || '',
    'snapshots.expiry': expiry || '',
    'snapshots.pattern': pattern || '',
  };
}

// URL-safe allow-list (start alphanumeric, then alnum / . _ -) — safe in the
// browser→app URL path and the app→Incus call.
const SNAPSHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export function isValidSnapshotName(name) {
  return typeof name === 'string' && SNAPSHOT_NAME_RE.test(name);
}
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/snapshot.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/snapshot.js incus-control/test/snapshot.test.js
git commit -m "feat(incus-control): snapshot normalize + schedule-config helpers"
```

---

### Task 3: Snapshot routes + wiring

**Files:**
- Create: `incus-control/routes/snapshots.js`
- Modify: `incus-control/server.js`
- Test: `incus-control/test/snapshots-api.test.js`

**Interfaces:**
- Consumes: `getServerStore`, `clientFactory`, snapshot helpers, client snapshot methods.
- Produces: `snapshotRoutes({ getServerStore, clientFactory })`; the five routes.

- [ ] **Step 1: Write `incus-control/test/snapshots-api.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const calls = [];
  const client = {
    listSnapshots: async () => [{ name: 'snap0', created_at: '2026-07-23T20:00:00Z', stateful: false, expires_at: '0001-01-01T00:00:00Z' }],
    getInstance: async () => ({ config: { 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w' } }),
    createSnapshot: async (n, s, st) => { calls.push(['create', n, s, st]); return { status: 'Success' }; },
    deleteSnapshot: async (n, s) => { calls.push(['delete', n, s]); return { status: 'Success' }; },
    restoreSnapshot: async (n, s) => { calls.push(['restore', n, s]); return { status: 'Success' }; },
    patchInstance: async (n, p) => { calls.push(['patch', n, p]); return {}; },
  };
  const f = async () => client; f.calls = calls; return f;
}

async function seeded(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('GET snapshots returns normalized list + schedule (any authed)', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.get(`/api/servers/${serverId}/instances/web/snapshots`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.snapshots[0], { name: 'snap0', createdAt: '2026-07-23T20:00:00Z', stateful: false, expiresAt: null });
  assert.deepEqual(res.body.schedule, { schedule: '@daily', expiry: '4w', pattern: '' });
});

test('operator can create/delete/restore/schedule; viewer 403; invalid name 400; unknown server 404', async () => {
  const { app, factory, serverId } = await seeded([{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }]);
  const op = await loggedInAgent(app, 'pw', 'op');

  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'bad name' })).status, 400);
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'snap1' })).status, 201);
  assert.deepEqual(factory.calls.at(-1), ['create', 'web', 'snap1', false]);
  assert.equal((await op.delete(`/api/servers/${serverId}/instances/web/snapshots/snap1`)).status, 200);
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots/snap1/restore`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['restore', 'web', 'snap1']);
  assert.equal((await op.put(`/api/servers/${serverId}/instances/web/snapshot-schedule`).send({ schedule: '@daily', expiry: '4w', pattern: 'auto-%d' })).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['patch', 'web', { config: { 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w', 'snapshots.pattern': 'auto-%d' } }]);

  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'x' })).status, 403);
  assert.equal((await val.delete(`/api/servers/${serverId}/instances/web/snapshots/snap0`)).status, 403);
  assert.equal((await val.put(`/api/servers/${serverId}/instances/web/snapshot-schedule`).send({})).status, 403);

  assert.equal((await op.get(`/api/servers/nope/instances/web/snapshots`)).status, 404);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/snapshots-api.test.js`
Expected: FAIL — routes not mounted (404).

- [ ] **Step 3: Implement `incus-control/routes/snapshots.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeSnapshot, scheduleFromConfig, buildScheduleConfig, isValidSnapshotName } from '../lib/snapshot.js';

export function snapshotRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/instances/:name/snapshots', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [snaps, inst] = await Promise.all([c.listSnapshots(req.params.name), c.getInstance(req.params.name)]);
    res.json({
      snapshots: (Array.isArray(snaps) ? snaps : []).map(normalizeSnapshot),
      schedule: scheduleFromConfig(inst && inst.config),
    });
  }));

  router.post('/api/servers/:serverId/instances/:name/snapshots', operator, asyncHandler(async (req, res) => {
    const snap = (req.body && req.body.name) || '';
    if (!isValidSnapshotName(snap)) return res.status(400).json({ error: 'invalid snapshot name' });
    const c = await clientFor(req, res); if (!c) return;
    await c.createSnapshot(req.params.name, snap, false);
    res.status(201).json({ ok: true, name: snap });
  }));

  router.delete('/api/servers/:serverId/instances/:name/snapshots/:snap', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.deleteSnapshot(req.params.name, req.params.snap));
  }));

  router.post('/api/servers/:serverId/instances/:name/snapshots/:snap/restore', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.restoreSnapshot(req.params.name, req.params.snap));
  }));

  router.put('/api/servers/:serverId/instances/:name/snapshot-schedule', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    await c.patchInstance(req.params.name, { config: buildScheduleConfig(req.body || {}) });
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 4: Wire into `incus-control/server.js`**

Add import:
```js
import { snapshotRoutes } from './routes/snapshots.js';
```
After `app.use(instanceRoutes(...))`, add:
```js
  app.use(snapshotRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
```

- [ ] **Step 5: Run the suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add incus-control/routes/snapshots.js incus-control/server.js incus-control/test/snapshots-api.test.js
git commit -m "feat(incus-control): snapshot routes (list/create/delete/restore/schedule)"
```

---

### Task 4: Frontend — Snapshots modal

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/styles.css`
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: the snapshot routes. The Snapshots button lives in the row's `op-only` actions cell (operator+ in the UI; the GET route is any-authed for future viewer support).

- [ ] **Step 1: Add a failing static assertion to `incus-control/test/static.test.js`**

Add:
```js
  assert.match(res.text, /id="snapshots-dialog"/);
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — markup absent.

- [ ] **Step 3: Add the modal to `incus-control/public/index.html`**

Before `<dialog id="create-dialog">`, add:
```html
  <dialog id="snapshots-dialog">
    <div class="images-head">
      <h2 id="snap-title">Snapshots</h2>
      <span class="spacer"></span>
      <button type="button" id="snap-close">Close</button>
    </div>
    <form id="snap-create" class="op-only snap-row">
      <input id="snap-name" placeholder="snapshot name" />
      <button type="submit">Create snapshot</button>
      <span id="snap-error" class="error"></span>
    </form>
    <div class="images-table-wrap">
      <table id="snap-table">
        <thead><tr><th>Name</th><th>Created</th><th>Stateful</th><th>Expires</th><th></th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <div class="op-only snap-schedule">
      <h3>Scheduled snapshots (Incus native)</h3>
      <div class="snap-row">
        <label>Schedule <input id="sch-schedule" placeholder="@daily or cron" /></label>
        <label>Expiry <input id="sch-expiry" placeholder="e.g. 4w" /></label>
        <label>Pattern <input id="sch-pattern" placeholder="auto-%d" /></label>
        <button type="button" id="sch-save">Save schedule</button>
        <span id="sch-status" class="muted"></span>
      </div>
    </div>
  </dialog>
```

- [ ] **Step 4: Add styles to `incus-control/public/styles.css`**

Append:
```css
#snapshots-dialog { width: min(760px, 92vw); }
.snap-row { display:flex; gap:.5rem; align-items:center; flex-wrap:wrap; margin:.4rem 0; }
.snap-schedule { border-top:1px solid var(--edge); margin-top:.6rem; padding-top:.6rem; }
.snap-schedule h3 { margin:.2rem 0; color:var(--neon2); }
```

- [ ] **Step 5: Update `incus-control/public/app.js`**

Add a Snapshots button in `row()` — after the Restart button (before Delete), for all instances:
```js
  btn('Snapshots', () => openSnapshots(inst.name));
```

Add the snapshot functions (near the other modal helpers):
```js
function fmtDate(iso) { if (!iso) return ''; const d = new Date(iso); return isNaN(d.getTime()) ? iso : d.toLocaleString(); }

async function openSnapshots(name) {
  $('#snap-title').textContent = `Snapshots — ${name}`;
  $('#snap-error').textContent = '';
  $('#snap-name').value = '';
  $('#snapshots-dialog').dataset.instance = name;
  $('#snapshots-dialog').showModal();
  await loadSnapshots();
}

async function loadSnapshots() {
  const name = $('#snapshots-dialog').dataset.instance;
  const tbody = $('#snap-table tbody');
  tbody.innerHTML = '';
  let data;
  try { data = await api('GET', `/api/servers/${currentServer}/instances/${name}/snapshots`); }
  catch (e) { $('#snap-error').textContent = e.message; return; }
  for (const s of data.snapshots) {
    const tr = document.createElement('tr');
    tr.append(cell(s.name), cell(fmtDate(s.createdAt)), cell(s.stateful ? 'yes' : ''), cell(s.expiresAt ? fmtDate(s.expiresAt) : ''));
    const act = document.createElement('td');
    act.className = 'op-only';
    act.append(useBtn('Restore', () => restoreSnap(name, s.name)));
    act.append(useBtn('Delete', () => deleteSnap(name, s.name)));
    tr.append(act);
    tbody.append(tr);
  }
  $('#sch-schedule').value = data.schedule.schedule || '';
  $('#sch-expiry').value = data.schedule.expiry || '';
  $('#sch-pattern').value = data.schedule.pattern || '';
}

async function restoreSnap(name, snap) {
  if (!confirm(`Restore "${name}" to snapshot "${snap}"? The instance's current state will be lost.`)) return;
  try { await api('POST', `/api/servers/${currentServer}/instances/${name}/snapshots/${encodeURIComponent(snap)}/restore`); await loadSnapshots(); }
  catch (e) { alert(e.message); }
}

async function deleteSnap(name, snap) {
  if (!confirm(`Delete snapshot "${snap}"?`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/instances/${name}/snapshots/${encodeURIComponent(snap)}`); await loadSnapshots(); }
  catch (e) { alert(e.message); }
}
```

Wire the listeners near the bottom:
```js
$('#snap-close').addEventListener('click', () => $('#snapshots-dialog').close());
$('#snap-create').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#snapshots-dialog').dataset.instance;
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${name}/snapshots`, { name: $('#snap-name').value.trim() });
    $('#snap-name').value = '';
    await loadSnapshots();
  } catch (err) { $('#snap-error').textContent = err.message; }
});
$('#sch-save').addEventListener('click', async () => {
  const name = $('#snapshots-dialog').dataset.instance;
  try {
    await api('PUT', `/api/servers/${currentServer}/instances/${name}/snapshot-schedule`, {
      schedule: $('#sch-schedule').value.trim(), expiry: $('#sch-expiry').value.trim(), pattern: $('#sch-pattern').value.trim(),
    });
    $('#sch-status').textContent = 'Saved.';
    setTimeout(() => { $('#sch-status').textContent = ''; }, 2000);
  } catch (e) { $('#sch-status').textContent = e.message; }
});
```

- [ ] **Step 6: Run the static test + full suite**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/index.html incus-control/public/styles.css incus-control/public/app.js incus-control/test/static.test.js
git commit -m "feat(incus-control): per-instance Snapshots modal (list/create/restore/delete/schedule)"
```

---

### Task 5: Ship it (image `:v12`) + live-verify

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Bump the image tag** `incus-control:v11` → `incus-control:v12`.

- [ ] **Step 2: Commit**

```bash
git add k8s/incus-control/deployment.yaml
git commit -m "chore(incus-control): bump image to :v12 (snapshots)"
```

- [ ] **Step 3: (Controller) build, push, deploy, live-verify**

```bash
podman build -t 192.168.1.156:5000/incus-control:v12 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v12
git push origin main
kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite
kubectl -n incus-control rollout status deploy/incus-control
```
Live-verify through the app (real HTTP): on a throwaway instance — GET snapshots (empty), create `snap1` (201, appears in list), set a schedule (`@daily`/`4w`) and GET back the schedule, restore `snap1`, delete `snap1`; viewer 403 on create. Clean up.

---

## Self-Review

**Spec coverage:**
- Client snapshot + patch methods (spec §Backend) → Task 1. ✔
- Pure normalize/schedule/validate helpers (spec §Backend) → Task 2. ✔
- Routes: list+schedule / create / delete / restore / schedule, role-gated (spec §Backend/Security) → Task 3. ✔
- Snapshots modal: list, create, restore/delete confirms, schedule (spec §Frontend) → Task 4. ✔
- `:v12` deploy + live-verify (spec §Deployment) → Task 5. ✔

**Non-goals honored:** stateless only (`createSnapshot(..., false)`), no backups/export, no app cron/notify, native scheduling via `patchInstance` config.

**Placeholder scan:** none; every code step complete; validated Incus shapes used.

**Type consistency:** `normalizeSnapshot` output `{name,createdAt,stateful,expiresAt}` matches Task 2 test, Task 3 route, Task 4 render. `scheduleFromConfig`/`buildScheduleConfig` `{schedule,expiry,pattern}`↔`snapshots.*` mapping matches Task 2, Task 3, Task 4. Client method names (`listSnapshots/createSnapshot/deleteSnapshot/restoreSnapshot/patchInstance`) match Task 1, Task 3 fake, Task 3 route. Route paths match between Task 3 and Task 4 `api(...)` calls.
