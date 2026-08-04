# Incus Control — Automation Run History — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface the fleet-wide backup-run history that already exists in the backend (`GET /api/backup-runs`, no role gate, already accepts an optional, unscoped `limit`) in the Operations Center's Activity tab, per the approved design spec.

**Architecture:** UI-only. No backend, no new route, no new store — this closes a UI gap around an endpoint that has been fully functional and fleet-wide-capable since the Backups & Retention epic.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-04-incus-control-automation-run-history-design.md` — read it once before starting.
- **`renderCenterActivity()`** (`public/app.js`) currently has exactly ONE call site: `openCenter(kind)`'s `if (kind !== 'operations') renderCenterActivity();` — called WITHOUT `await` (fire-and-forget), matching the same established pattern already used elsewhere in this file (e.g. `populateCreateOptions()` is also called without `await` from the `#new-instance` handler). Making `renderCenterActivity` `async` requires NO change to its call site — do not add `await` there, and do not restructure `openCenter`.
- `#center-activity`'s current content is a single flat `innerHTML` replacement (the session-activity grid, from `eventsLog`). This task restructures it into two visually distinct sections in the same panel — the existing session-activity grid (unchanged content/logic) followed by a new "Automation runs" section — NOT a merged/interleaved single list, per the spec's explicit scope decision.
- `GET /api/backup-runs?limit=20` returns `{ runs: [...] }` where each run has (per `lib/backupStore.js`'s `recordRun`) at least `{ id, timestamp, serverId, instance, status, startedAt, name, error }` — the exact same shape the existing per-instance `loadBackupRuns()` (`public/app.js`) already consumes. Mirror that function's existing status-styling convention (`r.status === 'failed' ? 'error' : 'muted'` CSS class) and timestamp truncation (`.replace('T', ' ').slice(0, 19)`) for visual consistency — do not invent a different style.
- Server-name resolution: `(servers.find((s) => s.id === r.serverId) || {}).name || r.serverId` — the same expression pattern already used in multiple other places in this file (e.g. the Updates center's daemon-version table).
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: Fleet-wide automation runs in the Operations Center's Activity tab

**Files:**
- Modify: `incus-control/public/app.js` (`renderCenterActivity()`)
- Test: `incus-control/test/automation-run-history-ui.test.js`

**Interfaces:**
- `renderCenterActivity()` becomes `async function renderCenterActivity()`. It first renders the EXISTING session-activity grid synchronously (unchanged logic — `eventsLog.slice(0,8)...`) into `#center-activity`, alongside a placeholder for the new section (`<div id="center-activity-runs">`), then asynchronously fetches `GET /api/backup-runs?limit=20` and fills that placeholder with the rendered run rows (or a graceful "Unable to load"/"No automation runs recorded yet." message).

- [ ] **Step 1: Write the failing test**

```js
// incus-control/test/automation-run-history-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('renderCenterActivity fetches fleet-wide backup runs and renders them with server-name resolution and failed-run styling', () => {
  assert.match(js, /async function renderCenterActivity/);
  assert.match(js, /\/api\/backup-runs\?limit=20/);
  assert.match(js, /id="center-activity-runs"/);
  assert.match(js, /r\.status === 'failed' \? 'error' : 'muted'/);
  assert.match(js, /servers\.find\(\(s\) => s\.id === r\.serverId\)/);
});

test('renderCenterActivity degrades gracefully on fetch failure, without an unhandled rejection', () => {
  assert.match(js, /catch \(e\) \{ \$\('#center-activity-runs'\)\.innerHTML/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/automation-run-history-ui.test.js`
Expected: FAIL — `renderCenterActivity` is currently synchronous and has none of this content.

- [ ] **Step 3: Implement**

Read the CURRENT `renderCenterActivity()` function in `public/app.js` in full first (it's small — confirm it matches the one-liner-plus-innerHTML-assignment shape described in the Global Constraints before editing).

Replace it with:

```js
async function renderCenterActivity() {
  const rows = eventsLog.slice(0,8).map((e) => `<article class="center-card"><strong>${escapeHtml(e.text)}</strong><p>${new Date(e.ts).toLocaleString()}</p></article>`).join('');
  const sessionHtml = `<div class="center-grid">${rows || '<div class="center-empty center-wide">No recent activity in this session.</div>'}</div>`;
  $('#center-activity').innerHTML = `${sessionHtml}<h3>Automation runs</h3><div id="center-activity-runs" class="center-table-wrap"><div class="center-empty">Loading…</div></div>`;
  let runs = [];
  try { ({ runs } = await api('GET', '/api/backup-runs?limit=20')); }
  catch (e) { $('#center-activity-runs').innerHTML = `<div class="center-empty">Unable to load automation runs: ${escapeHtml(e.message)}</div>`; return; }
  const rowsHtml = (runs || []).map((r) => {
    const serverName = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    const cls = r.status === 'failed' ? 'error' : 'muted';
    const ts = (r.startedAt || r.timestamp || '').replace('T', ' ').slice(0, 19);
    return `<div class="snap-row"><span class="${cls}">${escapeHtml(r.status)}</span><small class="muted">${escapeHtml(ts)} — ${escapeHtml(serverName)} / ${escapeHtml(r.instance || '')} ${escapeHtml(r.name || r.error || '')}</small></div>`;
  }).join('');
  $('#center-activity-runs').innerHTML = rowsHtml || '<div class="center-empty">No automation runs recorded yet.</div>';
}
```

Do not change `renderCenterActivity`'s single call site in `openCenter(kind)` — it already calls the function without `await`, which remains correct now that the function is `async`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/automation-run-history-ui.test.js`
Expected: valid syntax; PASS (2 tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/app.js incus-control/test/automation-run-history-ui.test.js
git commit -m "feat(incus-control): fleet-wide automation run history in the Operations Center"
```

---

### Task 2: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build `incus-control:vNN` (next number after whatever is currently live — `:v62` as of the last shipped feature), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Open the panel (hard-reload), open **Operations Center → Activity**, confirm the "Automation runs" section renders (real data if any backup runs have occurred on this cluster since the Backups & Retention epic shipped; "No automation runs recorded yet." otherwise — either is a valid confirmation that the fetch and render path works, since the point is proving no error/blank state). If real run data exists, confirm server names resolve correctly and any failed run is visually flagged.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Automation Run History shipped on `:vNN` — this closes out Milestone 4 entirely (Update Awareness, Deployment Templates + existing-instance extension, Automation Run History all done).
