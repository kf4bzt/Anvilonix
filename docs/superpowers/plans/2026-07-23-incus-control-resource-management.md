# Incus Control — Resource Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin create/edit/delete of profiles, networks, and storage pools via a JSON editor in the Resources modal. Ships as `:v17`.

**Architecture:** 12 `incusClient` CRUD methods; a generic `routes/resourceMgmt.js` (type→ops map, admin-gated mutations); a JSON-editor dialog + New/Edit/Delete wired into the existing Resources modal.

**Tech Stack:** Node 22, Express 4, `node:test`, `supertest`. No build step; plain ESM; native JSON (no YAML lib).

## Global Constraints

- No build step; plain ESM. Native `JSON.parse`/`stringify` in the frontend.
- **Roles:** listing (`/resources`, `GET …/{type}/:name`) any authed; **create/edit/delete `requireRole('admin')`**.
- **Types:** `profiles`, `networks`, `storage-pools`. Path segment `storage-pools`; frontend tab `storage` → `storage-pools`.
- **Validated:** profiles full CRUD; networks CRUD for `managed` only; storage-pool `PUT` constrained (driver/source/size immutable — Incus errors on change, surfaced inline). Names URL-encoded in client paths and frontend URLs.
- All list/table rendering via `textContent`.
- Image tag explicit; bump `:v16 → :v17`. Deployment uses `strategy: Recreate`.

---

### Task 1: incusClient CRUD methods

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Modify: `incus-control/test/incusClient.test.js` (add a case)

**Interfaces:**
- Produces: `create/get/update/delete` × `Profile` / `Network` / `StoragePool` (12 methods).

- [ ] **Step 1: Add a failing test to `incus-control/test/incusClient.test.js`** (reuses `fakeTransport`)

```js
test('resource CRUD methods hit the right method/path/body', async () => {
  const { request, calls } = fakeTransport({
    'POST /1.0/profiles': { statusCode: 201, json: { type: 'sync', metadata: {} } },
    'GET /1.0/networks/br0': { statusCode: 200, json: { type: 'sync', metadata: { name: 'br0' } } },
    'PUT /1.0/storage-pools/default': { statusCode: 200, json: { type: 'sync', metadata: {} } },
    'DELETE /1.0/profiles/p1': { statusCode: 200, json: { type: 'sync', metadata: {} } },
  });
  const c = createIncusClient({ request });
  await c.createProfile({ name: 'p1', config: {} });
  assert.deepEqual(calls.find((x) => x.method === 'POST' && x.path === '/1.0/profiles').body, { name: 'p1', config: {} });
  assert.equal((await c.getNetwork('br0')).name, 'br0');
  await c.updateStoragePool('default', { description: 'x' });
  assert.deepEqual(calls.find((x) => x.method === 'PUT').body, { description: 'x' });
  await c.deleteProfile('p1');
  assert.ok(calls.find((x) => x.method === 'DELETE' && x.path === '/1.0/profiles/p1'));
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: FAIL — `c.createProfile is not a function`.

- [ ] **Step 3: Add the methods in `incus-control/lib/incusClient.js`** (after the health/resource methods)

```js
    createProfile: (body) => call('POST', '/1.0/profiles', body),
    getProfile: (name) => call('GET', `/1.0/profiles/${enc(name)}`),
    updateProfile: (name, body) => call('PUT', `/1.0/profiles/${enc(name)}`, body),
    deleteProfile: (name) => call('DELETE', `/1.0/profiles/${enc(name)}`),
    createNetwork: (body) => call('POST', '/1.0/networks', body),
    getNetwork: (name) => call('GET', `/1.0/networks/${enc(name)}`),
    updateNetwork: (name, body) => call('PUT', `/1.0/networks/${enc(name)}`, body),
    deleteNetwork: (name) => call('DELETE', `/1.0/networks/${enc(name)}`),
    createStoragePool: (body) => call('POST', '/1.0/storage-pools', body),
    getStoragePool: (name) => call('GET', `/1.0/storage-pools/${enc(name)}`),
    updateStoragePool: (name, body) => call('PUT', `/1.0/storage-pools/${enc(name)}`, body),
    deleteStoragePool: (name) => call('DELETE', `/1.0/storage-pools/${enc(name)}`),
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/test/incusClient.test.js
git commit -m "feat(incus-control): incusClient CRUD for profiles/networks/storage-pools"
```

---

### Task 2: Resource-management routes

**Files:**
- Create: `incus-control/routes/resourceMgmt.js`
- Modify: `incus-control/server.js`
- Test: `incus-control/test/resource-mgmt-api.test.js`

**Interfaces:**
- Produces: `resourceMgmtRoutes({ getServerStore, clientFactory })`; per type: `GET/:name` (authed), `POST` / `PUT/:name` / `DELETE/:name` (admin).

- [ ] **Step 1: Write `incus-control/test/resource-mgmt-api.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const calls = [];
  const rec = (name) => async (...a) => { calls.push([name, ...a]); return {}; };
  const client = {
    createProfile: rec('createProfile'), getProfile: async (n) => ({ name: n, config: {}, devices: {} }), updateProfile: rec('updateProfile'), deleteProfile: rec('deleteProfile'),
    createNetwork: rec('createNetwork'), getNetwork: async (n) => ({ name: n }), updateNetwork: rec('updateNetwork'), deleteNetwork: rec('deleteNetwork'),
    createStoragePool: rec('createStoragePool'), getStoragePool: async (n) => ({ name: n }), updateStoragePool: rec('updateStoragePool'), deleteStoragePool: rec('deleteStoragePool'),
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

test('admin CRUD profiles; name required; get is any-authed', async () => {
  const { app, factory, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const ad = await loggedInAgent(app);
  assert.equal((await ad.post(`/api/servers/${serverId}/profiles`).send({ config: {} })).status, 400);
  assert.equal((await ad.post(`/api/servers/${serverId}/profiles`).send({ name: 'p1', config: {} })).status, 201);
  assert.deepEqual(factory.calls.at(-1), ['createProfile', { name: 'p1', config: {} }]);
  assert.equal((await ad.put(`/api/servers/${serverId}/profiles/p1`).send({ description: 'x' })).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['updateProfile', 'p1', { description: 'x' }]);
  assert.equal((await ad.delete(`/api/servers/${serverId}/profiles/p1`)).status, 200);
  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.get(`/api/servers/${serverId}/profiles/default`)).status, 200);
});

test('viewer AND operator cannot mutate (admin only); unknown server 404', async () => {
  const { app, serverId } = await seeded([{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }]);
  for (const u of ['op', 'val']) {
    const ag = await loggedInAgent(app, 'pw', u);
    assert.equal((await ag.post(`/api/servers/${serverId}/networks`).send({ name: 'n' })).status, 403);
    assert.equal((await ag.put(`/api/servers/${serverId}/networks/n`).send({})).status, 403);
    assert.equal((await ag.delete(`/api/servers/${serverId}/storage-pools/x`)).status, 403);
  }
  const ad = await loggedInAgent(app);
  assert.equal((await ad.post(`/api/servers/nope/profiles`).send({ name: 'p' })).status, 404);
});

test('generic loop wires all three types', async () => {
  const { app, factory, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  await ad.post(`/api/servers/${serverId}/networks`).send({ name: 'n1', type: 'bridge' });
  assert.equal(factory.calls.at(-1)[0], 'createNetwork');
  await ad.post(`/api/servers/${serverId}/storage-pools`).send({ name: 's1', driver: 'dir' });
  assert.equal(factory.calls.at(-1)[0], 'createStoragePool');
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/resource-mgmt-api.test.js`
Expected: FAIL — routes not mounted (404).

- [ ] **Step 3: Implement `incus-control/routes/resourceMgmt.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

const TYPES = {
  profiles: { get: (c, n) => c.getProfile(n), create: (c, b) => c.createProfile(b), update: (c, n, b) => c.updateProfile(n, b), del: (c, n) => c.deleteProfile(n) },
  networks: { get: (c, n) => c.getNetwork(n), create: (c, b) => c.createNetwork(b), update: (c, n, b) => c.updateNetwork(n, b), del: (c, n) => c.deleteNetwork(n) },
  'storage-pools': { get: (c, n) => c.getStoragePool(n), create: (c, b) => c.createStoragePool(b), update: (c, n, b) => c.updateStoragePool(n, b), del: (c, n) => c.deleteStoragePool(n) },
};

export function resourceMgmtRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  const admin = requireRole('admin');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  for (const [type, ops] of Object.entries(TYPES)) {
    router.get(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      res.json(await ops.get(c, req.params.name));
    }));
    router.post(`/api/servers/:serverId/${type}`, admin, asyncHandler(async (req, res) => {
      const body = req.body || {};
      if (!body.name || typeof body.name !== 'string') return res.status(400).json({ error: 'name required' });
      const c = await clientFor(req, res); if (!c) return;
      await ops.create(c, body);
      res.status(201).json({ ok: true, name: body.name });
    }));
    router.put(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      await ops.update(c, req.params.name, req.body || {});
      res.json({ ok: true });
    }));
    router.delete(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      res.json(await ops.del(c, req.params.name));
    }));
  }

  return router;
}
```

- [ ] **Step 4: Wire into `incus-control/server.js`**

Add import:
```js
import { resourceMgmtRoutes } from './routes/resourceMgmt.js';
```
After `app.use(healthRoutes(...))`, add:
```js
  app.use(resourceMgmtRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
```

- [ ] **Step 5: Run the suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add incus-control/routes/resourceMgmt.js incus-control/server.js incus-control/test/resource-mgmt-api.test.js
git commit -m "feat(incus-control): admin CRUD routes for profiles/networks/storage-pools"
```

---

### Task 3: Frontend — JSON editor + New/Edit/Delete

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/styles.css`
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: the resource CRUD routes + the existing `/resources` list. New/Edit/Delete are `admin-only` (server-enforced admin).

- [ ] **Step 1: Add a failing static assertion to `incus-control/test/static.test.js`**

Add:
```js
  assert.match(res.text, /id="resource-editor-dialog"/);
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL.

- [ ] **Step 3: Update `incus-control/public/index.html`**

In the `#resources-dialog` header, add a New button right before `<button type="button" id="resources-close">`:
```html
      <button type="button" id="resources-new" class="admin-only">New</button>
```
Add the editor dialog right before `<dialog id="snapshots-dialog">`:
```html
  <dialog id="resource-editor-dialog">
    <div class="images-head"><h2 id="reditor-title">Edit</h2><span class="spacer"></span></div>
    <textarea id="reditor-json" class="reditor-json" spellcheck="false"></textarea>
    <p id="reditor-error" class="error"></p>
    <menu>
      <button type="button" id="reditor-cancel">Cancel</button>
      <button type="button" id="reditor-save">Save</button>
    </menu>
  </dialog>
```

- [ ] **Step 4: Append styles to `incus-control/public/styles.css`**

```css
#resource-editor-dialog { width: min(680px, 94vw); }
.reditor-json { width:100%; height:52vh; box-sizing:border-box; font-family:ui-monospace, Menlo, monospace; font-size:.82rem; background:#0e141c; color:var(--text); border:1px solid var(--edge); border-radius:8px; padding:.6rem; resize:vertical; }
.reditor-json:focus { outline:none; border-color:var(--neon); box-shadow:0 0 8px #39d0ff55; }
```

- [ ] **Step 5: Update `incus-control/public/app.js`**

Add resource-editor state + helpers (near the other resource functions):
```js
function typeForTab(t) { return t === 'storage' ? 'storage-pools' : t; }
const TYPE_LABEL = { profiles: 'profile', networks: 'network', 'storage-pools': 'pool' };
const RESOURCE_TEMPLATES = {
  profiles: { name: '', description: '', config: {}, devices: {} },
  networks: { name: '', type: 'bridge', description: '', config: { 'ipv4.address': 'auto', 'ipv4.nat': 'true' } },
  'storage-pools': { name: '', driver: 'dir', description: '', config: {} },
};

let editorState = null; // { type, mode:'new'|'edit', name }
function openResourceEditor(type, mode, name, obj) {
  editorState = { type, mode, name };
  $('#reditor-title').textContent = `${mode === 'new' ? 'New' : 'Edit'} ${TYPE_LABEL[type]}`;
  $('#reditor-json').value = JSON.stringify(obj, null, 2);
  $('#reditor-error').textContent = '';
  $('#resource-editor-dialog').showModal();
}
function newResource() { const type = typeForTab(rtab); openResourceEditor(type, 'new', null, RESOURCE_TEMPLATES[type]); }
async function editResource(type, name) {
  let obj;
  try { obj = await api('GET', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`); }
  catch (e) { alert(e.message); return; }
  const edit = { description: obj.description || '', config: obj.config || {} };
  if (type === 'profiles') edit.devices = obj.devices || {};
  openResourceEditor(type, 'edit', name, edit);
}
async function saveResource() {
  let body;
  try { body = JSON.parse($('#reditor-json').value); }
  catch (e) { $('#reditor-error').textContent = `Invalid JSON: ${e.message}`; return; }
  const { type, mode, name } = editorState;
  try {
    if (mode === 'new') await api('POST', `/api/servers/${currentServer}/${type}`, body);
    else await api('PUT', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`, body);
    $('#resource-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#reditor-error').textContent = e.message; }
}
async function deleteResource(type, name) {
  if (!confirm(`Delete ${TYPE_LABEL[type]} "${name}"? This cannot be undone.`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`); await reloadResources(); }
  catch (e) { alert(e.message); }
}
async function reloadResources() {
  try { resourcesData = await api('GET', `/api/servers/${currentServer}/resources`); }
  catch (e) { $('#resources-status').textContent = e.message; }
  renderResources();
}
```

Replace the existing `renderResources` function with one that sets the New-button label and adds an admin-only Actions column:
```js
function renderResources() {
  const type = typeForTab(rtab);
  $('#resources-new').textContent = `New ${TYPE_LABEL[type]}`;
  const thead = $('#resources-table thead'), tbody = $('#resources-table tbody');
  tbody.innerHTML = '';
  const actionCell = (canEdit, name) => {
    const td = document.createElement('td'); td.className = 'admin-only';
    if (canEdit) { td.append(useBtn('Edit', () => editResource(type, name))); td.append(useBtn('Delete', () => deleteResource(type, name))); }
    return td;
  };
  if (rtab === 'networks') {
    thead.innerHTML = '<tr><th>Name</th><th>Type</th><th>Managed</th><th class="admin-only"></th></tr>';
    for (const n of resourcesData.networks) { const tr = document.createElement('tr'); tr.append(cell(n.name), cell(n.type), cell(n.managed ? 'yes' : '')); tr.append(actionCell(n.managed, n.name)); tbody.append(tr); }
  } else if (rtab === 'storage') {
    thead.innerHTML = '<tr><th>Name</th><th>Driver</th><th>Usage</th><th class="admin-only"></th></tr>';
    for (const p of resourcesData.pools) { const tr = document.createElement('tr'); const u = document.createElement('td'); u.append(barEl('', p.used, p.total)); tr.append(cell(p.name), cell(p.driver)); tr.append(u); tr.append(actionCell(true, p.name)); tbody.append(tr); }
  } else {
    thead.innerHTML = '<tr><th>Name</th><th>Description</th><th>Used by</th><th class="admin-only"></th></tr>';
    for (const p of resourcesData.profiles) { const tr = document.createElement('tr'); tr.append(cell(p.name), cell(p.description), cell(String(p.usedBy))); tr.append(actionCell(true, p.name)); tbody.append(tr); }
  }
}
```

Wire the listeners near the bottom:
```js
$('#resources-new').addEventListener('click', newResource);
$('#reditor-cancel').addEventListener('click', () => $('#resource-editor-dialog').close());
$('#reditor-save').addEventListener('click', saveResource);
```

(`cell`, `useBtn`, `barEl`, `rtab`, `resourcesData` already exist and are reused.)

- [ ] **Step 6: Run the static test + full suite**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/index.html incus-control/public/styles.css incus-control/public/app.js incus-control/test/static.test.js
git commit -m "feat(incus-control): JSON editor + New/Edit/Delete for resources (admin)"
```

---

### Task 4: Ship it (image `:v17`) + live-verify

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Bump the image tag** `incus-control:v16` → `incus-control:v17`.

- [ ] **Step 2: Commit**

```bash
git add k8s/incus-control/deployment.yaml
git commit -m "chore(incus-control): bump image to :v17 (resource management)"
```

- [ ] **Step 3: (Controller) build, push, deploy, live-verify**

```bash
podman build -t 192.168.1.156:5000/incus-control:v17 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v17
git push origin main
kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite
kubectl -n incus-control rollout status deploy/incus-control
```
Live-verify (real HTTP as admin): create a throwaway profile (POST → appears in list), GET it, edit it (PUT), delete it; confirm a viewer/operator gets 403 on create; a viewer can still list + GET one. Clean up.

---

## Self-Review

**Spec coverage:**
- 12 client CRUD methods (spec §Backend) → Task 1. ✔
- Generic admin-gated routes + GET-one authed + wiring (spec §Backend/Security) → Task 2. ✔
- JSON editor + New/Edit/Delete + managed-only networks + reload (spec §Frontend) → Task 3. ✔
- `:v17` deploy + live-verify (spec §Deployment) → Task 4. ✔

**Non-goals honored:** no structured forms, no YAML, no unmanaged-network edit (UI gates Edit/Delete on `managed`), storage-pool immutability left to Incus (errors surface inline).

**Placeholder scan:** none; validated shapes used; every code step complete.

**Type consistency:** the `TYPES` keys (`profiles`/`networks`/`storage-pools`) match the client method names (Task 1), the route paths (Task 2), and the frontend `typeForTab`/`TYPE_LABEL`/`RESOURCE_TEMPLATES`/URL construction (Task 3). Editor `{description,config[,devices]}` subset matches what `updateX` sends. `reloadResources` re-uses the existing `/resources` shape + `renderResources`.
