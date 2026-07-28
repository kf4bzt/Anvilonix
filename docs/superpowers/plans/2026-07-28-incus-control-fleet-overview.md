# Multi-Server (Fleet) Overview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dedicated top-level Fleet Overview view backed by `GET /api/overview`, which fans out over every registered server (with per-server failure isolation) and returns health + confidence summaries plus aggregate totals.

**Architecture:** A shared `evaluateServerConfidence` (extracted from the confidence route) + a `summarizeServer` compose the per-server summary; a new `/api/overview` route fans out with per-server try/catch. The frontend adds a top-level `showFleet`/`loadFleet` view rendering server cards + totals.

**Tech Stack:** Node.js ESM, Express, `node --test` + `supertest`, vanilla browser JS (no build step).

## Global Constraints

- ESM only; Node 22; no new dependencies.
- `/api/overview` is any-authed read (under `/api`, so `requireAuth` covers it); no role guard.
- Per-server failure isolation: a server whose client/calls throw → `{ id, name, reachable: false }`; it never breaks the response; totals count only reachable servers.
- The refactor of `routes/confidence.js` must keep its response **byte-for-byte identical** (`{ infrastructure, workloads }`).
- Frontend: every value interpolated into `innerHTML` wrapped in `escapeHtml()` (XSS).
- `#fleet-view` must be excluded from the dashboard/workload blanket un-hide (same class of bug as the loading skeleton) and explicitly hidden when leaving the fleet view.

---

### Task 1: Backend lib — evaluateServerConfidence + summarizeServer (+ confidence refactor)

**Files:**
- Create: `incus-control/lib/overview.js`
- Modify: `incus-control/routes/confidence.js` (use the shared helper)
- Test: `incus-control/test/overview.test.js`

**Interfaces:**
- Produces: `evaluateServerConfidence(client, serverName) -> { infrastructure, workloads, host, instances }`; `summarizeServer(client, serverName) -> { reachable, instances:{total,running}, cpuThreads, memoryUsed, memoryTotal, worstPoolPct, confidence:{score,label} }`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/overview.test.js`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeServer, evaluateServerConfidence } from '../lib/overview.js';

function fakeClient({ instances = [], resources = {}, pools = [], poolSpace = {}, snapshots = [] } = {}) {
  return {
    listInstances: async () => instances,
    getResources: async () => resources,
    listStoragePools: async () => pools,
    storagePoolResources: async () => poolSpace,
    listSnapshots: async () => snapshots,
  };
}

test('summarizeServer aggregates counts, cpu/mem, worst pool, confidence', async () => {
  const client = fakeClient({
    instances: [
      { name: 'a', status: 'Running', type: 'container', config: {}, state: {} },
      { name: 'b', status: 'Stopped', type: 'container', config: {}, state: {} },
    ],
    resources: { cpu: { total: 12 }, memory: { used: 4, total: 10 } },
    pools: [{ name: 'default', driver: 'btrfs' }],
    poolSpace: { space: { used: 63, total: 100 } },
  });
  const s = await summarizeServer(client, 'srv');
  assert.equal(s.reachable, true);
  assert.deepEqual(s.instances, { total: 2, running: 1 });
  assert.equal(s.cpuThreads, 12);
  assert.equal(s.memoryUsed, 4);
  assert.equal(s.memoryTotal, 10);
  assert.equal(s.worstPoolPct, 63);
  assert.equal(typeof s.confidence.score, 'number');
  assert.equal(typeof s.confidence.label, 'string');
});

test('summarizeServer worstPoolPct is null with no pools', async () => {
  const client = fakeClient({ instances: [], resources: { cpu: { total: 4 }, memory: { used: 1, total: 8 } }, pools: [] });
  const s = await summarizeServer(client, 'srv');
  assert.equal(s.worstPoolPct, null);
  assert.deepEqual(s.instances, { total: 0, running: 0 });
});

test('evaluateServerConfidence returns infrastructure + workloads', async () => {
  const client = fakeClient({ instances: [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {} }] });
  const r = await evaluateServerConfidence(client, 'srv');
  assert.ok(r.infrastructure && typeof r.infrastructure.score === 'number');
  assert.equal(r.workloads.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/overview.test.js`
Expected: FAIL — `Cannot find module '../lib/overview.js'`.

- [ ] **Step 3: Implement**

Create `incus-control/lib/overview.js`:
```js
import { normalizeHostResources, normalizePool } from './health.js';
import { projectInstance } from './instanceView.js';
import { calculateInfrastructureConfidence, calculateWorkloadConfidence } from './confidenceEngine.js';

// Full confidence evaluation for one server — the orchestration shared by the confidence
// route and the fleet overview (extracted verbatim from routes/confidence.js).
export async function evaluateServerConfidence(client, serverName) {
  const [rawInstances, rawResources, rawPools] = await Promise.all([
    client.listInstances(),
    client.getResources().catch(() => ({})),
    client.listStoragePools().catch(() => []),
  ]);
  const pools = await Promise.all((Array.isArray(rawPools) ? rawPools : []).map(async (pool) => {
    const resources = await client.storagePoolResources(pool.name).catch(() => ({}));
    return normalizePool(pool, resources?.space || {});
  }));
  const host = { ...normalizeHostResources(rawResources || {}), pools };
  const instances = (Array.isArray(rawInstances) ? rawInstances : []).map((item) => projectInstance(item, serverName));
  const workloads = await Promise.all(instances.map(async (instance) => {
    const snapshots = await client.listSnapshots(instance.name).catch(() => []);
    const confidence = calculateWorkloadConfidence({ instance, snapshots, host });
    return { name: instance.name, category: instance.category, status: instance.status, confidence };
  }));
  return { infrastructure: calculateInfrastructureConfidence(workloads), workloads, host, instances };
}

// Compact per-server summary card for the fleet overview.
export async function summarizeServer(client, serverName) {
  const { infrastructure, host, instances } = await evaluateServerConfidence(client, serverName);
  const running = instances.filter((i) => i.status === 'Running').length;
  const poolPcts = (host.pools || []).filter((p) => p.total > 0).map((p) => (p.used / p.total) * 100);
  const worstPoolPct = poolPcts.length ? Math.round(Math.max(...poolPcts)) : null;
  return {
    reachable: true,
    instances: { total: instances.length, running },
    cpuThreads: host.cpuThreads,
    memoryUsed: host.memoryUsed,
    memoryTotal: host.memoryTotal,
    worstPoolPct,
    confidence: { score: infrastructure.score, label: infrastructure.label },
  };
}
```

Then refactor `incus-control/routes/confidence.js` to use it — replace the whole file with:
```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { evaluateServerConfidence } from '../lib/overview.js';

export function confidenceRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  router.get('/api/servers/:serverId/confidence', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    const { infrastructure, workloads } = await evaluateServerConfidence(client, server.name);
    res.json({ infrastructure, workloads });
  }));
  return router;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/overview.test.js`
Expected: PASS. Then the full suite `node --test` — expect all pass (the confidence route's output is unchanged).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/overview.js incus-control/routes/confidence.js incus-control/test/overview.test.js
git commit -m "feat(incus-control): shared server-confidence helper + summarizeServer"
```

---

### Task 2: /api/overview route

**Files:**
- Create: `incus-control/routes/overview.js`
- Modify: `incus-control/server.js` (import + mount)
- Test: `incus-control/test/overview-api.test.js`

**Interfaces:**
- Consumes: Task 1's `summarizeServer`; `getServerStore().list()`; `clientFactory(server)`.
- Produces: `GET /api/overview` → `{ totals: { servers, instances, running }, servers: [...] }`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/overview-api.test.js`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

// clientFactory: the 'bad' server's client throws on connect → reachable:false.
function factory() {
  return async (server) => {
    if (server.name === 'bad') throw new Error('unreachable');
    return {
      listInstances: async () => [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {} }],
      getResources: async () => ({ cpu: { total: 8 }, memory: { used: 2, total: 16 } }),
      listStoragePools: async () => [],
      storagePoolResources: async () => ({}),
      listSnapshots: async () => [],
    };
  };
}

async function seeded(users) {
  const { app } = await makeApp({ users, clientFactory: factory() });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'good', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await admin.post('/api/servers').send({ name: 'bad', apiUrl: 'https://y:8443', fingerprint: 'bb' });
  return app;
}

test('overview isolates unreachable servers and sums reachable totals', async () => {
  const app = await seeded([]);
  const admin = await loggedInAgent(app);
  const res = await admin.get('/api/overview');
  assert.equal(res.status, 200);
  assert.equal(res.body.totals.servers, 2);
  assert.equal(res.body.totals.instances, 1);
  assert.equal(res.body.totals.running, 1);
  const good = res.body.servers.find((s) => s.name === 'good');
  const bad = res.body.servers.find((s) => s.name === 'bad');
  assert.equal(good.reachable, true);
  assert.equal(good.instances.total, 1);
  assert.equal(bad.reachable, false);
});

test('viewer can read the overview', async () => {
  const app = await seeded([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.get('/api/overview')).status, 200);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/overview-api.test.js`
Expected: FAIL — `/api/overview` returns 404 (route not mounted).

- [ ] **Step 3: Implement**

Create `incus-control/routes/overview.js`:
```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { summarizeServer } from '../lib/overview.js';

export function overviewRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  router.get('/api/overview', asyncHandler(async (_req, res) => {
    const servers = await getServerStore().list();
    const summaries = await Promise.all(servers.map(async (s) => {
      try {
        const client = await clientFactory(s);
        const summary = await summarizeServer(client, s.name);
        return { id: s.id, name: s.name, ...summary };
      } catch {
        return { id: s.id, name: s.name, reachable: false };
      }
    }));
    const totals = summaries.reduce((acc, s) => {
      if (s.reachable) { acc.instances += s.instances.total; acc.running += s.instances.running; }
      return acc;
    }, { servers: summaries.length, instances: 0, running: 0 });
    res.json({ totals, servers: summaries });
  }));
  return router;
}
```

In `incus-control/server.js`, add the import near the other route imports:
```js
import { overviewRoutes } from './routes/overview.js';
```
and mount it right after the `confidenceRoutes` line:
```js
  app.use(overviewRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/overview-api.test.js`
Expected: PASS. Then the full suite `node --test` — expect all pass.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/overview.js incus-control/server.js incus-control/test/overview-api.test.js
git commit -m "feat(incus-control): GET /api/overview fleet endpoint"
```

---

### Task 3: Fleet Overview frontend view

**Files:**
- Modify: `incus-control/public/index.html` (nav entry + `#fleet-view` section)
- Modify: `incus-control/public/app.js` (`showFleet`/`loadFleet`/`selectFleetServer`, mode handling, nav wiring)
- Modify: `incus-control/public/styles.css` (fleet cards)
- Modify: `incus-control/test/static.test.js` (assert `id="nav-fleet"`)
- Test: `incus-control/test/fleet-ui.test.js`

**Interfaces:**
- Consumes: `api`, `escapeHtml`, `$`, `currentServer`, `setActiveNav`, `showDashboard`, `refreshDashboard`, `loadRecommendationStates`, `resetMetrics`, `recoveryHealthByInstance`, `recoveryHealthLoadedServer`.
- Produces: `showFleet()`, `loadFleet()`, `selectFleetServer(id)`; DOM `nav-fleet`, `fleet-view`, `fleet-refresh`, `data-fleet-server`.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/static.test.js` (before the closing `});` of the existing test):
```js
  assert.match(res.text, /id="nav-fleet"/);
  assert.match(res.text, /id="fleet-view"/);
```

Create `incus-control/test/fleet-ui.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('fleet overview view is wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="nav-fleet"/);
  assert.match(html, /id="fleet-view"/);
  assert.match(js, /function showFleet\(/);
  assert.match(js, /function loadFleet\(/);
  assert.match(js, /\/api\/overview/);
  assert.match(js, /nav-fleet'\)\.addEventListener\('click', \(\) => showFleet\(\)\)/);
  // #fleet-view must be excluded from the dashboard/workload blanket un-hide
  assert.match(js, /el\.id === 'operations-center' \|\| el\.id === 'dashboard-loading' \|\| el\.id === 'fleet-view'/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/static.test.js test/fleet-ui.test.js`
Expected: FAIL — ids/functions absent.

- [ ] **Step 3a: Add the nav entry + fleet view markup**

In `incus-control/public/index.html`, add the Fleet nav button immediately after the Dashboard button:
```html
        <button id="nav-fleet" class="nav-item" type="button"><span>🗺</span>Fleet Overview</button>
```
(insert right after the line `<button id="nav-dashboard" class="nav-item active" type="button"><span>▦</span>Dashboard</button>`)

And add the fleet view as the first child inside `<main …>` (immediately after the `<main>` opening tag / before the `summary-grid` section):
```html
        <section id="fleet-view" class="fleet-view hidden" aria-label="Fleet overview"></section>
```

- [ ] **Step 3b: Add the view functions**

In `incus-control/public/app.js`, add near `showDashboard` (e.g. right after it):
```js
function showFleet() {
  activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#fleet-view').classList.remove('hidden');
  $('.topbar .eyebrow').textContent = 'Fleet overview';
  $('.topbar h1').textContent = 'Fleet Overview';
  setActiveNav('nav-fleet');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadFleet();
}

async function loadFleet() {
  const view = $('#fleet-view');
  view.innerHTML = '<p class="muted">Loading fleet…</p>';
  let data;
  try { data = await api('GET', '/api/overview'); }
  catch (e) { view.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`; return; }
  const t = data.totals || { servers: 0, instances: 0, running: 0 };
  const cards = (data.servers || []).map((s) => {
    if (!s.reachable) {
      return `<article class="fleet-card unreachable" data-fleet-server="${escapeHtml(s.id)}"><header><h3>${escapeHtml(s.name)}</h3><span class="fleet-dot risk"></span></header><p class="muted">Unreachable</p></article>`;
    }
    const memPct = s.memoryTotal ? Math.round((s.memoryUsed / s.memoryTotal) * 100) : 0;
    const conf = s.confidence || {};
    return `<article class="fleet-card" data-fleet-server="${escapeHtml(s.id)}"><header><h3>${escapeHtml(s.name)}</h3><span class="fleet-dot good"></span></header><div class="fleet-metrics"><div><span>Instances</span><strong>${s.instances.total} / ${s.instances.running} running</strong></div><div><span>CPU threads</span><strong>${escapeHtml(String(s.cpuThreads ?? '—'))}</strong></div><div><span>Memory</span><strong>${memPct}%</strong></div><div><span>Worst pool</span><strong>${s.worstPoolPct == null ? '—' : `${s.worstPoolPct}%`}</strong></div><div><span>Confidence</span><strong>${conf.score == null ? '—' : `${conf.score}% (${escapeHtml(conf.label || '')})`}</strong></div></div></article>`;
  }).join('') || '<p class="muted">No servers registered.</p>';
  view.innerHTML = `<div class="fleet-head"><div><p class="eyebrow">Infrastructure workspace</p><h2>Fleet Overview</h2></div><div class="fleet-totals"><span>${Number(t.servers)} servers</span><span>${Number(t.instances)} instances</span><span>${Number(t.running)} running</span></div><button class="ghost" id="fleet-refresh" type="button">↻ Refresh</button></div><div class="fleet-grid">${cards}</div>`;
  const refresh = $('#fleet-refresh'); if (refresh) refresh.addEventListener('click', loadFleet);
  document.querySelectorAll('[data-fleet-server]').forEach((card) => card.addEventListener('click', () => selectFleetServer(card.dataset.fleetServer)));
}

async function selectFleetServer(id) {
  if (!id) return;
  currentServer = id;
  const sel = $('#server-select'); if (sel) sel.value = id;
  recoveryHealthLoadedServer = null; recoveryHealthByInstance.clear(); resetMetrics();
  showDashboard();
  await loadRecommendationStates();
  refreshDashboard();
}
```

- [ ] **Step 3c: Keep #fleet-view hidden when leaving the fleet view**

In `incus-control/public/app.js`, update BOTH blanket-toggle lines (in `showDashboard` and `showWorkloadCenter`) — replace every occurrence of:
```js
  [...main.children].forEach((el) => el.classList.toggle('hidden', el.id === 'operations-center' || el.id === 'dashboard-loading'));
```
with:
```js
  [...main.children].forEach((el) => el.classList.toggle('hidden', el.id === 'operations-center' || el.id === 'dashboard-loading' || el.id === 'fleet-view'));
```
And in `showDashboard`, next to its existing `$('#operations-center').classList.add('hidden');`, add:
```js
  $('#fleet-view')?.classList.add('hidden');
```
And in `showWorkloadCenter`, next to its `$('#operations-center').classList.add('hidden');`, add:
```js
  $('#fleet-view')?.classList.add('hidden');
```

- [ ] **Step 3d: Wire the nav listener**

In `incus-control/public/app.js`, next to `$('#nav-dashboard').addEventListener(...)`, add:
```js
$('#nav-fleet').addEventListener('click', () => showFleet());
```

- [ ] **Step 3e: Add CSS**

Append to `incus-control/public/styles.css`:
```css
.fleet-view{padding:4px 0}
.fleet-head{display:flex;align-items:center;gap:16px;margin-bottom:18px}
.fleet-head h2{margin:0}
.fleet-totals{display:flex;gap:14px;margin-left:auto}
.fleet-totals span{padding:6px 12px;border:1px solid var(--edge);border-radius:999px;color:var(--muted);font-size:13px}
.fleet-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
.fleet-card{padding:16px;border:1px solid var(--edge);border-radius:14px;background:#0d1829;cursor:pointer}
.fleet-card:hover{border-color:var(--accent,#4bd1c6)}
.fleet-card.unreachable{opacity:.65;cursor:default}
.fleet-card header{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
.fleet-card header h3{margin:0;font-size:15px}
.fleet-dot{width:10px;height:10px;border-radius:50%}
.fleet-dot.good{background:#41d18a}
.fleet-dot.risk{background:#e0645a}
.fleet-metrics{display:grid;gap:8px}
.fleet-metrics div{display:flex;justify-content:space-between;font-size:13px}
.fleet-metrics span{color:var(--muted)}
```

- [ ] **Step 4: Run the checks**

Run: `cd incus-control && node --test test/static.test.js test/fleet-ui.test.js && node --check public/app.js`
Expected: PASS both test files; `node --check` prints nothing. Then the full suite `node --test` — expect all pass.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/static.test.js incus-control/test/fleet-ui.test.js
git commit -m "feat(incus-control): Fleet Overview top-level view"
```

---

### Task 4: Docs — CHANGELOG, ROADMAP, version bump

**Files:**
- Modify: `incus-control/CHANGELOG.md`
- Modify: `incus-control/ROADMAP.md`
- Modify: `incus-control/package.json`

- [ ] **Step 1: CHANGELOG entry**

In `incus-control/CHANGELOG.md`, add as the new top block:
```markdown
## v0.2.0-alpha.27 — Multi-Server (Fleet) Overview

- Added a top-level Fleet Overview showing every registered server's health and confidence side by side, with aggregate totals.
- Added `GET /api/overview`, which fans out over the registry with per-server failure isolation (one unreachable server never blocks the others).
- Extracted the shared per-server confidence evaluation used by the overview and the confidence endpoint. Third Milestone 3 (Infrastructure Management) sub-project.

```

- [ ] **Step 2: ROADMAP note**

In `incus-control/ROADMAP.md`, under `## Milestone 3 — Infrastructure Management (v0.4)`, replace `- Multi-server overview and health` with:
```markdown
- Multi-server overview and health — ✅ Delivered (v0.2.0-alpha.27)
```

- [ ] **Step 3: Version bump**

In `incus-control/package.json`, change `"version": "0.2.0-alpha.26"` to `"version": "0.2.0-alpha.27"`.

- [ ] **Step 4: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS — all tests.

- [ ] **Step 5: Commit**

```bash
git add incus-control/CHANGELOG.md incus-control/ROADMAP.md incus-control/package.json
git commit -m "docs(incus-control): fleet overview changelog + roadmap + version bump"
```

---

## Delivery (after all tasks merge to main)

Runtime change — build/push a new image and bump the manifest, same GitOps path as `:v34`:

```bash
podman build -t 192.168.1.156:5000/incus-control:v35 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v35
# then bump k8s/incus-control/deployment.yaml :v34 -> :v35 and push main; ArgoCD rolls it out
```

Separate, user-gated step — do not build/deploy without confirmation.
