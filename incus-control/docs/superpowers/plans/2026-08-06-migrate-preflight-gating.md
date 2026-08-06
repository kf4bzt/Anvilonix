# Migrate Pre-Flight Gating Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Disable the live-migration "Move" button when the current server's Ceph cluster (if configured) isn't fully healthy, based on `GET /api/servers/:serverId/ceph/health`.

**Architecture:** A new pure function `cephMigrationBlock(health)` lives in a standalone ES module, `public/cephMigrationBlock.js` — not inline in `public/app.js` — specifically so it can be unit-tested directly in Node without a DOM. `public/app.js` gains its first-ever `import` statement to consume it. `openMove(name)` (the function that opens the move/migrate dialog) becomes `async`, fetches Ceph health for the current server on every open, and disables `#move-go` with an explanatory message in `#move-msg` when blocked. No backend changes.

**Tech Stack:** Node.js/Express (ESM, no build step) for tests; vanilla DOM JS (ESM, `type="module"`) in `public/app.js`, now importing from a sibling module for the first time in this codebase.

## Global Constraints

- Gates live migration only — snapshot creation is unaffected.
- No true time-based "flapping" detection — "any OSD currently down or not-in" is the accepted proxy, documented as such in code.
- Block rule (exact, from the spec): health fetch itself fails → block; `configured: false` → never blocks; `reachable: false` → block; `overallStatus !== 'HEALTH_OK'` → block; `osds.up < osds.total` or `osds.in < osds.total` → block; otherwise allowed.
- Health is fetched fresh every time `#move-dialog` opens — no new polling loop, no caching across opens.
- UI-only enforcement — `POST /api/servers/:id/instances/:name/move` is unchanged in this plan.
- No new dependencies; no build step.

---

### Task 1: `cephMigrationBlock` pure function

**Files:**
- Create: `public/cephMigrationBlock.js`
- Test: `test/cephMigrationBlock.test.js`

**Interfaces:**
- Produces: `cephMigrationBlock(health)` — takes the `GET /ceph/health` response shape (`{configured, reachable, overallStatus, osds:{up,in,total}, ...}`) or `null` (health fetch failed), returns `{ blocked: boolean, reason: string }` (`reason` is `''` when `blocked` is `false`). Task 2 imports and calls this from `public/app.js`.

- [ ] **Step 1: Write the failing test**

Create `test/cephMigrationBlock.test.js`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cephMigrationBlock } from '../public/cephMigrationBlock.js';

test('a null health (the fetch itself failed) blocks', () => {
  const result = cephMigrationBlock(null);
  assert.equal(result.blocked, true);
  assert.match(result.reason, /couldn't verify/i);
});

test('configured:false never blocks, regardless of any other field', () => {
  assert.deepEqual(cephMigrationBlock({ configured: false }), { blocked: false, reason: '' });
});

test('reachable:false blocks and surfaces the error', () => {
  const result = cephMigrationBlock({ configured: true, reachable: false, error: 'connect ECONNREFUSED' });
  assert.equal(result.blocked, true);
  assert.match(result.reason, /connect ECONNREFUSED/);
});

test('a non-HEALTH_OK overallStatus blocks even with all OSDs up', () => {
  const result = cephMigrationBlock({
    configured: true, reachable: true, overallStatus: 'HEALTH_WARN',
    osds: { up: 3, in: 3, total: 3 },
  });
  assert.equal(result.blocked, true);
  assert.match(result.reason, /HEALTH_WARN/);
});

test('any OSD down or not-in blocks even when overallStatus is HEALTH_OK', () => {
  const result = cephMigrationBlock({
    configured: true, reachable: true, overallStatus: 'HEALTH_OK',
    osds: { up: 2, in: 3, total: 3 },
  });
  assert.equal(result.blocked, true);
  assert.match(result.reason, /1 of 3/);
});

test('fully healthy (HEALTH_OK, all OSDs up and in) does not block', () => {
  const result = cephMigrationBlock({
    configured: true, reachable: true, overallStatus: 'HEALTH_OK',
    osds: { up: 3, in: 3, total: 3 },
  });
  assert.deepEqual(result, { blocked: false, reason: '' });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/cephMigrationBlock.test.js`
Expected: FAIL — `Cannot find module '../public/cephMigrationBlock.js'`

- [ ] **Step 3: Write the implementation**

Create `public/cephMigrationBlock.js`:

```javascript
// Pure — no DOM dependency, so it's unit-testable in Node directly
// (test/cephMigrationBlock.test.js), despite living alongside the
// DOM-heavy public/app.js that consumes it.
//
// True OSD "flapping" (repeatedly going up/down) can't be detected from a
// single point-in-time health snapshot — "any OSD currently down/not-in"
// is used as the practical proxy instead.
export function cephMigrationBlock(health) {
  if (!health) {
    return { blocked: true, reason: "Couldn't verify Ceph health — migration is disabled until it can be checked." };
  }
  if (!health.configured) {
    return { blocked: false, reason: '' };
  }
  if (!health.reachable) {
    return { blocked: true, reason: `Ceph endpoint is unreachable (${health.error || 'unknown error'}) — migration is disabled until cluster health can be verified.` };
  }
  if (health.overallStatus !== 'HEALTH_OK') {
    return { blocked: true, reason: `Ceph reports ${health.overallStatus} — migration is disabled until the cluster is healthy.` };
  }
  if (health.osds.up < health.osds.total || health.osds.in < health.osds.total) {
    return { blocked: true, reason: `${health.osds.total - health.osds.up} of ${health.osds.total} Ceph OSDs are down — migration is disabled until all OSDs are up.` };
  }
  return { blocked: false, reason: '' };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/cephMigrationBlock.test.js`
Expected: PASS, 6/6 tests

- [ ] **Step 5: Commit**

```bash
cd incus-control && git add public/cephMigrationBlock.js test/cephMigrationBlock.test.js
git commit -m "feat(incus-control): add cephMigrationBlock pure function for migrate pre-flight gating"
```

---

### Task 2: Wire into the Move dialog

**Files:**
- Modify: `public/app.js:1-1` (add the first import statement in this file), `public/app.js:3093-3100` (`openMove`)
- Test: none (no DOM harness exists in this codebase — verified via `node --check` syntax validation, the full existing suite staying green, and manual verification)

**Interfaces:**
- Consumes: `cephMigrationBlock(health)` from `public/cephMigrationBlock.js` (Task 1). `api('GET', path)` (already exists in `public/app.js`, used throughout).

- [ ] **Step 1: Add the import**

`public/app.js` currently begins:

```javascript
const $ = (s) => document.querySelector(s);
```

Add a new first line above it:

```javascript
import { cephMigrationBlock } from './cephMigrationBlock.js';
const $ = (s) => document.querySelector(s);
```

- [ ] **Step 2: Rewrite `openMove`**

The current `openMove` (lines 3093-3100) reads:

```javascript
function openMove(name) {
  const sel = $('#move-target'); sel.innerHTML = '';
  for (const m of clusterMembers) { const o = document.createElement('option'); o.value = m.name; o.textContent = m.name; sel.append(o); }
  $('#move-msg').textContent = `Move ${name} to another member (stopped instances relocate; running attempt live migration).`;
  $('#move-go').onclick = () => doMove(name);
  $('#move-cancel').onclick = () => $('#move-dialog').close();
  $('#move-dialog').showModal();
}
```

Replace with:

```javascript
async function openMove(name) {
  const sel = $('#move-target'); sel.innerHTML = '';
  for (const m of clusterMembers) { const o = document.createElement('option'); o.value = m.name; o.textContent = m.name; sel.append(o); }
  const defaultMsg = `Move ${name} to another member (stopped instances relocate; running attempt live migration).`;
  $('#move-msg').textContent = defaultMsg;
  $('#move-go').disabled = false;
  let health = null;
  try { health = await api('GET', `/api/servers/${currentServer}/ceph/health`); } catch { health = null; }
  const block = cephMigrationBlock(health);
  if (block.blocked) {
    $('#move-go').disabled = true;
    $('#move-msg').textContent = block.reason;
  }
  $('#move-go').onclick = () => doMove(name);
  $('#move-cancel').onclick = () => $('#move-dialog').close();
  $('#move-dialog').showModal();
}
```

- [ ] **Step 3: Confirm the call site still works with `openMove` now returning a Promise**

Run: `grep -n "openMove(" public/app.js`

This shows the sole call site, `item('Move…', () => openMove(inst.name));` in the row-menu builder — it doesn't await the call today, and doesn't need to: the menu item's click handler already just fires the action and lets it resolve asynchronously, matching every other async action in that same menu (`act`, `openProtectedAction`, etc.), none of which are awaited either. No change needed here.

- [ ] **Step 4: Run the full test suite**

Run: `cd incus-control && node --check public/app.js && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Manual verification**

Against a real or fake server with no Ceph configured, open the Move dialog for a clustered instance and confirm it behaves exactly as before (button enabled, default message, one `GET /ceph/health` request visible in the network tab returning `{"configured":false}`). This confirms the no-Ceph passthrough doesn't regress the existing feature.

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add public/app.js
git commit -m "feat(incus-control): disable live migration when Ceph health blocks it"
```

---

### Task 3: Deploy and verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time. Note: `kubeconfig.yaml` no longer exists at the repo root (removed earlier this session) — use the default `~/.kube/config` for `kubectl`/ArgoCD commands, as established in the prior feature's deploy.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API, against the real "Incus Cluster" server (which has no Ceph configured):

1. `GET /` and confirm the served HTML/JS is served correctly (the app still loads — proves the new `import` in `public/app.js` didn't break module loading in a real browser-served context; confirm via `curl` that `/app.js` and `/cephMigrationBlock.js` both return `200` with JavaScript content).
2. `GET /api/servers/:serverId/ceph/health` for the real server — confirm it's still exactly `{"configured":false}` (unchanged from the prior feature, proving this plan made no backend changes).
3. This is the full extent of what can be live-verified without a real Ceph cluster reporting a non-`HEALTH_OK` or OSD-down state — the actual blocking behavior remains unverified until Ceph exists and can be put into a genuinely degraded state to test against. Note this explicitly.
4. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Migrate pre-flight gating shipped on `:vNN` — the live-migration "Move" button now disables itself when the current server's Ceph health (if configured) reports anything other than fully healthy (unreachable, non-`HEALTH_OK` status, or any OSD down/not-in), via a new standalone, unit-tested `public/cephMigrationBlock.js` module — the first ES module import in `public/app.js`. UI-only enforcement; the move API route itself is unchanged. Snapshot creation is not gated (Ceph RBD snapshots are near-instant, don't share migration's hung-task risk). No true flap detection — "any OSD currently down" is the accepted proxy. Flag that the actual blocking behavior remains unverified against a real degraded Ceph cluster, same accepted limitation as the foundation this builds on.
