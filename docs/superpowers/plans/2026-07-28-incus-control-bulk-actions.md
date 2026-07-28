# Bulk Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add multi-select + a bulk action bar (Start/Stop/Restart/Snapshot/Delete) to the instances table, applying actions across the selection by looping existing endpoints with per-item result reporting.

**Architecture:** Frontend-only. A leading checkbox column + a `selectedInstances` Set drive a `#bulk-bar`; destructive actions confirm (Delete needs a typed count); `applyBulk` loops the existing per-instance endpoints directly and reports a summary. No backend changes.

**Tech Stack:** vanilla browser JS (no build step), `node --test` (string-assertion UI tests), `node --check`.

## Global Constraints

- Frontend-only; no new routes; bulk mutations reuse the existing operator-gated endpoints.
- The bulk bar is `op-only` (CSS-gated for non-operators); the API enforces role regardless.
- Every value interpolated into `innerHTML` wrapped in `escapeHtml()`; confirm-list uses `textContent` (XSS).
- `applyBulk` calls endpoints DIRECTLY (not `act()`/`del()`, which toast + reload per call): collect `{name, ok, error}` per item, then ONE summary toast + ONE `loadInstances()`.
- The leading checkbox column shifts `updateInstanceRow` positional indices +1 and the empty-state `colSpan` 11→12. `node --check public/app.js` must stay clean and the full suite green.
- `public/app.js` is a classic script (not importable by node --test); bulk logic is covered by markup/wiring string-assertion tests + review.

---

### Task 1: Selection plumbing (checkbox column, reconciler shift, bulk bar shell)

**Files:**
- Modify: `incus-control/public/index.html` (thead checkbox `<th>`, `#bulk-bar` markup)
- Modify: `incus-control/public/app.js` (`selectedInstances`, checkbox in `instanceRow`, `updateInstanceRow` index shift, empty `colSpan`, `updateBulkBar`, select-all + clear wiring)
- Modify: `incus-control/test/static.test.js`
- Test: `incus-control/test/bulk-select-ui.test.js`

**Interfaces:**
- Produces: `selectedInstances` (Set), `updateBulkBar()`; DOM `select-all-instances`, `.row-check`, `#bulk-bar`, `#bulk-count`, `#bulk-clear`, `[data-bulk]` buttons.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/static.test.js` (before the closing `});`):
```js
  assert.match(res.text, /id="bulk-bar"/);
  assert.match(res.text, /id="select-all-instances"/);
```

Create `incus-control/test/bulk-select-ui.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('bulk selection is wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="select-all-instances"/);
  assert.match(html, /id="bulk-bar"[^>]*op-only/);
  assert.match(html, /data-bulk="start"/);
  assert.match(html, /data-bulk="delete"/);
  assert.match(js, /const selectedInstances = new Set\(\)/);
  assert.match(js, /function updateBulkBar\(/);
  assert.match(js, /class="row-check"|className = 'row-check'/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/static.test.js test/bulk-select-ui.test.js`
Expected: FAIL — ids/functions absent.

- [ ] **Step 3a: thead + bulk bar markup (index.html)**

In `incus-control/public/index.html`, change the instances-table header row (line ~232) — prepend a checkbox `<th>`:
```html
                <th class="check-col"><input type="checkbox" id="select-all-instances" aria-label="Select all instances" /></th><th>Name</th><th>Type</th><th>Status</th><th>Recovery</th><th>Confidence</th><th>IP Address</th><th>Image</th><th>Created</th><th>CPU</th><th>Memory</th><th></th>
```
And add the bulk bar immediately after the `<div class="toolbar-meta">…</div>` block (before `<div class="instances-table-wrap">`):
```html
        <div id="bulk-bar" class="bulk-bar op-only hidden" role="toolbar" aria-label="Bulk actions">
          <span id="bulk-count">0 selected</span>
          <button type="button" data-bulk="start">▶ Start</button>
          <button type="button" data-bulk="stop">■ Stop</button>
          <button type="button" data-bulk="restart">↻ Restart</button>
          <button type="button" data-bulk="snapshot">◆ Snapshot</button>
          <button type="button" class="danger" data-bulk="delete">🗑 Delete</button>
          <button type="button" id="bulk-clear" class="ghost">Clear</button>
        </div>
```

- [ ] **Step 3b: selection Set + updateBulkBar (app.js)**

In `incus-control/public/app.js`, near the other module-scope state (e.g. next to `let currentInstances`), add:
```js
const selectedInstances = new Set();
function updateBulkBar() {
  const bar = $('#bulk-bar'); if (!bar) return;
  const n = selectedInstances.size;
  bar.classList.toggle('hidden', n === 0);
  const count = $('#bulk-count'); if (count) count.textContent = `${n} selected`;
}
```

- [ ] **Step 3c: checkbox cell in `instanceRow`**

In `incus-control/public/app.js` `instanceRow`, add the checkbox cell right after `const current = …;` (before `const nameTd`):
```js
  const checkTd = document.createElement('td');
  checkTd.className = 'check-col';
  const cb = document.createElement('input');
  cb.type = 'checkbox'; cb.className = 'row-check';
  cb.checked = selectedInstances.has(inst.name);
  cb.setAttribute('aria-label', `Select ${inst.name}`);
  cb.addEventListener('click', (e) => e.stopPropagation());
  cb.addEventListener('change', () => { if (cb.checked) selectedInstances.add(inst.name); else selectedInstances.delete(inst.name); updateBulkBar(); });
  checkTd.append(cb);
```
And change the `tr.append(...)` line to prepend `checkTd`:
```js
  tr.append(checkTd, nameTd, typeTd, statusTd, recoveryTd, confidenceTd, ipTd, imgTd, createdTd, cpuTd, memTd, actTd);
```

- [ ] **Step 3d: shift `updateInstanceRow` indices +1 (full replacement)**

In `incus-control/public/app.js`, replace the entire `updateInstanceRow` function with:
```js
function updateInstanceRow(tr, inst) {
  const tds = tr.children;
  const cb = tds[0].querySelector('input'); if (cb) cb.checked = selectedInstances.has(inst.name);
  const hostEl = tds[1].querySelector('.inst-host'); if (hostEl) hostEl.textContent = inst.host || '';
  const pill = tds[3].firstElementChild; if (pill) applyStatusPill(pill, inst);
  const shield = tds[4].firstElementChild; if (shield) applyRecoveryShield(shield, inst);
  const confidencePill = tds[5].firstElementChild; if (confidencePill) applyConfidencePill(confidencePill, inst);
  tds[6].textContent = inst.ipv4 || '—';
  tds[7].textContent = inst.image || '—'; tds[7].title = inst.image || '';
  tds[9].replaceChildren(cpuMetricEl(inst));
  tds[10].replaceChildren(memMetricEl(inst));
}
```
(Cell order is now: 0 check · 1 name · 2 type · 3 status · 4 recovery · 5 confidence · 6 ip · 7 image · 8 created · 9 cpu · 10 mem · 11 actions.)

- [ ] **Step 3e: empty-state colSpan 11→12**

In `incus-control/public/app.js` `renderInstances`, change the empty-state cell:
```js
    td.colSpan = 12; td.className = 'muted'; td.style.textAlign = 'center'; td.style.padding = '28px';
```

- [ ] **Step 3f: select-all + clear wiring**

In `incus-control/public/app.js`, near the other top-level listeners, add:
```js
$('#select-all-instances')?.addEventListener('change', (e) => {
  const on = e.target.checked;
  document.querySelectorAll('#instances-tbody tr[data-instance-name]').forEach((tr) => {
    const name = tr.dataset.instanceName; const box = tr.querySelector('.row-check');
    if (box) box.checked = on;
    if (on) selectedInstances.add(name); else selectedInstances.delete(name);
  });
  updateBulkBar();
});
$('#bulk-clear')?.addEventListener('click', () => {
  selectedInstances.clear();
  document.querySelectorAll('#instances-tbody .row-check').forEach((box) => { box.checked = false; });
  const sa = $('#select-all-instances'); if (sa) sa.checked = false;
  updateBulkBar();
});
```

- [ ] **Step 4: Run the checks**

Run: `cd incus-control && node --test test/static.test.js test/bulk-select-ui.test.js && node --check public/app.js`
Expected: PASS both; `node --check` clean. Then full suite `node --test` — expect all pass (the reconciler still renders/updates correctly with the shifted indices).

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/static.test.js incus-control/test/bulk-select-ui.test.js
git commit -m "feat(incus-control): instance multi-select + bulk bar shell"
```

---

### Task 2: Bulk apply — actions, confirm dialog, results

**Files:**
- Modify: `incus-control/public/index.html` (`#bulk-confirm-dialog`)
- Modify: `incus-control/public/app.js` (`runBulk`, `applyBulk`, `summarizeBulkResults`, `openBulkConfirm`, button wiring)
- Modify: `incus-control/public/styles.css` (bulk bar + checkbox cell)
- Test: `incus-control/test/bulk-actions-ui.test.js`

**Interfaces:**
- Consumes: Task 1's `selectedInstances`, `updateBulkBar`, the `[data-bulk]` buttons; existing `api`, `toast`, `logEvent`, `loadInstances`, `currentServer`, `$`.
- Produces: `runBulk(action)`, `applyBulk(action, names)`, `summarizeBulkResults(results)`, `openBulkConfirm(action, names)`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/bulk-actions-ui.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('bulk actions + confirm are wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="bulk-confirm-dialog"/);
  assert.match(html, /id="bulk-confirm-input"/);
  assert.match(js, /function runBulk\(/);
  assert.match(js, /function applyBulk\(/);
  assert.match(js, /function summarizeBulkResults\(/);
  assert.match(js, /function openBulkConfirm\(/);
  assert.match(js, /data-bulk\]/); // buttons wired to runBulk
  assert.match(js, /\/snapshots`, \{ name: bulkName \}/); // bulk snapshot
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/bulk-actions-ui.test.js`
Expected: FAIL — functions/markup absent.

- [ ] **Step 3a: confirm dialog markup (index.html)**

Add near the other `<dialog>` elements in `incus-control/public/index.html`:
```html
    <dialog id="bulk-confirm-dialog">
      <h2 id="bulk-confirm-title">Confirm</h2>
      <p id="bulk-confirm-msg" class="muted"></p>
      <ul id="bulk-confirm-list" class="bulk-confirm-list"></ul>
      <label id="bulk-confirm-type-row" class="hidden">Type <strong id="bulk-confirm-count"></strong> to confirm: <input id="bulk-confirm-input" autocomplete="off" /></label>
      <div class="snap-row"><button type="button" id="bulk-confirm-cancel">Cancel</button><button type="button" id="bulk-confirm-go" class="danger">Confirm</button></div>
    </dialog>
```

- [ ] **Step 3b: functions (app.js)**

Add to `incus-control/public/app.js` (near `updateBulkBar`):
```js
function summarizeBulkResults(results) {
  const ok = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  let message = `${ok} succeeded`;
  if (failed.length) message += ` · ${failed.length} failed: ${failed.map((r) => r.name).join(', ')}`;
  return { ok, failed: failed.length, message };
}

async function applyBulk(action, names) {
  const bulkName = `bulk-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  const results = [];
  for (const name of names) {
    try {
      if (action === 'delete') await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}`);
      else if (action === 'snapshot') await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/snapshots`, { name: bulkName });
      else await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/action`, { action });
      results.push({ name, ok: true });
    } catch (e) {
      results.push({ name, ok: false, error: e.message });
      logEvent(`Bulk ${action} failed for ${name}: ${e.message}`, 'error');
    }
  }
  const summary = summarizeBulkResults(results);
  toast(summary.message, summary.failed ? 'error' : 'success', 'Bulk action');
  logEvent(`Bulk ${action}: ${summary.message}`, summary.failed ? 'error' : 'success');
  selectedInstances.clear();
  await loadInstances();
  updateBulkBar();
}

function openBulkConfirm(action, names) {
  const verb = action === 'delete' ? 'Delete' : action === 'stop' ? 'Stop' : 'Restart';
  $('#bulk-confirm-title').textContent = `${verb} ${names.length} instance${names.length === 1 ? '' : 's'}?`;
  $('#bulk-confirm-msg').textContent = action === 'delete' ? 'This is irreversible.' : '';
  const list = $('#bulk-confirm-list'); list.innerHTML = '';
  names.forEach((n) => { const li = document.createElement('li'); li.textContent = n; list.append(li); });
  const needsType = action === 'delete';
  $('#bulk-confirm-type-row').classList.toggle('hidden', !needsType);
  $('#bulk-confirm-count').textContent = String(names.length);
  const input = $('#bulk-confirm-input'); const go = $('#bulk-confirm-go');
  input.value = ''; go.textContent = verb; go.disabled = needsType;
  input.oninput = () => { go.disabled = input.value.trim() !== String(names.length); };
  go.onclick = () => { $('#bulk-confirm-dialog').close(); applyBulk(action, names); };
  $('#bulk-confirm-cancel').onclick = () => $('#bulk-confirm-dialog').close();
  $('#bulk-confirm-dialog').showModal();
}

function runBulk(action) {
  const names = [...selectedInstances];
  if (!names.length) return;
  if (action === 'start' || action === 'snapshot') applyBulk(action, names);
  else openBulkConfirm(action, names);
}
```

- [ ] **Step 3c: wire the bulk buttons (app.js)**

Near the `#bulk-clear` listener from Task 1, add:
```js
document.querySelectorAll('#bulk-bar [data-bulk]').forEach((b) => b.addEventListener('click', () => runBulk(b.dataset.bulk)));
```

- [ ] **Step 3d: CSS (styles.css)**

Append to `incus-control/public/styles.css`:
```css
.check-col{width:34px;text-align:center}
.bulk-bar{display:flex;align-items:center;gap:10px;padding:10px 14px;margin:8px 0;border:1px solid var(--edge);border-radius:12px;background:#0d1829}
.bulk-bar #bulk-count{color:var(--muted);font-size:13px;margin-right:6px}
.bulk-bar button{padding:6px 12px}
.bulk-bar #bulk-clear{margin-left:auto}
.bulk-confirm-list{max-height:200px;overflow:auto;margin:8px 0;padding-left:20px}
```

- [ ] **Step 4: Run the checks**

Run: `cd incus-control && node --test test/bulk-actions-ui.test.js && node --check public/app.js`
Expected: PASS; `node --check` clean. Then full suite `node --test` — expect all pass.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/bulk-actions-ui.test.js
git commit -m "feat(incus-control): bulk apply, confirm dialog, and result summary"
```

---

### Task 3: Docs — CHANGELOG, ROADMAP, version bump

**Files:**
- Modify: `incus-control/CHANGELOG.md`
- Modify: `incus-control/ROADMAP.md`
- Modify: `incus-control/package.json`

- [ ] **Step 1: CHANGELOG entry**

In `incus-control/CHANGELOG.md`, add as the new top block:
```markdown
## v0.2.0-alpha.28 — Bulk Actions

- Added multi-select (per-row checkboxes + select-all) to the instances table and a bulk action bar: Start, Stop, Restart, Snapshot, and Delete across the selection.
- Stop/Restart/Delete confirm with the affected instance names; Delete requires typing the count. Each run reports a per-item result summary (N succeeded, M failed).
- Completes Roadmap Milestone 3 (Infrastructure Management).
```

- [ ] **Step 2: ROADMAP note**

In `incus-control/ROADMAP.md`, under `## Milestone 3 — Infrastructure Management (v0.4)`, replace `- Bulk actions` with:
```markdown
- Bulk actions — ✅ Delivered (v0.2.0-alpha.28)
```
And change the Milestone 3 heading to mark it delivered:
```markdown
## Milestone 3 — Infrastructure Management (v0.4) — ✅ Delivered
```

- [ ] **Step 3: Version bump**

In `incus-control/package.json`, change `"version": "0.2.0-alpha.27"` to `"version": "0.2.0-alpha.28"`.

- [ ] **Step 4: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS — all tests.

- [ ] **Step 5: Commit**

```bash
git add incus-control/CHANGELOG.md incus-control/ROADMAP.md incus-control/package.json
git commit -m "docs(incus-control): bulk actions changelog + Milestone 3 delivered + version bump"
```

---

## Delivery (after all tasks merge to main)

Runtime change — build/push a new image and bump the manifest, same GitOps path as `:v35`:

```bash
podman build -t 192.168.1.156:5000/incus-control:v36 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v36
# then bump k8s/incus-control/deployment.yaml :v35 -> :v36 and push main; ArgoCD rolls it out
```

Separate, user-gated step — do not build/deploy without confirmation. This completes Milestone 3.
