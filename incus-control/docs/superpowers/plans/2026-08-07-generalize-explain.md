# Generalize "Explain" Beyond Logs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the existing `POST /api/assistant/explain` "Explain" feature (currently only wired to the Logs dialog) to four more surfaces — Alerts, per-workload Confidence, failed Audit entries, and flagged Updates-center rows — via one new shared dialog, without any backend route changes.

**Architecture:** `lib/assistant.js`'s `SYSTEM_PROMPTS` map gains four new kind-keyed prompts (`alert`, `confidence`, `audit`, `update`) alongside the existing `log` one; the route itself (`routes/assistant.js`'s `POST /api/assistant/explain`) is untouched since it already accepts an arbitrary `kind` and falls back to a default prompt. On the frontend, a new pure-logic helper `explainRequest(text, kind)` in `public/app.js` centralizes the fetch/truncation/error-formatting behavior that the Logs dialog's `#logs-explain` handler already has; the Logs handler is refactored to call it (its own DOM/UI stays exactly as-is — no changes to `#logs-dialog` markup or its existing tests). A new shared `openExplainDialog(text, kind, contextLabel)` + `#explain-dialog` (native `<dialog>`) is built on top of `explainRequest` and used by the four new surfaces, each of which adds an Explain button only where something is actually flagged (a non-resolved alert, a sub-Excellent confidence score, a failed audit entry, an outdated/mismatched/pending update row) and a static privacy-disclosure sentence gated on the existing `assistantEnabled` flag, visible before any click.

**Tech Stack:** Node.js/Express (ESM, no build step); vanilla DOM JS (`public/app.js`, classic script, no build step) for the frontend; `node --test` for all automated tests (no DOM/jsdom harness exists in this codebase — frontend correctness beyond markup presence is verified live).

## Global Constraints

- No backend route changes — `POST /api/assistant/explain` and its request/response shape are unchanged; only `lib/assistant.js`'s `SYSTEM_PROMPTS` map grows.
- Explain buttons are gated on `assistantEnabled` (the existing global, set at boot from `GET /api/assistant/status`) exactly like `#logs-explain` already is.
- Explain buttons appear only on actionable rows: every non-resolved alert; a workload confidence score where `confidenceClass(score) !== 'excellent'`; an audit entry with `outcome === 'failure'`; an update row flagged `outdated`/`mismatched`/(`available && pending > 0`).
- Same permission model as the existing Explain button: open to any authenticated role, no new role gating anywhere (Audit is already reached only via the admin-only `#nav-audit` nav item, so no separate gate is needed there either).
- Each surface's privacy-disclosure sentence must be visible before the click that sends data, not only inside the result — this repeats a real Important finding from M5 Phase 1's own final review and must not regress.
- `#logs-dialog`'s existing markup, its inline `#logs-explanation` result panel, and `test/assistant-ui.test.js`'s existing assertions are left completely untouched — only the internal implementation of its click handler changes (extracted to call the new shared `explainRequest` helper), which does not change any string the existing tests grep for.
- No new dependencies, no build step.

---

### Task 1: Backend — four new system prompts

**Files:**
- Modify: `lib/assistant.js` (the `SYSTEM_PROMPTS` const)
- Test: `test/assistant.test.js`

**Interfaces:**
- Produces: `SYSTEM_PROMPTS.alert`, `SYSTEM_PROMPTS.confidence`, `SYSTEM_PROMPTS.audit`, `SYSTEM_PROMPTS.update` — consumed automatically by `createAssistant(...).explainText({text, kind})`, which every later task's frontend calls with `kind` set to one of these four strings.

- [ ] **Step 1: Write the failing test**

Add to `test/assistant.test.js` (append after the existing tests, before the final `chat does NOT perform kind-based system prompt lookup` test or after it — position doesn't matter, `node --test` runs the whole file):

```javascript
test('explainText resolves a distinct system prompt for each of the alert/confidence/audit/update kinds, and an unrecognized kind still falls back to the default', async () => {
  const originalFetch = globalThis.fetch;
  const systems = [];
  globalThis.fetch = async (_url, opts) => { systems.push(JSON.parse(opts.body).system); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    for (const kind of ['alert', 'confidence', 'audit', 'update', 'not-a-real-kind']) {
      await assistant.explainText({ text: 'x', kind });
    }
    const [alertSys, confSys, auditSys, updateSys, fallbackSys] = systems;
    assert.match(alertSys, /alert/i);
    assert.match(confSys, /confidence/i);
    assert.match(auditSys, /audit/i);
    assert.match(updateSys, /update/i);
    assert.doesNotMatch(fallbackSys, /alert|confidence|audit log entry|flagged update/i);
    // all five system strings actually sent over the wire must be genuinely distinct
    assert.equal(new Set(systems).size, 5);
  } finally { globalThis.fetch = originalFetch; }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/assistant.test.js`
Expected: FAIL — `alertSys`/`confSys`/`auditSys`/`updateSys` don't match their expected patterns (they're currently `undefined` or the generic `DEFAULT_SYSTEM_PROMPT`).

- [ ] **Step 3: Implement**

In `lib/assistant.js`, replace the `SYSTEM_PROMPTS` const:

```javascript
const SYSTEM_PROMPTS = {
  log: 'You are helping a system administrator understand log output from Anvilonix, a web-based management platform for Incus containers and virtual machines. Explain what the following log output means in plain language: what happened, whether it indicates a problem, and what (if anything) the administrator should look into. Be concise — a few sentences, not an essay.',
  alert: 'You are helping a system administrator understand an alert firing in Anvilonix, a web-based management platform for Incus containers and virtual machines. Explain in plain language what the following alert means, why it likely fired, and what the administrator should check or do about it. Be concise — a few sentences, not an essay.',
  confidence: 'You are helping a system administrator understand an operational confidence score in Anvilonix, a web-based management platform for Incus containers and virtual machines. The score is a weighted combination of factors (uptime, backups, host health, storage, network, and maintenance). Explain in plain language why the following workload has the score it does, focusing on its weakest factor(s), and what the administrator could do to improve it. Be concise — a few sentences, not an essay.',
  audit: 'You are helping a system administrator understand a failed or denied action recorded in the audit log of Anvilonix, a web-based management platform for Incus containers and virtual machines. Explain in plain language what the following audit log entry likely means and, if it looks like a genuine problem rather than access control working as intended, what the administrator should check. Be concise — a few sentences, not an essay.',
  update: 'You are helping a system administrator understand a flagged update in Anvilonix, a web-based management platform for Incus containers and virtual machines — this may be an outdated Incus daemon version, a version mismatch across cluster members, a stale instance image build, or pending guest OS package updates. Explain in plain language what the following flagged update means and what upgrading would involve. Be concise — a few sentences, not an essay.',
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/assistant.test.js`
Expected: PASS, all tests in the file green.

- [ ] **Step 5: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (this change is additive-only to a map, so nothing else should be affected).

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add lib/assistant.js test/assistant.test.js
git commit -m "feat(incus-control): add alert/confidence/audit/update system prompts for Explain"
```

---

### Task 2: Shared Explain dialog + `explainRequest` helper

**Files:**
- Modify: `public/index.html` (new `#explain-dialog`)
- Modify: `public/app.js` (new `explainRequest`, `openExplainDialog`; refactor `#logs-explain`'s handler to use `explainRequest`)
- Modify: `test/static.test.js`

**Interfaces:**
- Produces: `async function explainRequest(text, kind)` → resolves to a display-ready string (either the explanation, prefixed with a truncation note if the server reported `truncated: true`, or an `Unable to generate an explanation: <message>` string on failure — never throws). `async function openExplainDialog(text, kind, contextLabel)` → opens `#explain-dialog`, shows "Generating explanation…", then fills in the result of `explainRequest(text, kind)`. Tasks 3–6 call `openExplainDialog(text, kind, contextLabel)` only; they never call `explainRequest` directly or touch `#explain-dialog` markup themselves.
- Consumes: nothing new — `api()` and `$()` already exist at the top of `public/app.js`.

- [ ] **Step 1: Add the shared dialog markup**

In `public/index.html`, insert a new dialog immediately after the closing `</dialog>` of `#logs-dialog` (currently ending right before the `<dialog id="config-dialog">` block):

```html
  <dialog id="explain-dialog">
    <div class="images-head">
      <h2 id="explain-title">Explain</h2>
      <span class="spacer"></span>
      <button type="button" id="explain-close">Close</button>
    </div>
    <div id="explain-body"></div>
  </dialog>

```

(The blank line before `<dialog id="config-dialog">` is preserved — just insert the new block between `#logs-dialog`'s closing `</dialog>` and that blank line.)

- [ ] **Step 2: Add the failing static-markup assertions**

In `test/static.test.js`, add these lines to the existing `serves the SPA shell at /` test, anywhere after the `id="logs-dialog"` assertion:

```javascript
  assert.match(res.text, /id="explain-dialog"/);
  assert.match(res.text, /id="explain-title"/);
  assert.match(res.text, /id="explain-body"/);
  assert.match(res.text, /id="explain-close"/);
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — none of the four new IDs exist yet if Step 1 hasn't been done, or PASS if it has. Do Step 1 first, then this should already pass; if you're following strict TDD, temporarily comment out Step 1's markup, confirm FAIL, then restore it.

- [ ] **Step 4: Implement `explainRequest` and `openExplainDialog`**

In `public/app.js`, locate the existing `$('#logs-explain')?.addEventListener('click', async () => { ... });` block (search for `logs-explain`). Replace it with:

```javascript
async function explainRequest(text, kind) {
  try {
    const { explanation, truncated } = await api('POST', '/api/assistant/explain', { text, kind });
    return truncated
      ? `Note: only the most recent portion of this content was sent for explanation, since it exceeded the size limit.\n\n${explanation}`
      : explanation;
  } catch (e) { return `Unable to generate an explanation: ${e.message}`; }
}

async function openExplainDialog(text, kind, contextLabel) {
  $('#explain-title').textContent = contextLabel ? `Explain — ${contextLabel}` : 'Explain';
  $('#explain-body').textContent = 'Generating explanation…';
  $('#explain-dialog').showModal();
  $('#explain-body').textContent = await explainRequest(text, kind);
}
$('#explain-close')?.addEventListener('click', () => $('#explain-dialog').close());

$('#logs-explain')?.addEventListener('click', async () => {
  const text = $('#logs-content').textContent;
  const panel = $('#logs-explanation'); const body = $('#logs-explanation-body');
  panel.classList.remove('hidden');
  body.textContent = 'Generating explanation…';
  body.textContent = await explainRequest(text, 'log');
});
```

This is a pure refactor of the Logs handler's internals (same DOM elements, same behavior, same strings `truncated`/`/api/assistant/explain`/`$('#logs-content').textContent` that `test/assistant-ui.test.js` already asserts on) plus two new standalone functions and a new close-button listener.

- [ ] **Step 5: Run tests to verify everything passes**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail — this includes `test/assistant-ui.test.js` (untouched, still passing because none of its assertions reference anything changed) and the new `test/static.test.js` assertions from Step 2.

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): add shared Explain dialog (explainRequest/openExplainDialog)"
```

---

### Task 3: Alerts surface

**Files:**
- Modify: `public/index.html` (`#alerts-dialog` disclosure note)
- Modify: `public/app.js` (`loadAlerts`, new `formatAlertForExplain`, new `alertsByKey` state)
- Modify: `test/static.test.js`

**Interfaces:**
- Consumes: `openExplainDialog(text, kind, contextLabel)` from Task 2.
- Produces: `formatAlertForExplain(alert)` — used only within this task's own click handler, not exposed to other tasks.

- [ ] **Step 1: Add the disclosure note markup + failing assertion**

In `public/index.html`, inside `<dialog id="alerts-dialog">`, insert a new line immediately after the `</div>` that closes the `images-head` div (i.e. right before `<div id="alerts-active">`):

```html
    <p id="alerts-explain-note" class="muted hidden">Explanations are generated by the configured AI provider's API — the selected alert's title and message are sent for processing.</p>
```

In `test/static.test.js`, add to the existing shell test:

```javascript
  assert.match(res.text, /id="alerts-explain-note"/);
```

- [ ] **Step 2: Run test to verify it fails, then passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL before the markup exists, PASS after Step 1's HTML edit is in place.

- [ ] **Step 3: Implement the button + wiring**

In `public/app.js`, add a new module-level state variable near the other alert-related state (right after `let alertsActiveCount = 0;`):

```javascript
let alertsByKey = new Map(); // key -> alert object, refreshed by loadAlerts, used by the Explain click handler below
```

Replace the body of `async function loadAlerts() { ... }` (the whole function) with:

```javascript
async function loadAlerts() {
  try {
    const { active, history } = await api('GET', '/api/alerts');
    alertsActiveCount = active.length;
    alertsByKey = new Map([...active, ...history].map((a) => [a.key, a]));
    const badge = $('#alerts-badge');
    if (badge) { badge.textContent = String(active.length); badge.classList.toggle('hidden', active.length === 0); }
    const renderRow = (a) => `<div class="snap-row alert-${escapeHtml(a.severity)}"><div><strong>${escapeHtml(a.title)}</strong><small class="muted"> ${escapeHtml(a.message)}</small></div>${a.state !== 'resolved' ? `${['operator', 'admin'].includes(document.body.dataset.role) ? `<button class="ghost compact" data-ack="${escapeHtml(a.key)}" type="button">Ack</button>` : ''}${assistantEnabled ? `<button class="ghost compact" data-explain-alert="${escapeHtml(a.key)}" type="button">Explain</button>` : ''}` : ''}</div>`;
    const act = $('#alerts-active'); if (act) act.innerHTML = active.length ? active.map(renderRow).join('') : '<p class="events-empty">No active alerts.</p>';
    const his = $('#alerts-history'); if (his) his.innerHTML = history.length ? history.slice(0, 30).map(renderRow).join('') : '<p class="events-empty">—</p>';
    act?.querySelectorAll('[data-ack]').forEach((b) => b.addEventListener('click', () => ackAlert(b.dataset.ack)));
    act?.querySelectorAll('[data-explain-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = alertsByKey.get(b.dataset.explainAlert);
      if (alert) openExplainDialog(formatAlertForExplain(alert), 'alert', alert.title);
    }));
    $('#alerts-explain-note')?.classList.toggle('hidden', !assistantEnabled);
  } catch { /* feed unavailable; leave badge as-is */ }
}

function formatAlertForExplain(a) {
  return `Alert: ${a.title}\nSeverity: ${a.severity}\nMessage: ${a.message}`;
}
```

(Only two things changed from the original: `alertsByKey` is populated, `renderRow` gains the Explain button + `assistantEnabled` gate, and two lines are added after the existing `innerHTML`/`data-ack` wiring. History rows never render either button since every history entry already has `state: 'resolved'` — confirmed via `lib/alertStore.js`'s `persistEvaluation`/`ack`, which always sets `state: 'resolved'` when appending to history — so no separate wiring for `#alerts-history` is needed.)

- [ ] **Step 4: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
cd incus-control && git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): add Explain to non-resolved alerts"
```

---

### Task 4: Confidence surface

**Files:**
- Modify: `public/index.html` (drawer confidence card)
- Modify: `public/app.js` (`renderDrawerConfidence`, new `formatConfidenceForExplain`)
- Modify: `test/static.test.js`

**Interfaces:**
- Consumes: `openExplainDialog(text, kind, contextLabel)` from Task 2; `confidenceClass(score)` (already exists in `public/app.js`).
- Produces: `formatConfidenceForExplain(name, data)` — local to this task.

- [ ] **Step 1: Add the button + disclosure markup, and failing assertions**

In `public/index.html`, replace this line (inside `.workload-confidence-card`):

```html
          <div class="confidence-check-row"><button type="button" id="drawer-check-updates" class="ghost compact">Check now</button><span id="drawer-check-updates-msg" class="metric-note"></span></div>
```

with:

```html
          <div class="confidence-check-row"><button type="button" id="drawer-check-updates" class="ghost compact">Check now</button><span id="drawer-check-updates-msg" class="metric-note"></span><button type="button" id="drawer-confidence-explain" class="ghost compact hidden">Explain</button></div>
          <p id="drawer-confidence-explain-note" class="muted hidden">Explanations are generated by the configured AI provider's API — this workload's confidence breakdown is sent for processing.</p>
```

In `test/static.test.js`, add:

```javascript
  assert.match(res.text, /id="drawer-confidence-explain"/);
  assert.match(res.text, /id="drawer-confidence-explain-note"/);
```

- [ ] **Step 2: Run test to verify it fails, then passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL before the markup exists, PASS after Step 1's HTML edit.

- [ ] **Step 3: Implement**

In `public/app.js`, replace `function renderDrawerConfidence(inst) { ... }` in full:

```javascript
function renderDrawerConfidence(inst) {
  const data = confidenceByInstance.get(inst.name);
  if (!data) {
    $('#drawer-confidence-score').textContent = '—'; $('#drawer-confidence-label').textContent = 'Unavailable';
    $('#drawer-confidence-reason').textContent = 'Confidence data is not available for this workload.';
    $('#drawer-confidence-factors').innerHTML = ''; $('#drawer-confidence-recommendations').innerHTML = '';
    $('#drawer-confidence-explain')?.classList.add('hidden');
    $('#drawer-confidence-explain-note')?.classList.add('hidden');
    return;
  }
  $('#drawer-confidence-score').textContent = String(data.score);
  $('#drawer-confidence-label').textContent = data.label;
  const card = document.querySelector('.workload-confidence-card'); if (card) card.dataset.confidence = confidenceClass(data.score);
  const weakest = [...data.factors].sort((a,b) => (a.earned/a.maximum) - (b.earned/b.maximum))[0];
  $('#drawer-confidence-reason').textContent = weakest?.reason || 'All evaluated signals are healthy.';
  $('#drawer-confidence-factors').innerHTML = data.factors.map((factor) => `<div class="confidence-factor"><span><b>${escapeHtml(factor.label)}</b><small>${escapeHtml(factor.reason)}</small></span><strong>${factor.earned}/${factor.maximum}</strong></div>`).join('');
  $('#drawer-confidence-recommendations').innerHTML = data.recommendations.length
    ? `<h4>Recommended next actions</h4>${data.recommendations.map((rec) => `<p><b>${escapeHtml(rec.title || rec.category)}</b>: ${escapeHtml(rec.text)} <span class="confidence-gain">+${rec.potentialGain} · ≈${rec.estimatedMinutes || 5} min</span></p>`).join('')}`
    : '<h4>Recommended next actions</h4><p>No action is currently required.</p>';
  const showExplain = assistantEnabled && confidenceClass(data.score) !== 'excellent';
  const explainBtn = $('#drawer-confidence-explain');
  explainBtn?.classList.toggle('hidden', !showExplain);
  $('#drawer-confidence-explain-note')?.classList.toggle('hidden', !showExplain);
  if (explainBtn) explainBtn.onclick = () => openExplainDialog(formatConfidenceForExplain(inst.name, data), 'confidence', inst.name);
}

function formatConfidenceForExplain(name, data) {
  const factorLines = data.factors.map((f) => `- ${f.label}: ${f.earned}/${f.maximum} — ${f.reason}`).join('\n');
  return `Workload: ${name}\nConfidence score: ${data.score}/100 (${data.label})\nFactor breakdown:\n${factorLines}`;
}
```

(`explainBtn.onclick = ...` — a direct assignment, not `addEventListener` — is used deliberately since this function re-runs on every confidence refresh/drawer-open; assignment overwrites the single handler slot instead of accumulating duplicate listeners each time.)

- [ ] **Step 4: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
cd incus-control && git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): add Explain to sub-excellent workload confidence scores"
```

---

### Task 5: Audit surface

**Files:**
- Modify: `public/app.js` (`loadAuditCenter`, `refreshAudit`, new `formatAuditEntryForExplain`, new `lastAuditRows` state)

**Interfaces:**
- Consumes: `openExplainDialog(text, kind, contextLabel)` from Task 2.
- Produces: `formatAuditEntryForExplain(entry)` — local to this task.

No static markup changes here — the Audit center's entire table (including its `<thead>`) is built dynamically inside `loadAuditCenter`'s template string, not present in `public/index.html`, so there is nothing for `test/static.test.js` to assert on; correctness is covered by the full suite still passing plus live verification in Task 7.

- [ ] **Step 1: Add module-level state**

In `public/app.js`, add near `imageFreshnessCache`'s declaration:

```javascript
let lastAuditRows = []; // most recently fetched audit rows, indexed for the Explain click handler in refreshAudit
```

- [ ] **Step 2: Implement**

Replace `async function loadAuditCenter() { ... }` in full:

```javascript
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
    ${assistantEnabled ? '<p class="muted">Explanations are generated by the configured AI provider\'s API — the selected audit entry is sent for processing.</p>' : ''}
    <div class="center-table-wrap">
      <table><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th><th>Resource</th><th>Result</th><th></th></tr></thead><tbody id="audit-rows"></tbody></table>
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
  catch (e) { $('#audit-rows').innerHTML = `<tr><td colspan="7" class="center-empty">${escapeHtml(e.message)}</td></tr>`; return; }
  lastAuditRows = Array.isArray(rows) ? rows : [];
  $('#audit-rows').innerHTML = lastAuditRows.map((e, i) => `<tr class="${e.outcome === 'failure' ? 'audit-fail' : ''}"><td>${escapeHtml(new Date(e.timestamp).toLocaleString())}</td><td>${escapeHtml(e.username)}</td><td>${escapeHtml(e.role || '')}</td><td>${escapeHtml(e.action)}</td><td>${escapeHtml(e.resource || '')}</td><td>${escapeHtml(e.outcome)} (${escapeHtml(String(e.status))})</td><td>${e.outcome === 'failure' && assistantEnabled ? `<button class="ghost compact" data-explain-audit="${i}" type="button">Explain</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="center-empty">No audit events match.</td></tr>';
  $('#audit-rows').querySelectorAll('[data-explain-audit]').forEach((b) => b.addEventListener('click', () => {
    const entry = lastAuditRows[Number(b.dataset.explainAudit)];
    if (entry) openExplainDialog(formatAuditEntryForExplain(entry), 'audit', entry.action);
  }));
}

function formatAuditEntryForExplain(e) {
  return `Action: ${e.action}\nUser: ${e.username} (${e.role || 'unknown role'})\nResource: ${e.resource || 'n/a'}\nOutcome: ${e.outcome} (status ${e.status})\nTime: ${new Date(e.timestamp).toLocaleString()}`;
}
```

(`colspan` on the loading-error and empty-state rows goes from `6` to `7` to match the new seventh column.)

- [ ] **Step 3: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 4: Commit**

```bash
cd incus-control && git add public/app.js
git commit -m "feat(incus-control): add Explain to failed audit entries"
```

---

### Task 6: Updates-center surface

**Files:**
- Modify: `public/app.js` (`loadUpdatesCenter`, new `formatUpdateRowForExplain`, new `lastDaemonEntries`/`lastImageRows`/`lastGuestUpdateRows` state)

**Interfaces:**
- Consumes: `openExplainDialog(text, kind, contextLabel)` from Task 2.
- Produces: `formatUpdateRowForExplain(type, row)` — local to this task.

No static markup changes — same reasoning as Task 5: the Updates center's tables are built dynamically inside `loadUpdatesCenter`.

- [ ] **Step 1: Add module-level state**

In `public/app.js`, add alongside `lastAuditRows` (from Task 5) / `imageFreshnessCache`:

```javascript
let lastDaemonEntries = []; // [serverId, {version, outdated, mismatched}] pairs from the latest loadUpdatesCenter fetch
let lastImageRows = [];
let lastGuestUpdateRows = [];
```

- [ ] **Step 2: Implement**

Replace `async function loadUpdatesCenter() { ... }` in full:

```javascript
async function loadUpdatesCenter() {
  let data;
  try { data = await api('GET', '/api/updates'); }
  catch (e) {
    $('#center-overview').innerHTML = `<div class="center-empty">Unable to load update status: ${escapeHtml(e.message)}</div>`;
    ['center-resources', 'center-health', 'center-actions'].forEach((id) => { $('#' + id).innerHTML = '<div class="center-empty">Unable to load update status.</div>'; });
    return;
  }
  const daemonEntries = Object.entries(data.daemon || {});
  lastDaemonEntries = daemonEntries;
  const outdatedCount = daemonEntries.filter(([, d]) => d.outdated).length;
  const mismatchedCount = daemonEntries.filter(([, d]) => d.mismatched).length;
  const latest = data.latestIncusVersion ? data.latestIncusVersion.version : 'unknown';
  const imageRows = [];
  Object.entries(data.images || {}).forEach(([serverId, byInstance]) => {
    Object.entries(byInstance || {}).forEach(([instanceName, img]) => {
      imageRows.push({ serverId, instanceName, currentSerial: img.currentSerial, latestSerial: img.latestSerial, outdated: img.outdated });
    });
  });
  lastImageRows = imageRows;
  const outdatedImageCount = imageRows.filter((r) => r.outdated === true).length;
  imageFreshnessCache = {};
  for (const [serverId, byInstance] of Object.entries(data.images || {})) {
    for (const [instanceName, entry] of Object.entries(byInstance)) {
      imageFreshnessCache[`${serverId}:${instanceName}`] = entry;
    }
  }
  const guestUpdateRows = [];
  Object.entries(data.guestUpdates || {}).forEach(([serverId, byInstance]) => {
    Object.entries(byInstance || {}).forEach(([instanceName, entry]) => {
      guestUpdateRows.push({ serverId, instanceName, available: entry.available, pending: entry.pending, packageManager: entry.os });
    });
  });
  lastGuestUpdateRows = guestUpdateRows;
  const pendingGuestUpdateCount = guestUpdateRows.filter((r) => r.available && r.pending > 0).length;
  $('#center-health-label').textContent = (outdatedCount || mismatchedCount) ? 'Attention' : 'Current';
  $('#center-health-score').textContent = (outdatedCount || mismatchedCount) ? `${outdatedCount + mismatchedCount} flagged` : 'Up to date';
  $('#center-recommendation-title').textContent = (outdatedCount || mismatchedCount) ? 'Some servers need attention' : 'Everything is current';
  $('#center-recommendation-text').textContent = `Latest known Incus release: ${latest}.`;
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Latest Incus release', latest, 'From GitHub, checked daily')}${centerMetric('Servers outdated', String(outdatedCount), 'Behind the latest release')}${centerMetric('Version mismatches', String(mismatchedCount), 'Cluster members disagree')}${centerMetric('Images outdated', String(outdatedImageCount), 'Instances running a stale build')}${centerMetric('Instances with pending updates', String(pendingGuestUpdateCount), 'Guest package updates available')}</div>${assistantEnabled ? '<p class="muted">Explanations are generated by the configured AI provider\'s API — the selected row is sent for processing.</p>' : ''}`;
  const rows = daemonEntries.map(([serverId, d], i) => {
    const name = (servers.find((s) => s.id === serverId) || {}).name || serverId;
    const flags = [d.outdated ? 'outdated' : '', d.mismatched ? 'mismatched' : ''].filter(Boolean).join(', ') || 'current';
    const explain = (d.outdated || d.mismatched) && assistantEnabled ? `<button class="ghost compact" data-explain-daemon="${i}" type="button">Explain</button>` : '';
    return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(d.version || 'unknown')}</td><td>${escapeHtml(flags)}</td><td>${explain}</td></tr>`;
  }).join('');
  $('#center-resources').innerHTML = `<div class="center-table-wrap"><table><thead><tr><th>Server</th><th>Version</th><th>Status</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="center-empty">No servers scanned yet.</td></tr>'}</tbody></table></div>`;
  $('#center-resources').querySelectorAll('[data-explain-daemon]').forEach((b) => b.addEventListener('click', () => {
    const entry = lastDaemonEntries[Number(b.dataset.explainDaemon)];
    if (!entry) return;
    const [serverId, d] = entry;
    const name = (servers.find((s) => s.id === serverId) || {}).name || serverId;
    openExplainDialog(formatUpdateRowForExplain('daemon', { name, ...d, latest }), 'update', name);
  }));
  const imageTableRows = imageRows.map((r, i) => {
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    const status = r.outdated ? 'outdated' : 'current';
    const explain = r.outdated && assistantEnabled ? `<button class="ghost compact" data-explain-image="${i}" type="button">Explain</button>` : '';
    return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(r.instanceName)}</td><td>${escapeHtml(r.currentSerial ?? 'unknown')}</td><td>${escapeHtml(r.latestSerial ?? 'unknown')}</td><td>${escapeHtml(status)}</td><td>${explain}</td></tr>`;
  }).join('');
  $('#center-health').innerHTML = `<div class="center-table-wrap"><table><thead><tr><th>Server</th><th>Instance</th><th>Current build</th><th>Available build</th><th>Status</th><th></th></tr></thead><tbody>${imageTableRows || '<tr><td colspan="6" class="center-empty">No instances scanned yet.</td></tr>'}</tbody></table></div>`;
  $('#center-health').querySelectorAll('[data-explain-image]').forEach((b) => b.addEventListener('click', () => {
    const r = lastImageRows[Number(b.dataset.explainImage)];
    if (!r) return;
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    openExplainDialog(formatUpdateRowForExplain('image', { name, ...r }), 'update', `${name} / ${r.instanceName}`);
  }));
  const guestUpdateTableRows = guestUpdateRows.map((r, i) => {
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    const status = !r.available ? 'unavailable' : r.pending > 0 ? 'outdated' : 'current';
    const explain = r.available && r.pending > 0 && assistantEnabled ? `<button class="ghost compact" data-explain-guest="${i}" type="button">Explain</button>` : '';
    return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(r.instanceName)}</td><td>${escapeHtml(r.packageManager || 'unknown')}</td><td>${escapeHtml(r.pending ?? 'unknown')}</td><td>${escapeHtml(status)}</td><td>${explain}</td></tr>`;
  }).join('');
  $('#center-actions').innerHTML = `<div class="center-table-wrap"><table><thead><tr><th>Server</th><th>Instance</th><th>Package manager</th><th>Pending</th><th>Status</th><th></th></tr></thead><tbody>${guestUpdateTableRows || '<tr><td colspan="6" class="center-empty">No instances scanned yet.</td></tr>'}</tbody></table></div>`;
  $('#center-actions').querySelectorAll('[data-explain-guest]').forEach((b) => b.addEventListener('click', () => {
    const r = lastGuestUpdateRows[Number(b.dataset.explainGuest)];
    if (!r) return;
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    openExplainDialog(formatUpdateRowForExplain('guest', { name, ...r }), 'update', `${name} / ${r.instanceName}`);
  }));
}

function formatUpdateRowForExplain(type, row) {
  if (type === 'daemon') return `Server: ${row.name}\nCurrent Incus version: ${row.version || 'unknown'}\nLatest known release: ${row.latest}\nOutdated: ${row.outdated ? 'yes' : 'no'}\nVersion mismatch across cluster members: ${row.mismatched ? 'yes' : 'no'}`;
  if (type === 'image') return `Server: ${row.name}\nInstance: ${row.instanceName}\nCurrent image build (serial): ${row.currentSerial ?? 'unknown'}\nAvailable image build (serial): ${row.latestSerial ?? 'unknown'}`;
  return `Server: ${row.name}\nInstance: ${row.instanceName}\nPackage manager: ${row.packageManager || 'unknown'}\nPending guest OS package updates: ${row.pending ?? 'unknown'}`;
}
```

- [ ] **Step 3: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 4: Commit**

```bash
cd incus-control && git add public/app.js
git commit -m "feat(incus-control): add Explain to flagged Updates-center rows"
```

---

### Task 7: Deploy and verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push to the in-cluster registry, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`'s image tag, push `main`, ArgoCD hard-refresh (`kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite`), poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (create via `lib/userStore.js` through `kubectl exec`, same pattern as every prior verification this session; delete when done), through the real HTTP API, against the real "Incus Cluster" server:

1. Confirm `GET /` serves the new `#explain-dialog` markup (`curl` the page, grep for `id="explain-dialog"`).
2. Confirm `POST /api/assistant/explain` still behaves exactly as before for `kind: 'log'` (unchanged) and now also accepts `kind: 'alert'`/`'confidence'`/`'audit'`/`'update'` without error — if a provider is configured, verify at least one real round-trip end-to-end (e.g. trigger a real alert, click its new Explain button via port-forward + browser, confirm a real explanation renders in `#explain-dialog`); if no provider is configured on this deployment, confirm the buttons simply don't render (`assistantEnabled` is `false`), which is the expected inert state, and note that the actual round-trip could not be live-verified this deploy.
3. Confirm the four scoping rules hold against real data: an alert row (if any are currently active) shows Explain; a workload at "Excellent" confidence does NOT show Explain, one below Excellent (if any exists) does; a successful audit entry does NOT show Explain, a failure (if any exists in the last 500 entries) does; an up-to-date daemon/image/guest row does NOT show Explain, a flagged one (this cluster is known to be outdated per prior session notes) does.
4. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: "Explain" generalized beyond Logs to Alerts/Confidence/Audit-failures/Updates-center on `:vNN` — one shared `#explain-dialog`/`openExplainDialog` built on a new `explainRequest` helper (which the pre-existing Logs handler was refactored to call internally, with zero change to Logs' own DOM/tests), four new `lib/assistant.js` `SYSTEM_PROMPTS` entries (`alert`/`confidence`/`audit`/`update`), no backend route changes. Explain only appears on actionable rows (non-resolved alert; sub-Excellent confidence; failed audit entry; flagged update row), gated on the existing `assistantEnabled` flag, with a privacy disclosure visible before any click on each surface. Record whatever the live round-trip verification in Step 3 actually found (round-trip confirmed vs. inert-state-only, depending on whether a provider was configured on this deployment at verify time).
