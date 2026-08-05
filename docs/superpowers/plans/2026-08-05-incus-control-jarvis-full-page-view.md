# Incus Control — Jarvis Full-Page View — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a full-page "Jarvis" view (new side-nav item) that gives the chat more room to work, sharing the exact same conversation as the existing topbar slide-out panel — no new chat implementation, no backend changes.

**Architecture:** The single existing `#jarvis-panel` element is relocated in the DOM between its normal fixed slide-out position and a new full-page `#jarvis-view` container, driven by one new `showJarvisView()` function following this codebase's established `showFleet()`/`showCluster()` pattern, with automatic restoration hooked into the shared `setActiveNav()` function (called by every navigation path in this app) rather than touching every individual `showX()` function.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-05-incus-control-jarvis-full-page-view-design.md` — read it once before starting.
- **No backend changes whatsoever** — this plan touches only `incus-control/public/index.html`, `incus-control/public/app.js`, `incus-control/public/styles.css`, and a new test file.
- **Current exact state, verified by direct reads before writing this plan:**
  - `public/index.html` line 120: `<button id="jarvis-launcher" class="topbar-bell ghost hidden" type="button" title="Jarvis" aria-label="Open Jarvis chat">🧠</button>` (topbar, gated `hidden` by default).
  - `public/index.html` lines 125-126, inside `<main>`: `<section id="fleet-view" class="fleet-view hidden" aria-label="Fleet overview"></section>` then `<section id="cluster-view" class="cluster-view hidden" aria-label="Cluster"></section>` — the new `#jarvis-view` section is added as a third sibling immediately after these two.
  - `public/index.html` lines 349-359: `#jarvis-panel` (an `<aside>`) is currently a direct child of `<body>`, positioned right after the closing `</div></div>` of the `.workspace`/app-shell wrapper, and its next sibling is `<div id="instance-drawer-backdrop" ...>`. This exact parent/next-sibling pair is the panel's "home" position that must be restored when leaving the full-page view.
  - `public/index.html` lines 79-87: the "Operations" nav group contains `#nav-operations` then `#nav-updates`, inside `<div class="nav-group-items">`. The new `#nav-jarvis` button is inserted between them (directly under Operations Center, per the user's literal request), matching the existing buttons' markup style exactly (`<button id="..." class="nav-item" type="button" title="..."><span>...</span>Label</button>`).
  - `public/app.js` line 191 (inside `boot()`, right after `assistantEnabled` is set): `$('#jarvis-launcher').classList.toggle('hidden', !assistantEnabled);` — the new `#nav-jarvis` button's visibility is gated the same way, added on the line immediately after this one.
  - `public/app.js`'s `setActiveNav(id)` (around line 2872, verify exact line at implementation time — this file grows) is currently `function setActiveNav(id) { document.querySelectorAll('.side-nav .nav-item').forEach((el) => el.classList.toggle('active', el.id === id)); }` — this is the ONE function called by every navigation entry point in the app (`showDashboard`, `showFleet`, `showCluster`, `openCenter`, the recovery view, etc. — confirmed by grep, all call `setActiveNav(...)`), making it the correct, single hook point for "restore the panel when leaving the Jarvis view" rather than editing every individual `showX()` function.
  - `public/app.js`'s `showFleet()` (around line 3068) is the reference pattern for `showJarvisView()`: reset `activeCenter = null`, clear `main`'s mode classes, hide all of `main`'s children, un-hide the target section, set the topbar eyebrow/h1 text, call `setActiveNav(...)`, smooth-scroll to top.
  - `public/app.js` lines 4029-4030: `$('#jarvis-launcher')?.addEventListener('click', () => { $('#jarvis-panel').classList.add('open'); $('#jarvis-input')?.focus(); });` and `$('#jarvis-close')?.addEventListener('click', () => $('#jarvis-panel').classList.remove('open'));` — the close handler needs a small branch added (see Task 1) so it navigates to the Dashboard when the panel is currently embedded in the full-page view, instead of toggling the (irrelevant, in that context) `.open` class.
  - `public/styles.css` lines 479-489: the complete current `.jarvis-panel`/`.jarvis-messages`/`.jarvis-msg*`/`.jarvis-input-row` rule set (`.jarvis-panel` uses `position:fixed; ... transform:translateX(100%); transition:transform .2s ease`) — the new `.jarvis-panel.embedded` rule OVERRIDES the positioning/transform properties, added as a new rule immediately after these, not by editing the base `.jarvis-panel` rule (so the slide-out behavior is completely unaffected when `.embedded` isn't present).
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: Full-page Jarvis view — markup, relocation logic, CSS

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/public/styles.css`
- Test: `incus-control/test/jarvis-fullpage-ui.test.js`

**Interfaces:**
- Produces: `showJarvisView()` — new function, called by `$('#nav-jarvis')`'s click listener, following the `showFleet()` pattern exactly (see Global Constraints) plus the panel-relocation steps below.
- Produces: `restoreJarvisPanel()` — new function, called from inside `setActiveNav(id)` whenever the active nav transitions AWAY from `'nav-jarvis'` (i.e., `#nav-jarvis` currently has `.active` and the new `id` is something else). Moves `#jarvis-panel` back to its captured home `{parent, nextSibling}`, removes the `.embedded` class, and restores the launcher icon's visibility (respecting `assistantEnabled`, same condition used everywhere else the launcher is toggled).
- Consumes: nothing new from the backend — this task is 100% frontend, built entirely on the already-shipped `#jarvis-panel`/`jarvisMessages`/`renderJarvisMessages()`/chat-and-action-approval logic, which is not modified.

- [ ] **Step 1: Add the nav button, the view section, and the CSS override**

In `incus-control/public/index.html`, insert a new nav button between `#nav-operations` and `#nav-updates` (inside the same `<div class="nav-group-items">` at lines 83-86):

```html
<button id="nav-jarvis" class="nav-item hidden" type="button" title="Ask Jarvis"><span>🧠</span>Jarvis</button>
```

Insert a new view section as a third sibling immediately after `#cluster-view` (after line 126):

```html
<section id="jarvis-view" class="jarvis-view hidden" aria-label="Jarvis"></section>
```

In `incus-control/public/styles.css`, add immediately after the existing `.jarvis-input-row input{flex:1}` rule (the last line of the current Jarvis rule block, line 489):

```css
.jarvis-panel.embedded{position:static;top:auto;right:auto;height:calc(100vh - 160px);width:100%;max-width:900px;margin:0 auto;transform:none;transition:none;box-shadow:none;border-left:none;border:1px solid var(--edge);border-radius:14px}
.jarvis-view{padding:8px 0}
```

- [ ] **Step 2: Wire the relocation logic in `app.js`**

Read the CURRENT `public/app.js` around `jarvisMessages`/`renderJarvisMessages()` (the module-level state, near the top of the file per the Global Constraints grounding) and around `setActiveNav`/`showFleet`/the `#jarvis-launcher`/`#jarvis-close` listeners (re-verify exact current line numbers — this file has grown across several prior plans in this same project). Add, near the top of the file alongside the other Jarvis module-level state (`let jarvisMessages = [];`):

```js
const jarvisPanelHomeParent = document.getElementById('jarvis-panel')?.parentElement || null;
const jarvisPanelHomeNext = document.getElementById('jarvis-panel')?.nextElementSibling || null;
```

Add `restoreJarvisPanel()` near `renderJarvisMessages()` (or any other reasonable Jarvis-related grouping in the file):

```js
function restoreJarvisPanel() {
  const panel = $('#jarvis-panel');
  if (!panel || !panel.classList.contains('embedded')) return;
  panel.classList.remove('embedded');
  if (jarvisPanelHomeParent) {
    if (jarvisPanelHomeNext && jarvisPanelHomeNext.parentElement === jarvisPanelHomeParent) {
      jarvisPanelHomeParent.insertBefore(panel, jarvisPanelHomeNext);
    } else {
      jarvisPanelHomeParent.appendChild(panel);
    }
  }
  $('#jarvis-launcher')?.classList.toggle('hidden', !assistantEnabled);
}
```

Update `setActiveNav(id)` to call this on transition-away:

```js
function setActiveNav(id) {
  const wasJarvis = document.getElementById('nav-jarvis')?.classList.contains('active');
  document.querySelectorAll('.side-nav .nav-item').forEach((el) => el.classList.toggle('active', el.id === id));
  if (wasJarvis && id !== 'nav-jarvis') restoreJarvisPanel();
}
```

Add `showJarvisView()`, mirroring `showFleet()`'s exact structure:

```js
function showJarvisView() {
  activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#jarvis-view').classList.remove('hidden');
  const panel = $('#jarvis-panel');
  panel.classList.add('embedded', 'open');
  $('#jarvis-view').appendChild(panel);
  $('.topbar .eyebrow').textContent = 'Ask Jarvis';
  $('.topbar h1').textContent = 'Jarvis';
  setActiveNav('nav-jarvis');
  $('#jarvis-launcher')?.classList.add('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  $('#jarvis-input')?.focus();
}
```

(`.open` is added alongside `.embedded` defensively — it has no visual effect once `.embedded` overrides `transform`, but keeps the panel's own internal state consistent in case any other code ever checks `.open` directly.)

Add the nav button's click listener near the other `$('#nav-...')` listeners (e.g. right after the existing `$('#nav-operations')?.addEventListener(...)` line):

```js
$('#nav-jarvis')?.addEventListener('click', () => showJarvisView());
```

Add the nav-button visibility gate right after the existing `$('#jarvis-launcher').classList.toggle('hidden', !assistantEnabled);` line inside `boot()`:

```js
$('#nav-jarvis')?.classList.toggle('hidden', !assistantEnabled);
```

Update the existing `#jarvis-close` listener to navigate to the Dashboard when embedded, instead of toggling `.open` (which has no visible effect while `.embedded` is present):

```js
$('#jarvis-close')?.addEventListener('click', () => {
  const panel = $('#jarvis-panel');
  if (panel?.classList.contains('embedded')) { showDashboard(); return; }
  panel?.classList.remove('open');
});
```

(This REPLACES the existing single-line `$('#jarvis-close')?.addEventListener('click', () => $('#jarvis-panel').classList.remove('open'));` — read the current line first to confirm the exact text being replaced.)

- [ ] **Step 3: Write the UI string-assertion tests**

```js
// incus-control/test/jarvis-fullpage-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('the Jarvis nav button and full-page view section exist in the markup', () => {
  assert.match(html, /id="nav-jarvis"/);
  assert.match(html, /id="jarvis-view"/);
});

test('the nav button starts hidden, gated the same way the launcher already is', () => {
  assert.match(html, /id="nav-jarvis" class="nav-item hidden"/);
  assert.match(js, /nav-jarvis['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled\)/);
});

test('showJarvisView relocates the existing #jarvis-panel into #jarvis-view rather than creating a second chat UI', () => {
  assert.match(js, /function showJarvisView/);
  const fnBody = js.slice(js.indexOf('function showJarvisView'), js.indexOf('function showJarvisView') + 800);
  assert.match(fnBody, /jarvis-view['"]\)\.appendChild\(panel\)/);
  assert.match(fnBody, /classList\.add\('embedded'/);
  // Must not define a second messages array or render function for the full-page view.
  assert.doesNotMatch(js, /jarvisFullPageMessages|renderJarvisFullPage/);
});

test('restoreJarvisPanel is hooked into setActiveNav so leaving the Jarvis view is automatic, not duplicated per-view', () => {
  assert.match(js, /function restoreJarvisPanel/);
  const fnBody = js.slice(js.indexOf('function setActiveNav'), js.indexOf('function setActiveNav') + 400);
  assert.match(fnBody, /restoreJarvisPanel\(\)/);
});

test('the close button navigates to the Dashboard when the panel is embedded, instead of toggling open', () => {
  assert.match(js, /classList\.contains\('embedded'\)\) \{ showDashboard\(\); return; \}/);
});

test('the .embedded CSS override exists and does not modify the base .jarvis-panel slide-out rule', () => {
  assert.match(css, /\.jarvis-panel\.embedded\{/);
  assert.match(css, /\.jarvis-panel\{position:fixed/); // base rule unchanged
});
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/jarvis-fullpage-ui.test.js`
Expected: PASS (6 tests)

Then: `node --check public/app.js` (syntax check).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/jarvis-fullpage-ui.test.js
git commit -m "feat(incus-control): full-page Jarvis view (new nav item, shares the existing chat panel)"
```

---

### Task 2: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag (the number after whatever is currently live), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

This is a pure frontend change with no backend surface to exercise via `curl` — the meaningful verification is visual/interactive, which requires a real browser (no browser-automation tool is available in this environment, per the established constraint from Jarvis Actions). Set up a `kubectl port-forward` exactly as done for prior Jarvis verifications, confirm the pod serves the new markup (`curl -s http://localhost:PORT/ | grep 'id="nav-jarvis"'` as a basic smoke check that the new markup shipped), and hand off the URL for the user to click through: nav to Jarvis (full-page, wider layout, same conversation as before if any messages exist), send a message, navigate to Dashboard (panel should return to its slide-out home, launcher icon reappears), reopen via the topbar icon to confirm the slide-out still works normally.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: full-page Jarvis view shipped on `:vNN` — a new "Jarvis" nav item (under Operations Center) opens the SAME chat panel/conversation full-page instead of the slide-out, by relocating the one existing `#jarvis-panel` element in the DOM rather than building a second chat UI (deliberately avoiding the kind of duplicated-markup mistake that caused the earlier `id="jarvis-form"` collision bug). No backend changes.
