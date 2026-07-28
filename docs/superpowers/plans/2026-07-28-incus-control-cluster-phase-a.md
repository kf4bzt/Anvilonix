# Cluster Management — Phase A (Manage an Existing Cluster) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Detect a clustered Incus server, show its members with per-member health + instance placement, launch instances on a chosen member, evacuate/restore members, and move an instance to another member.

**Architecture:** New cluster client methods + a pure member normalizer back a `routes/cluster.js` (auto-detect + member view + evacuate/restore) and instance-route additions (create `target`, move). A top-level Cluster view renders the members grid and actions.

**Tech Stack:** Node.js ESM, Express, `node --test` + `supertest`, vanilla browser JS.

## Global Constraints

- ESM; Node 22; no new dependencies.
- Cluster + member views are any-authed; launch-on-target + move = operator; evacuate/restore = admin.
- `GET …/cluster` isolates per-member state fetches (an offline member never breaks the response).
- Frontend interpolation into `innerHTML` wrapped in `escapeHtml()`.
- **Move API caveat:** the exact Incus cross-member move request body is confirmed against a live cluster during Task 3; implement the documented shape (`POST /1.0/instances/<name>?target=<member>` with `{ migration: true, live }`) and treat a live failure as a surfaced Incus error, not a crash.
- No live cluster exists in the environment yet; tasks are proven with injected fakes and deployed, with live verification once a cluster is formed (Phase B or CLI).

---

### Task 1: Cluster client methods + pure member normalizer

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Create: `incus-control/lib/clusterView.js`
- Test: `incus-control/test/clusterView.test.js`

**Interfaces:**
- Produces: client `getCluster()`, `listClusterMembers()`, `getClusterMemberState(name)`, `updateClusterMemberState(name, action)`, `moveInstance(name, target, live)`, and `createInstance(spec, target)` (extended); `normalizeMember(member, state) -> { name, url, status, roles, architecture, message, cpuThreads, memoryUsed, memoryTotal }`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/clusterView.test.js`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMember } from '../lib/clusterView.js';

test('normalizeMember merges member + state, tolerates missing state', () => {
  const m = normalizeMember(
    { server_name: 'node-a', url: 'https://a:8443', status: 'Online', roles: ['database'], architecture: 'x86_64', message: 'fully operational' },
    { sysinfo: { cpu_threads: 12, total_ram: 32000, free_ram: 20000 } },
  );
  assert.equal(m.name, 'node-a');
  assert.equal(m.url, 'https://a:8443');
  assert.equal(m.status, 'Online');
  assert.deepEqual(m.roles, ['database']);
  assert.equal(m.cpuThreads, 12);
  assert.equal(m.memoryTotal, 32000);
  assert.equal(m.memoryUsed, 12000); // total - free

  const offline = normalizeMember({ server_name: 'node-b', status: 'Offline' }, null);
  assert.equal(offline.name, 'node-b');
  assert.equal(offline.status, 'Offline');
  assert.equal(offline.cpuThreads, 0);
  assert.equal(offline.memoryTotal, 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/clusterView.test.js`
Expected: FAIL — `Cannot find module '../lib/clusterView.js'`.

- [ ] **Step 3: Implement**

Create `incus-control/lib/clusterView.js`:
```js
// Pure normalizer for a cluster member + its state (member state may be missing when
// the member is offline). No I/O — unit-tested here, consumed by routes/cluster.js.
export function normalizeMember(member = {}, state = null) {
  const info = (state && state.sysinfo) || {};
  const total = Number(info.total_ram) || 0;
  const free = Number(info.free_ram) || 0;
  return {
    name: member.server_name || member.name || '',
    url: member.url || '',
    status: member.status || 'Unknown',
    roles: Array.isArray(member.roles) ? member.roles : [],
    architecture: member.architecture || '',
    message: member.message || '',
    cpuThreads: Number(info.cpu_threads) || 0,
    memoryTotal: total,
    memoryUsed: total && free ? total - free : 0,
  };
}
```

In `incus-control/lib/incusClient.js`, add these methods (near `listInstances`/`getResources`), and extend `createInstance`:
```js
    getCluster: () => call('GET', '/1.0/cluster'),
    listClusterMembers: () => call('GET', '/1.0/cluster/members?recursion=1'),
    getClusterMemberState: (name) => call('GET', `/1.0/cluster/members/${enc(name)}/state`),
    updateClusterMemberState: (name, action) => call('POST', `/1.0/cluster/members/${enc(name)}/state`, { action }),
    // Cross-member move. NOTE: confirm this exact shape against the running Incus during Task 3.
    moveInstance: (name, target, live = false) => call('POST', `/1.0/instances/${enc(name)}?target=${enc(target)}`, { migration: true, live }),
```
Replace the existing `createInstance` line with a target-aware version:
```js
    createInstance: (spec, target) => call('POST', target ? `/1.0/instances?target=${enc(target)}` : '/1.0/instances', spec),
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/clusterView.test.js`
Expected: PASS. Then full suite `node --test` — expect all pass (createInstance's new optional 2nd arg is backward-compatible; existing callers pass one arg).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/lib/clusterView.js incus-control/test/clusterView.test.js
git commit -m "feat(incus-control): cluster client methods + member normalizer"
```

---

### Task 2: Cluster routes + create target + move route

**Files:**
- Create: `incus-control/routes/cluster.js`
- Modify: `incus-control/server.js` (mount)
- Modify: `incus-control/routes/instances.js` (create `target` + move route)
- Test: `incus-control/test/cluster-api.test.js`

**Interfaces:**
- Consumes: Task 1's client methods + `normalizeMember`; existing `clientFor`/`operator`/`requireRole` patterns.
- Produces: `GET /api/servers/:serverId/cluster`; `POST …/cluster/members/:member/evacuate|restore`; `POST …/instances` honoring `target`; `POST …/instances/:name/move`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/cluster-api.test.js`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const calls = [];
  const client = {
    getCluster: async () => ({ enabled: true, server_name: 'node-a' }),
    listClusterMembers: async () => [
      { server_name: 'node-a', url: 'https://a:8443', status: 'Online', roles: ['database'], architecture: 'x86_64' },
      { server_name: 'node-b', url: 'https://b:8443', status: 'Offline', roles: [], architecture: 'x86_64' },
    ],
    getClusterMemberState: async (n) => { if (n === 'node-b') throw new Error('offline'); return { sysinfo: { cpu_threads: 8, total_ram: 16000, free_ram: 8000 } }; },
    updateClusterMemberState: async (n, a) => { calls.push(['state', n, a]); return { status: 'Success' }; },
  };
  const factory = async () => client; factory.calls = calls; return factory;
}

async function seeded(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('GET cluster lists members, isolates an offline member, any-authed', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${serverId}/cluster`);
  assert.equal(res.status, 200);
  assert.equal(res.body.enabled, true);
  const a = res.body.members.find((m) => m.name === 'node-a');
  const b = res.body.members.find((m) => m.name === 'node-b');
  assert.equal(a.cpuThreads, 8);
  assert.equal(b.status, 'Offline');
  assert.equal(b.cpuThreads, 0); // state fetch failed -> isolated, zeros
});

test('evacuate/restore are admin-only and call through', async () => {
  const { app, factory, serverId } = await seeded([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/cluster/members/node-a/evacuate`)).status, 403);
  const admin = await loggedInAgent(app);
  assert.equal((await admin.post(`/api/servers/${serverId}/cluster/members/node-a/evacuate`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['state', 'node-a', 'evacuate']);
  assert.equal((await admin.post(`/api/servers/${serverId}/cluster/members/node-a/restore`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['state', 'node-a', 'restore']);
});

test('non-cluster server reports enabled:false', async () => {
  const factory = async () => ({ getCluster: async () => ({ enabled: false }) });
  const { app } = await makeApp({ clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 's', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await admin.get(`/api/servers/${srv.body.id}/cluster`);
  assert.equal(res.status, 200);
  assert.equal(res.body.enabled, false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/cluster-api.test.js`
Expected: FAIL — cluster routes not mounted (404).

- [ ] **Step 3a: Create `routes/cluster.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeMember } from '../lib/clusterView.js';

export function clusterRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  const admin = requireRole('admin');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/cluster', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const cluster = await c.getCluster().catch(() => ({ enabled: false }));
    if (!cluster || !cluster.enabled) return res.json({ enabled: false });
    const raw = await c.listClusterMembers().catch(() => []);
    const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
      const name = m.server_name || m.name;
      const state = await c.getClusterMemberState(name).catch(() => null);
      return normalizeMember(m, state);
    }));
    res.json({ enabled: true, members });
  }));

  for (const action of ['evacuate', 'restore']) {
    router.post(`/api/servers/:serverId/cluster/members/:member/${action}`, admin, asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      res.json(await c.updateClusterMemberState(req.params.member, action));
    }));
  }

  return router;
}
```

- [ ] **Step 3b: Mount in `server.js`**

Add the import near the other route imports:
```js
import { clusterRoutes } from './routes/cluster.js';
```
Mount after `overviewRoutes`:
```js
  app.use(clusterRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
```

- [ ] **Step 3c: create `target` + move route (`routes/instances.js`)**

In the create route, pass the validated target to `createInstance`. Replace `await c.createInstance(spec);` with:
```js
    const target = (typeof body.target === 'string' && body.target && body.target !== 'auto') ? body.target : undefined;
    if (target && !isValidInstanceName(target)) return res.status(400).json({ error: 'invalid target member' });
    await c.createInstance(spec, target);
```
Add a move route before `return router;` (operator):
```js
  router.post('/api/servers/:serverId/instances/:name/move', operator, asyncHandler(async (req, res) => {
    const target = (req.body && req.body.target) || '';
    if (!isValidInstanceName(target)) return res.status(400).json({ error: 'invalid target member' });
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const live = inst && inst.status === 'Running';
    res.json(await c.moveInstance(req.params.name, target, live));
  }));
```
(`isValidInstanceName` matches hostname-style member names too; already imported.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/cluster-api.test.js`
Expected: PASS. Then full suite `node --test` — expect all pass.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/cluster.js incus-control/server.js incus-control/routes/instances.js incus-control/test/cluster-api.test.js
git commit -m "feat(incus-control): cluster routes + create target + instance move"
```

---

### Task 3: Cluster view + create target select + move action (frontend)

**Files:**
- Modify: `incus-control/public/index.html` (nav entry + `#cluster-view` + `#c-target` in create dialog + `#move-dialog`)
- Modify: `incus-control/public/app.js` (`showCluster`/`loadCluster`, target select population, `openMove`/`doMove`, evacuate/restore, nav wiring, `#fleet-view`-style exclusion)
- Modify: `incus-control/public/styles.css`
- Modify: `incus-control/test/static.test.js`
- Test: `incus-control/test/cluster-ui.test.js`

**Interfaces:**
- Consumes: `api`, `escapeHtml`, `$`, `currentServer`, `fmtBytes`, `setActiveNav`, `toast`, `loadInstances`, and the `showDashboard`/`showWorkloadCenter` blanket-toggle (must exclude `#cluster-view`).
- Produces: `showCluster()`, `loadCluster()`, `openMove(name)`, `doMove()`, `clusterMembers` (module cache); DOM `nav-cluster`, `cluster-view`, `c-target`, `move-dialog`, `move-target`.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/static.test.js` (before closing `});`):
```js
  assert.match(res.text, /id="nav-cluster"/);
  assert.match(res.text, /id="cluster-view"/);
  assert.match(res.text, /id="c-target"/);
```

Create `incus-control/test/cluster-ui.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('cluster view + target + move are wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="nav-cluster"/);
  assert.match(html, /id="cluster-view"/);
  assert.match(html, /id="move-dialog"/);
  assert.match(js, /function showCluster\(/);
  assert.match(js, /function loadCluster\(/);
  assert.match(js, /\/cluster`/);
  assert.match(js, /\/instances\/\$\{encodeURIComponent\([^)]+\)\}\/move/);
  assert.match(js, /el\.id === 'operations-center' \|\| el\.id === 'dashboard-loading' \|\| el\.id === 'fleet-view' \|\| el\.id === 'cluster-view'/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/static.test.js test/cluster-ui.test.js`
Expected: FAIL.

- [ ] **Step 3a: Markup (index.html)**

Add a nav entry after the Fleet Overview button:
```html
        <button id="nav-cluster" class="nav-item" type="button"><span>◧</span>Cluster</button>
```
Add the cluster view as a `<main>` child (near `#fleet-view`):
```html
        <section id="cluster-view" class="cluster-view hidden" aria-label="Cluster"></section>
```
Add a Target-member row inside the create dialog (near the profiles/network fields; wrap so it can hide):
```html
        <label id="c-target-row" class="hidden">Target member <select id="c-target"></select></label>
```
Add a move dialog near the other dialogs:
```html
    <dialog id="move-dialog">
      <h2>Move instance</h2>
      <p id="move-msg" class="muted"></p>
      <label>Target member <select id="move-target"></select></label>
      <div class="snap-row"><button type="button" id="move-cancel">Cancel</button><button type="button" id="move-go" class="primary">Move</button></div>
    </dialog>
```

- [ ] **Step 3b: Cluster view (app.js)**

Add near `showFleet`:
```js
let clusterMembers = [];
function showCluster() {
  if (!currentServer) { alert('Select a server first.'); return; }
  activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#cluster-view').classList.remove('hidden');
  $('.topbar .eyebrow').textContent = 'Infrastructure workspace';
  $('.topbar h1').textContent = 'Cluster';
  setActiveNav('nav-cluster');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadCluster();
}

async function loadCluster() {
  const view = $('#cluster-view');
  view.innerHTML = '<p class="muted">Loading cluster…</p>';
  let data;
  try { data = await api('GET', `/api/servers/${currentServer}/cluster`); }
  catch (e) { view.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`; return; }
  if (!data.enabled) {
    clusterMembers = [];
    view.innerHTML = '<div class="cluster-head"><h2>Cluster</h2></div><p class="muted">This server is a standalone Incus host (clustering is not enabled). Forming a cluster is coming in Phase B.</p>';
    return;
  }
  clusterMembers = data.members || [];
  const isAdmin = document.body.dataset.role === 'admin';
  const counts = {};
  for (const inst of currentInstances) { const h = inst.host || ''; counts[h] = (counts[h] || 0) + 1; }
  const cards = clusterMembers.map((m) => {
    const memPct = m.memoryTotal ? Math.round((m.memoryUsed / m.memoryTotal) * 100) : 0;
    const online = m.status === 'Online';
    const actions = isAdmin
      ? `<div class="cluster-actions"><button class="ghost compact" data-evac="${escapeHtml(m.name)}">Evacuate</button><button class="ghost compact" data-restore="${escapeHtml(m.name)}">Restore</button></div>`
      : '';
    return `<article class="cluster-card"><header><h3>${escapeHtml(m.name)}</h3><span class="fleet-dot ${online ? 'good' : 'risk'}"></span></header><div class="fleet-metrics"><div><span>Status</span><strong>${escapeHtml(m.status)}</strong></div><div><span>Roles</span><strong>${escapeHtml(m.roles.join(', ') || '—')}</strong></div><div><span>Instances</span><strong>${Number(counts[m.name] || 0)}</strong></div><div><span>CPU threads</span><strong>${Number(m.cpuThreads)}</strong></div><div><span>Memory</span><strong>${memPct}%</strong></div></div>${actions}</article>`;
  }).join('');
  view.innerHTML = `<div class="cluster-head"><div><p class="eyebrow">Infrastructure workspace</p><h2>Cluster · ${clusterMembers.length} members</h2></div><button class="ghost" id="cluster-refresh" type="button">↻ Refresh</button></div><div class="fleet-grid">${cards}</div>`;
  $('#cluster-refresh')?.addEventListener('click', loadCluster);
  document.querySelectorAll('[data-evac]').forEach((b) => b.addEventListener('click', () => memberAction(b.dataset.evac, 'evacuate')));
  document.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', () => memberAction(b.dataset.restore, 'restore')));
}

async function memberAction(member, action) {
  if (!confirm(`${action === 'evacuate' ? 'Evacuate' : 'Restore'} member ${member}?`)) return;
  try { await api('POST', `/api/servers/${currentServer}/cluster/members/${encodeURIComponent(member)}/${action}`); toast(`${member} ${action} requested.`, 'success'); await loadCluster(); }
  catch (e) { toast(e.message, 'error'); }
}
```

- [ ] **Step 3c: Move action (app.js)**

Add a Move item to `toggleRowMenu` (after the Configure item), shown only when clustered:
```js
  if (clusterMembers.length) item('Move…', () => openMove(inst.name));
```
Add the move functions near `memberAction`:
```js
function openMove(name) {
  const sel = $('#move-target'); sel.innerHTML = '';
  for (const m of clusterMembers) { const o = document.createElement('option'); o.value = m.name; o.textContent = m.name; sel.append(o); }
  $('#move-msg').textContent = `Move ${name} to another member (stopped instances relocate; running attempt live migration).`;
  $('#move-go').onclick = () => doMove(name);
  $('#move-cancel').onclick = () => $('#move-dialog').close();
  $('#move-dialog').showModal();
}
async function doMove(name) {
  const target = $('#move-target').value;
  $('#move-dialog').close();
  try { await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/move`, { target }); toast(`${name} move to ${target} requested.`, 'success'); await loadInstances(); }
  catch (e) { toast(e.message, 'error'); }
}
```

- [ ] **Step 3d: Create target select (app.js)**

When the create dialog opens, populate `#c-target` from `clusterMembers` and show its row only when clustered. Find the create-dialog open handler (the one that resets `#c-name`/populates profiles/networks) and add:
```js
  const targetRow = $('#c-target-row'); const targetSel = $('#c-target');
  if (clusterMembers.length) {
    targetSel.innerHTML = '<option value="auto">Auto (let Incus place it)</option>' + clusterMembers.map((m) => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join('');
    targetRow.classList.remove('hidden');
  } else { targetRow.classList.add('hidden'); }
```
In the create-submit body assembly, add `target: ($('#c-target-row').classList.contains('hidden') ? undefined : $('#c-target').value)` to the `body` object.

- [ ] **Step 3e: Exclusion + nav wiring (app.js)**

Update BOTH blanket-toggle lines (showDashboard + showWorkloadCenter) to also exclude `#cluster-view`:
```js
  [...main.children].forEach((el) => el.classList.toggle('hidden', el.id === 'operations-center' || el.id === 'dashboard-loading' || el.id === 'fleet-view' || el.id === 'cluster-view'));
```
And add `$('#cluster-view')?.classList.add('hidden');` next to the existing `$('#fleet-view')?.classList.add('hidden');` in both showDashboard and showWorkloadCenter. Wire the nav:
```js
$('#nav-cluster').addEventListener('click', () => showCluster());
```

- [ ] **Step 3f: CSS (styles.css)**

```css
.cluster-view{padding:4px 0}
.cluster-head{display:flex;align-items:center;gap:16px;margin-bottom:18px}
.cluster-head h2{margin:0}
.cluster-head #cluster-refresh{margin-left:auto}
.cluster-card{padding:16px;border:1px solid var(--edge);border-radius:14px;background:#0d1829}
.cluster-card header{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
.cluster-card header h3{margin:0;font-size:15px}
.cluster-actions{display:flex;gap:8px;margin-top:12px}
```

- [ ] **Step 4: Run the checks**

Run: `cd incus-control && node --test test/static.test.js test/cluster-ui.test.js && node --check public/app.js`
Expected: PASS; `node --check` clean. Then full suite `node --test` — expect all pass.

**Move-API live-confirmation step (do here, before commit):** re-read the Incus API docs for the running server version (or, if a test cluster is available, run `incus move <c> --target <m> --debug` and inspect the request) and confirm `moveInstance`'s `POST /1.0/instances/<name>?target=<member>` + `{ migration: true, live }` matches. If it differs, correct `moveInstance` in `lib/incusClient.js` and note it in the commit. (No live cluster today → ship the documented shape; confirm on first real use.)

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/static.test.js incus-control/test/cluster-ui.test.js
git commit -m "feat(incus-control): cluster view + launch-on-member + move UI"
```

---

### Task 4: Docs — CHANGELOG, ROADMAP, version bump

**Files:** `incus-control/CHANGELOG.md`, `incus-control/ROADMAP.md`, `incus-control/package.json`

- [ ] **Step 1: CHANGELOG entry** (new top block):
```markdown
## v0.2.0-alpha.29 — Cluster Management (Phase A)

- Auto-detects a clustered Incus server and adds a Cluster view: members with status, roles, per-member CPU/memory, and instance counts.
- Launch an instance on a chosen member (or auto), evacuate/restore members (admin), and move an instance to another member.
- First phase of cluster management; forming/growing clusters (Phase B) comes next.
```

- [ ] **Step 2: ROADMAP** — add a new section above Milestone 4:
```markdown
## Cluster Management (epic)

- Phase A — manage an existing cluster (members view, launch-on-member, evacuate/restore, move) — ✅ Delivered (v0.2.0-alpha.29)
- Phase B — form/grow clusters (enable, join tokens, join, remove) — planned
```

- [ ] **Step 3: Version bump** — `package.json` `0.2.0-alpha.28` → `0.2.0-alpha.29`.

- [ ] **Step 4: Run the full suite** — `cd incus-control && node --test` — expect all pass.

- [ ] **Step 5: Commit**
```bash
git add incus-control/CHANGELOG.md incus-control/ROADMAP.md incus-control/package.json
git commit -m "docs(incus-control): cluster Phase A changelog + roadmap + version bump"
```

---

## Delivery (after all tasks merge to main)

Build/push `:v38` + bump `k8s/incus-control/deployment.yaml` :v37 → :v38, same GitOps path. User-gated. **Live verification requires a cluster** (form one via Phase B or `incus cluster enable`/join on the hosts); until then Phase A ships fake-tested and deployed.
