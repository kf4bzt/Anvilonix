# Mobile Instance Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Below the existing 680px mobile breakpoint, replace the dashboard's 11-column instance table with a stacked card-per-instance view — the table is unusable on a phone; a card view isn't. Desktop is untouched.

**Architecture:** A new `#instances-cards` container sits alongside the existing `.instances-table-wrap`, hidden by default; a CSS media query at the app's existing 680px breakpoint swaps which one is visible (table hidden / cards shown below 680px, and vice versa above it). `renderInstances()` (the existing function that filters/sorts/searches `currentInstances`) gains one more call, `renderInstanceCards(filtered)`, using the SAME filtered/sorted list the table already builds — so search, status filter, category filter, and sort all work identically in both views with zero duplicated filtering logic. Each card is built by a new `instanceCard(inst)` function that reuses the existing pill/metric-rendering helpers (`applyStatusPill`, `applyConfidencePill`, `cpuMetricEl`, `memMetricEl`) verbatim, plus the exact same `toggleRowMenu(inst, anchorBtn)` actions menu the table row already uses — `toggleRowMenu`'s one table-specific line (`anchorBtn.closest('td')`) is generalized to `anchorBtn.parentElement`, which is behavior-identical for the existing table case (the button's parent IS the `<td>` there) and now also works for a card's non-`<td>` button wrapper.

**Tech Stack:** Vanilla DOM JS (`public/app.js`, classic script, no build step); CSS (`public/styles.css`). No backend changes, no new dependencies, no build step.

## Global Constraints

- Desktop (≥680px) behavior and markup must be pixel-identical to today — this plan only adds a parallel mobile view, never removes or restructures the existing table.
- The card view must reuse existing helper functions and the existing `toggleRowMenu` actions menu verbatim — no duplicated pill/metric/menu logic.
- Cards show: icon, name, host, status pill, confidence pill, CPU bar, memory bar, and the actions menu. IP address, image, and exact created timestamp are deliberately omitted from the card (still reachable via the drawer, one tap away) — this was an explicit scope decision, not an oversight.
- Card view uses a full rebuild on every `renderInstances()` call (no in-place reconciliation like the table has) — acceptable since it's mobile-only and typical instance-list sizes are small; this plan does not attempt to replicate the table's reconciliation complexity for cards.
- Bulk-select checkboxes are present per-card (wired to the same `selectedInstances` Set and `updateBulkBar()` the table already uses) but there is no mobile equivalent of the table's "select all" header checkbox — a deliberate, accepted scope limitation, not a gap to fix in this plan.
- No new dependencies, no build step.

---

### Task 1: Mobile instance cards

**Files:**
- Modify: `public/index.html` (`#instances-cards` container)
- Modify: `public/app.js` (`toggleRowMenu` generalization, new `instanceCard`/`renderInstanceCards`, `renderInstances`/`loadInstances` wiring)
- Modify: `public/styles.css` (card styles + breakpoint)
- Test: `test/static.test.js`, new `test/instance-cards-mobile-ui.test.js`

**Interfaces:**
- Produces: `function instanceCard(inst)` → a `<div class="instance-card">` element (mirrors `instanceRow`'s structure using divs instead of `<tr>`/`<td>`). `function renderInstanceCards(filtered)` → rebuilds `#instances-cards`'s children from the given filtered/sorted instance array, called once per `renderInstances()` invocation with the same `filtered` array the table logic already computes.

- [ ] **Step 1: Add the failing static assertions**

In `test/static.test.js`, add to the existing shell test:

```javascript
  assert.match(res.text, /id="instances-cards"/);
```

Create `test/instance-cards-mobile-ui.test.js`:

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('instances-cards container exists as a sibling of the table wrap', () => {
  assert.match(html, /id="instances-cards"/);
});

test('renderInstanceCards and instanceCard exist and are wired into renderInstances', () => {
  assert.match(js, /function instanceCard\(inst\)/);
  assert.match(js, /function renderInstanceCards\(filtered\)/);
  assert.match(js, /renderInstanceCards\(filtered\)/);
});

test('instanceCard reuses the existing pill/metric helpers rather than duplicating them', () => {
  const start = js.indexOf('function instanceCard(inst)');
  const end = js.indexOf('\n}\n', start) + 3;
  const body = js.slice(start, end);
  assert.match(body, /applyStatusPill/);
  assert.match(body, /applyConfidencePill/);
  assert.match(body, /cpuMetricEl/);
  assert.match(body, /memMetricEl/);
  assert.match(body, /toggleRowMenu/);
});

test('toggleRowMenu anchors the menu generically (works for both a table cell and a card), not td-specific', () => {
  assert.doesNotMatch(js, /anchorBtn\.closest\('td'\)/);
  assert.match(js, /anchorBtn\.parentElement\.append\(menu\)/);
});

test('the table and card views are swapped by a CSS breakpoint at the app\'s existing 680px mobile width', () => {
  assert.match(css, /@media\(max-width:680px\)\{[^}]*\.instances-table-wrap\{display:none\}/);
  assert.match(css, /#instances-cards\{display:block\}/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/static.test.js test/instance-cards-mobile-ui.test.js`
Expected: FAIL — none of this exists yet.

- [ ] **Step 3: Add the container markup**

In `public/index.html`, find:

```html
        <div class="instances-table-wrap">
          <table id="instances-table">
            <thead>
              <tr>
                <th class="check-col"><input type="checkbox" id="select-all-instances" aria-label="Select all instances" /></th><th>Name</th><th>Type</th><th>Status</th><th>Recovery</th><th>Confidence</th><th>IP Address</th><th>Image</th><th>Created</th><th>CPU</th><th>Memory</th><th></th>
              </tr>
            </thead>
            <tbody id="instances-tbody"></tbody>
          </table>
        </div>
        <p id="empty" class="hidden empty-state"></p>
```

Replace with (adding `#instances-cards` between the table wrap and the empty-state paragraph):

```html
        <div class="instances-table-wrap">
          <table id="instances-table">
            <thead>
              <tr>
                <th class="check-col"><input type="checkbox" id="select-all-instances" aria-label="Select all instances" /></th><th>Name</th><th>Type</th><th>Status</th><th>Recovery</th><th>Confidence</th><th>IP Address</th><th>Image</th><th>Created</th><th>CPU</th><th>Memory</th><th></th>
              </tr>
            </thead>
            <tbody id="instances-tbody"></tbody>
          </table>
        </div>
        <div id="instances-cards"></div>
        <p id="empty" class="hidden empty-state"></p>
```

- [ ] **Step 4: Generalize `toggleRowMenu`'s anchor**

In `public/app.js`'s `toggleRowMenu` function, find:

```javascript
  anchorBtn.closest('td').append(menu);
```

Replace with:

```javascript
  anchorBtn.parentElement.append(menu);
```

(Behavior-identical for the existing table case — `menuBtn`'s parent IS the `<td class="actions-cell">` it was appended into, with no deeper nesting between them. `.actions-cell{position:relative}` already exists in `styles.css` and anchors the menu's `position:absolute` — Step 6 below reuses this same class name on the card's button wrapper so no new CSS rule is needed for positioning.)

- [ ] **Step 5: Add `instanceCard` and `renderInstanceCards`**

In `public/app.js`, immediately after the closing `}` of `function instanceRow(inst) { ... }` (search for `function instanceRow(inst)`, insert after its matching closing brace, before `function cpuMetricEl(inst) {`), add:

```javascript
function instanceCard(inst) {
  const card = document.createElement('div');
  card.className = 'instance-card';
  card.dataset.instanceName = inst.name;
  const current = () => currentInstances.find((i) => i.name === inst.name) || inst;

  const head = document.createElement('div'); head.className = 'instance-card-head';
  const cb = document.createElement('input');
  cb.type = 'checkbox'; cb.className = 'row-check';
  cb.checked = selectedInstances.has(inst.name);
  cb.setAttribute('aria-label', `Select ${inst.name}`);
  cb.addEventListener('click', (e) => e.stopPropagation());
  cb.addEventListener('change', () => { if (cb.checked) selectedInstances.add(inst.name); else selectedInstances.delete(inst.name); updateBulkBar(); });

  const icon = document.createElement('div'); icon.className = `inst-icon cat-${inst.category}`;
  icon.textContent = inst.category === 'vm' ? 'VM' : inst.category === 'oci' ? 'OC' : 'CT';

  const nameBox = document.createElement('div'); nameBox.className = 'instance-card-name';
  const nm = document.createElement('span'); nm.className = 'inst-name'; nm.textContent = inst.name;
  const host = document.createElement('span'); host.className = 'inst-host'; host.textContent = inst.host || '';
  nameBox.append(nm, host);

  const actionsWrap = document.createElement('div'); actionsWrap.className = 'actions-cell';
  const menuBtn = document.createElement('button');
  menuBtn.type = 'button'; menuBtn.className = 'row-menu-btn op-only'; menuBtn.textContent = '⋮'; menuBtn.title = 'Actions';
  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleRowMenu(current(), menuBtn); });
  actionsWrap.append(menuBtn);

  head.append(cb, icon, nameBox, actionsWrap);

  const pillsRow = document.createElement('div'); pillsRow.className = 'instance-card-pills';
  const statusPill = document.createElement('span'); applyStatusPill(statusPill, inst);
  const confidencePill = document.createElement('button'); confidencePill.type = 'button';
  applyConfidencePill(confidencePill, inst);
  confidencePill.addEventListener('click', (event) => { event.stopPropagation(); openInstanceDrawer(current()); });
  pillsRow.append(statusPill, confidencePill);

  const metricsRow = document.createElement('div'); metricsRow.className = 'instance-card-metrics';
  const cpuWrap = document.createElement('div'); cpuWrap.className = 'metric-cell'; cpuWrap.append(cpuMetricEl(inst));
  const memWrap = document.createElement('div'); memWrap.className = 'metric-cell'; memWrap.append(memMetricEl(inst));
  metricsRow.append(cpuWrap, memWrap);

  card.append(head, pillsRow, metricsRow);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `Open details for ${inst.name}`);
  card.addEventListener('click', (e) => { if (!e.target.closest('button')) openInstanceDrawer(current()); });
  card.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('button') && e.target.tagName !== 'INPUT') { e.preventDefault(); openInstanceDrawer(current()); }
  });
  return card;
}

function renderInstanceCards(filtered) {
  const container = $('#instances-cards');
  if (!container) return;
  container.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement('p'); empty.className = 'muted'; empty.style.textAlign = 'center'; empty.style.padding = '28px';
    empty.textContent = currentInstances.length === 0 ? 'No instances on this server yet.' : 'No matching instances.';
    container.append(empty);
    return;
  }
  for (const inst of filtered) container.append(instanceCard(inst));
}
```

- [ ] **Step 6: Wire `renderInstanceCards` into `renderInstances` and the visibility toggles**

In `public/app.js`'s `renderInstances()` function, find the line `$('#instance-result-count').textContent = \`${filtered.length} shown\`;` and add a call immediately after it:

```javascript
  $('#instance-result-count').textContent = `${filtered.length} shown`;
  renderInstanceCards(filtered);
```

Then find each of these three existing lines (search for `.instances-table-wrap` — there are three occurrences) and add a sibling line immediately after each one, so `#instances-cards` gets the exact same hide/show treatment as the table wrap at each of the three call sites (no-server-selected in `loadInstances`, the catch block in `loadInstances`, and the `fullView` check in `renderInstances`):

1. `loadInstances()`, no-server-selected path:
```javascript
    $('.instances-table-wrap')?.classList.add('hidden');
    $('#instances-cards')?.classList.add('hidden');
```

2. `loadInstances()`, catch block:
```javascript
    $('.instances-table-wrap')?.classList.add('hidden');
    $('#instances-cards')?.classList.add('hidden');
```

3. `renderInstances()`, fullView check:
```javascript
  if (!fullView) $('.instances-table-wrap')?.classList.remove('hidden');
  if (!fullView) $('#instances-cards')?.classList.remove('hidden');
```

Do NOT modify the existing `.instances-table-wrap` lines themselves — only add the new sibling line after each, so `test/cluster-banner-grid.test.js`'s existing exact-string assertion on the `fullView` line stays untouched and passing.

- [ ] **Step 7: Add CSS**

In `public/styles.css`, add near the existing `.fleet-card`/`.cluster-card` rules (for proximity to visually related card patterns):

```css
#instances-cards{display:none}
.instance-card{padding:14px;border:1px solid var(--edge);border-radius:14px;background:#0d1829;cursor:pointer;margin-bottom:10px}
.instance-card:focus-visible{box-shadow:0 0 0 2px var(--primary)}
.instance-card-head{display:flex;align-items:center;gap:10px}
.instance-card-name{flex:1;min-width:0;display:grid;gap:2px}
.instance-card-pills{display:flex;gap:8px;margin-top:10px}
.instance-card-metrics{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}
```

This file has several separate `@media(max-width:680px){...}` blocks already (CSS allows this — browsers merge them, no functional difference from a single block). Rather than picking one of the existing ones to edit into, add a new standalone block right after the CSS you just added in this step:

```css
@media(max-width:680px){.instances-table-wrap{display:none}#instances-cards{display:block}}
```

- [ ] **Step 8: Run tests to verify they pass**

Run: `cd incus-control && node --test test/static.test.js test/instance-cards-mobile-ui.test.js test/cluster-banner-grid.test.js`
Expected: PASS, all green — in particular confirm `test/cluster-banner-grid.test.js`'s pre-existing exact-string assertion on the `fullView` line still passes unmodified.

- [ ] **Step 9: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 10: Commit**

```bash
cd incus-control && git add public/index.html public/app.js public/styles.css test/static.test.js test/instance-cards-mobile-ui.test.js
git commit -m "feat(incus-control): add mobile card view for the instance list below 680px"
```

---

### Task 2: Deploy and verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`'s image tag, push `main`, ArgoCD hard-refresh (`kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite`), poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (create via `lib/userStore.js` through `kubectl exec`; delete when done), via `curl` against the real deployment (no browser automation available in this environment — same limitation as every prior frontend feature this project has shipped):

1. Confirm `GET /` serves `id="instances-cards"`.
2. Confirm `GET /app.js` serves `instanceCard`/`renderInstanceCards` and the generalized `anchorBtn.parentElement.append(menu)` line.
3. Confirm `GET /styles.css` serves the `.instances-table-wrap{display:none}#instances-cards{display:block}` rule inside the 680px media block.
4. This is markup/logic-presence verification only — actual responsive rendering on a real phone-width viewport must be confirmed by the user directly (no browser automation tool exists in this environment to drive a real viewport resize and screenshot).
5. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: added a mobile card view for the instance list on `:vNN`, replacing the unusable 11-column table below the existing 680px breakpoint. Fully reuses existing pill/metric helpers and the exact same `toggleRowMenu` actions menu (generalized its one table-specific line from `.closest('td')` to `.parentElement`, behavior-identical for the existing table). Desktop is untouched. Record what the live verification in Step 3 actually found, and explicitly flag that real responsive-viewport rendering still needs the user's own phone/browser to confirm, same limitation as every prior frontend feature.
