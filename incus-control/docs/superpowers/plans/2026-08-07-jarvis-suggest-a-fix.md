# Jarvis "Suggest a Fix" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "Suggest a fix" button to Alerts, Confidence, and Updates rows that opens Jarvis chat with a pre-seeded question about that specific problem — a proactive trigger into Jarvis's already-existing chat/directive/approval machinery. Zero new backend.

**Architecture:** The existing `$('#jarvis-form')` submit handler's body is extracted (pure refactor, zero behavior change) into a new `async function sendJarvisMessage(text)`. A new `function askJarvisAbout(promptText)` opens the Jarvis panel and calls it. Three surfaces (Alerts, Confidence, Updates) each gain a "Suggest a fix" button alongside their existing Explain button, reusing the exact same formatter functions (`formatAlertForExplain`, `formatConfidenceForExplain`, `formatUpdateRowForExplain`) with a different framing prefix, calling `askJarvisAbout(...)` instead of `openExplainDialog(...)`.

**Tech Stack:** Vanilla DOM JS (`public/app.js`, classic script, no build step); `node --test` for all automated tests. No backend changes in this plan at all.

## Global Constraints

- No backend changes — every write this feature can trigger already goes through the existing, already-reviewed `POST /api/assistant/chat` directive/approval flow, unmodified.
- "Suggest a fix" buttons appear only where "Explain" already appears on that surface: every non-resolved alert; a workload confidence score below "Excellent"; flagged daemon/image/guest-update rows in the Updates center. Same `assistantEnabled` gate.
- Audit is explicitly excluded — no "Suggest a fix" button there.
- "Suggest a fix" is a genuinely separate button from "Explain," never a mode toggle on it — Explain must remain wired only to `/api/assistant/explain` (read-only), never to chat.
- Appends to the existing Jarvis conversation (`jarvisMessages`) rather than resetting it.
- No new dependencies, no build step.

---

### Task 1: Extract `sendJarvisMessage` + add `askJarvisAbout`

**Files:**
- Modify: `public/app.js` (the `$('#jarvis-form')` submit handler)

**Interfaces:**
- Produces: `async function sendJarvisMessage(text)` — pushes a user message, POSTs to `/api/assistant/chat` with the accumulated `jarvisMessages`, handles `pendingAction`/`trimmed`/errors, re-renders. `function askJarvisAbout(promptText)` — opens `#jarvis-panel`, focuses `#jarvis-input`, calls `sendJarvisMessage(promptText)`. Both consumed by Task 2's three new buttons; `askJarvisAbout` is the only one Task 2 calls directly.

- [ ] **Step 1: Confirm the exact current handler (no test changes needed for this task — this is a behavior-preserving refactor verified by the existing, unmodified test suite)**

In `public/app.js`, locate `$('#jarvis-form')?.addEventListener('submit', async (e) => { ... });` (search for `jarvis-form`). Read it in full and confirm it matches:

```javascript
$('#jarvis-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#jarvis-input');
  const text = input.value.trim();
  if (!text) return;
  jarvisMessages.push({ role: 'user', content: text });
  renderJarvisMessages();
  input.value = '';
  try {
    const res = await api('POST', '/api/assistant/chat', { messages: jarvisMessages });
    const assistantMsg = { role: 'assistant', content: res.reply };
    if (res.pendingAction) assistantMsg.pendingAction = { ...res.pendingAction, resolved: null };
    jarvisMessages.push(assistantMsg);
    speakJarvisReply(res.reply);
    if (res.trimmed) jarvisMessages.unshift({ role: 'system', content: '(earlier messages were trimmed from this conversation to stay within length limits)' });
    renderJarvisMessages();
  } catch (err) {
    jarvisMessages.push({ role: 'system', content: `Unable to get a response: ${err.message}` });
    renderJarvisMessages();
  }
});
```

If the actual code differs from this (e.g. from changes since this plan was written), stop and report — the extraction in the next step depends on this exact shape.

- [ ] **Step 2: Extract and add the two new functions**

Replace the entire block from Step 1 with:

```javascript
async function sendJarvisMessage(text) {
  jarvisMessages.push({ role: 'user', content: text });
  renderJarvisMessages();
  try {
    const res = await api('POST', '/api/assistant/chat', { messages: jarvisMessages });
    const assistantMsg = { role: 'assistant', content: res.reply };
    if (res.pendingAction) assistantMsg.pendingAction = { ...res.pendingAction, resolved: null };
    jarvisMessages.push(assistantMsg);
    speakJarvisReply(res.reply);
    if (res.trimmed) jarvisMessages.unshift({ role: 'system', content: '(earlier messages were trimmed from this conversation to stay within length limits)' });
    renderJarvisMessages();
  } catch (err) {
    jarvisMessages.push({ role: 'system', content: `Unable to get a response: ${err.message}` });
    renderJarvisMessages();
  }
}

function askJarvisAbout(promptText) {
  $('#jarvis-panel')?.classList.add('open');
  $('#jarvis-input')?.focus();
  sendJarvisMessage(promptText);
}

$('#jarvis-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#jarvis-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  await sendJarvisMessage(text);
});
```

This is behavior-preserving: `sendJarvisMessage` contains exactly the same push/POST/handle/render logic the form handler had, in the same order; the form handler now just reads and clears the input before delegating.

- [ ] **Step 3: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail — in particular `test/jarvis-chat-ui.test.js` must still pass unmodified, since it asserts the literal string `api('POST', '/api/assistant/chat', { messages: jarvisMessages })` appears in `app.js` (it now appears inside `sendJarvisMessage` instead of inline in the form handler — the assertion doesn't care where, only that the exact call exists) and that submitting the form still results in that call.

- [ ] **Step 4: Commit**

```bash
cd incus-control && git add public/app.js
git commit -m "refactor(incus-control): extract sendJarvisMessage/askJarvisAbout from the chat form handler"
```

---

### Task 2: Wire "Suggest a fix" into Alerts, Confidence, and Updates

**Files:**
- Modify: `public/app.js` (`loadAlerts`, `renderDrawerConfidence`, `loadUpdatesCenter`)
- Modify: `public/index.html` (confidence card's `.confidence-check-row`)
- Modify: `test/static.test.js`

**Interfaces:**
- Consumes: `askJarvisAbout(promptText)` from Task 1. `formatAlertForExplain`, `formatConfidenceForExplain`, `formatUpdateRowForExplain` (all pre-existing, unchanged).

- [ ] **Step 1: Add the confidence-card button markup + failing static assertion**

In `public/index.html`, replace:

```html
          <div class="confidence-check-row"><button type="button" id="drawer-check-updates" class="ghost compact">Check now</button><span id="drawer-check-updates-msg" class="metric-note"></span><button type="button" id="drawer-confidence-explain" class="ghost compact hidden">Explain</button></div>
```

with:

```html
          <div class="confidence-check-row"><button type="button" id="drawer-check-updates" class="ghost compact">Check now</button><span id="drawer-check-updates-msg" class="metric-note"></span><button type="button" id="drawer-confidence-explain" class="ghost compact hidden">Explain</button><button type="button" id="drawer-confidence-suggest" class="ghost compact hidden">Suggest a fix</button></div>
```

In `test/static.test.js`, add to the existing shell test:

```javascript
  assert.match(res.text, /id="drawer-confidence-suggest"/);
```

- [ ] **Step 2: Run test to verify it fails, then passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL before the markup exists, PASS after Step 1's HTML edit.

- [ ] **Step 3: Wire the Alerts surface**

In `public/app.js`, inside `async function loadAlerts()`, replace the `renderRow` line:

```javascript
    const renderRow = (a) => `<div class="snap-row alert-${escapeHtml(a.severity)}"><div><strong>${escapeHtml(a.title)}</strong><small class="muted"> ${escapeHtml(a.message)}</small></div>${a.state !== 'resolved' ? `${['operator', 'admin'].includes(document.body.dataset.role) ? `<button class="ghost compact" data-ack="${escapeHtml(a.key)}" type="button">Ack</button>` : ''}${assistantEnabled ? `<button class="ghost compact" data-explain-alert="${escapeHtml(a.key)}" type="button">Explain</button>` : ''}` : ''}</div>`;
```

with:

```javascript
    const renderRow = (a) => `<div class="snap-row alert-${escapeHtml(a.severity)}"><div><strong>${escapeHtml(a.title)}</strong><small class="muted"> ${escapeHtml(a.message)}</small></div>${a.state !== 'resolved' ? `${['operator', 'admin'].includes(document.body.dataset.role) ? `<button class="ghost compact" data-ack="${escapeHtml(a.key)}" type="button">Ack</button>` : ''}${assistantEnabled ? `<button class="ghost compact" data-explain-alert="${escapeHtml(a.key)}" type="button">Explain</button><button class="ghost compact" data-fix-alert="${escapeHtml(a.key)}" type="button">Suggest a fix</button>` : ''}` : ''}</div>`;
```

Then, immediately after the existing four `act?.querySelectorAll(...)`/`his?.querySelectorAll(...)` wiring lines (search for `data-explain-alert`, there are two near-identical blocks — one under `act`, one under `his`), add two more:

```javascript
    act?.querySelectorAll('[data-fix-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = alertsByKey.get(b.dataset.fixAlert);
      if (alert) askJarvisAbout(`Suggest a fix for this alert:\n${formatAlertForExplain(alert)}`);
    }));
    his?.querySelectorAll('[data-fix-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = alertsByKey.get(b.dataset.fixAlert);
      if (alert) askJarvisAbout(`Suggest a fix for this alert:\n${formatAlertForExplain(alert)}`);
    }));
```

- [ ] **Step 4: Wire the Confidence surface**

In `public/app.js`, inside `function renderDrawerConfidence(inst)`:

In the early-return "no data" branch, add one line alongside the existing `$('#drawer-confidence-explain')?.classList.add('hidden');`:

```javascript
    $('#drawer-confidence-suggest')?.classList.add('hidden');
```

After the existing line `if (explainBtn) explainBtn.onclick = () => openExplainDialog(formatConfidenceForExplain(inst.name, data), 'confidence', inst.name);`, add:

```javascript
  const suggestBtn = $('#drawer-confidence-suggest');
  suggestBtn?.classList.toggle('hidden', !showExplain);
  if (suggestBtn) suggestBtn.onclick = () => askJarvisAbout(`Suggest how to improve this workload's confidence score:\n${formatConfidenceForExplain(inst.name, data)}`);
```

(Reuses the existing `showExplain` variable already computed a few lines above — same sub-Excellent condition, not a new one.)

- [ ] **Step 5: Wire the Updates surface (all three tables)**

In `public/app.js`, inside `async function loadUpdatesCenter()`:

Daemon table — replace:

```javascript
    const explain = (d.outdated || d.mismatched) && assistantEnabled ? `<button class="ghost compact" data-explain-daemon="${i}" type="button">Explain</button>` : '';
```

with:

```javascript
    const explain = (d.outdated || d.mismatched) && assistantEnabled ? `<button class="ghost compact" data-explain-daemon="${i}" type="button">Explain</button><button class="ghost compact" data-fix-daemon="${i}" type="button">Suggest a fix</button>` : '';
```

Immediately after the existing `$('#center-resources').querySelectorAll('[data-explain-daemon]').forEach(...)` block, add:

```javascript
  $('#center-resources').querySelectorAll('[data-fix-daemon]').forEach((b) => b.addEventListener('click', () => {
    const entry = lastDaemonEntries[Number(b.dataset.fixDaemon)];
    if (!entry) return;
    const [serverId, d] = entry;
    const name = (servers.find((s) => s.id === serverId) || {}).name || serverId;
    askJarvisAbout(`Suggest how to address this:\n${formatUpdateRowForExplain('daemon', { name, ...d, latest })}`);
  }));
```

Image table — replace:

```javascript
    const explain = r.outdated && assistantEnabled ? `<button class="ghost compact" data-explain-image="${i}" type="button">Explain</button>` : '';
```

with:

```javascript
    const explain = r.outdated && assistantEnabled ? `<button class="ghost compact" data-explain-image="${i}" type="button">Explain</button><button class="ghost compact" data-fix-image="${i}" type="button">Suggest a fix</button>` : '';
```

Immediately after the existing `$('#center-health').querySelectorAll('[data-explain-image]').forEach(...)` block, add:

```javascript
  $('#center-health').querySelectorAll('[data-fix-image]').forEach((b) => b.addEventListener('click', () => {
    const r = lastImageRows[Number(b.dataset.fixImage)];
    if (!r) return;
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    askJarvisAbout(`Suggest how to address this:\n${formatUpdateRowForExplain('image', { name, ...r })}`);
  }));
```

Guest-updates table — replace:

```javascript
    const explain = r.available && r.pending > 0 && assistantEnabled ? `<button class="ghost compact" data-explain-guest="${i}" type="button">Explain</button>` : '';
```

with:

```javascript
    const explain = r.available && r.pending > 0 && assistantEnabled ? `<button class="ghost compact" data-explain-guest="${i}" type="button">Explain</button><button class="ghost compact" data-fix-guest="${i}" type="button">Suggest a fix</button>` : '';
```

Immediately after the existing `$('#center-actions').querySelectorAll('[data-explain-guest]').forEach(...)` block, add:

```javascript
  $('#center-actions').querySelectorAll('[data-fix-guest]').forEach((b) => b.addEventListener('click', () => {
    const r = lastGuestUpdateRows[Number(b.dataset.fixGuest)];
    if (!r) return;
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    askJarvisAbout(`Suggest how to address this:\n${formatUpdateRowForExplain('guest', { name, ...r })}`);
  }));
```

- [ ] **Step 6: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 7: Commit**

```bash
cd incus-control && git add public/app.js public/index.html test/static.test.js
git commit -m "feat(incus-control): add Suggest a fix to Alerts/Confidence/Updates via Jarvis chat"
```

---

### Task 3: Deploy and verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`'s image tag, push `main`, ArgoCD hard-refresh (`kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite`), poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (create via `lib/userStore.js` through `kubectl exec`; delete when done), through the real HTTP API, against the real "Incus Cluster" server:

1. Confirm `GET /` serves the new `#drawer-confidence-suggest` markup.
2. Pick a real scenario that naturally produces a "Suggest a fix" opportunity — e.g. a workload with no recovery point (confidence factor) is a good candidate, since Jarvis has an existing `create_snapshot` write tool that maps to it. Simulate the button's action directly via `POST /api/assistant/chat` with a message shaped like `formatConfidenceForExplain`'s output prefixed with "Suggest how to improve this workload's confidence score:" and confirm the response is genuinely on-topic — and, if Jarvis proposes a fix that maps to an existing write tool, confirm a `pendingAction` comes back exactly as it would from any other chat-proposed action (same approval-card mechanism, unmodified).
3. Also try an alert or update scenario with no matching write tool available (e.g. the outdated-daemon-version alert) and confirm Jarvis gives sensible textual guidance rather than fabricating an action it cannot perform.
4. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis "Suggest a fix" shipped on `:vNN`, completing the M5 roadmap — a proactive trigger from Alerts/Confidence/Updates rows into Jarvis's existing chat/directive/approval machinery, via a new `askJarvisAbout(promptText)` built on an extracted `sendJarvisMessage(text)` (a pure, test-verified refactor of the existing chat form handler). Zero backend changes; reuses the exact same formatters from the Explain phase with a different framing. Deliberately kept separate from the Explain button rather than merged into it, to preserve Explain's read-only-only guarantee. Record what the live verification in Step 3 actually found — particularly whether a real approval-card round-trip was confirmed. Note: **M5 roadmap is now fully complete** (log Explain → generalized to Alerts/Confidence/Audit/Updates → New Instance configuration guidance → Jarvis inventory read tools → this).
