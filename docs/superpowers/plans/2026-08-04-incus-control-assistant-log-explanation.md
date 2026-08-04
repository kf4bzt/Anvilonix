# Incus Control — Milestone 5 Phase 1: Log & Error Explanation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an "Explain" button to the existing Logs dialog that sends the currently-displayed log text to Anthropic's API and shows a plain-language explanation inline, per the approved design spec — the first concrete piece of Milestone 5 ("Assistant Preview").

**Architecture:** A new optional `ANTHROPIC_API_KEY` env var (same "gracefully absent" pattern as `BACKUP_SECRET`), a thin `lib/assistant.js` wrapper around Anthropic's Messages API using plain `fetch()` (no new SDK dependency), two new routes (`GET /api/assistant/status`, `POST /api/assistant/explain`), and a UI addition scoped entirely to the existing Logs dialog. Not a chat window, not a new dialog — an embedded panel within `#logs-dialog`, per the project's own "no chatbot bolted on" design principle (`PRODUCT_VISION.md`).

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-04-incus-control-assistant-log-explanation-design.md` — read it once before starting.
- **`createApp`'s existing `backupSecret = process.env.BACKUP_SECRET || ''` parameter is the exact pattern to mirror** for a new `assistantApiKey = process.env.ANTHROPIC_API_KEY || ''` parameter — optional, defaults from an env var, threaded to whichever routes need it via a `getAssistantApiKey`-style accessor (or passed directly, matching however `backupSecret` itself is passed to `backupTargetRoutes`/`alertRoutes` today — read `server.js` to confirm the exact current pattern before implementing).
- **The `501`-for-unconfigured convention is already established** in this codebase (`routes/alerts.js:36`, `routes/backupTargets.js:10`, `routes/cluster.js:66`, `routes/snapshots.js:47` — all `res.status(501).json({ error: '...' })` when a required capability isn't configured). Follow it exactly for `POST /api/assistant/explain` when `assistantApiKey` is empty.
- **`explainText` (the function that actually calls Anthropic) must be injectable into `createApp`**, mirroring exactly how `fetchLatestIncusVersion`/`fetchRemoteImages` are already injectable (`createApp({ ..., fetchLatestIncusVersion = realFetchLatestIncusVersion })`) — so that NO test ever makes a real network call to Anthropic. `test/_agent.js`'s `makeApp` needs a new CALLER-FACING option for this (mirroring how `backupSecret` itself is already a caller-facing `makeApp` option there, unlike the auto-generated tmpdir-path locals like `alertDataPath`/`updatesDataPath` — `explainText` is a function value a test needs to directly control, not a file path).
- **The Anthropic model string is a real placeholder, not a verified fact.** This plan cannot call the live Anthropic API to confirm the current correct model identifier — `lib/assistant.js`'s real implementation uses a named constant (`claude-3-5-haiku-latest` or similar) with an explicit code comment flagging that it should be confirmed/updated against Anthropic's current model catalog on first real use with a real API key, matching this project's established honesty precedent for external-API specifics that can't be verified ahead of time (e.g. the unverified `dnf` command from the Update Awareness epic).
- **`#logs-content`'s current text is read directly from the DOM at click-time** (`$('#logs-content').textContent`) — there is no separate module-level JS variable holding the Logs dialog's current text (unlike the unrelated instance-drawer log view, which uses a different variable, `drawerLogText`, for a different UI surface — do not confuse the two). Confirm this against the live file before implementing, since `public/app.js` is large and has grown across many prior features.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`. **This deploy additionally needs a Kubernetes secret for `ANTHROPIC_API_KEY`** if the user wants the feature live (optional — the app runs fine without it, per the graceful-absence design; note this in the deploy task rather than assuming the user wants to configure it immediately).

---

### Task 1: `lib/assistant.js` — Anthropic API wrapper

**Files:**
- Create: `incus-control/lib/assistant.js`
- Test: `incus-control/test/assistant.test.js`

**Interfaces:**
- Produces: `async function explainText({ apiKey, text, kind, fetchFn = fetch })` — POSTs to `https://api.anthropic.com/v1/messages` with headers `{ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }` and a body built from `kind` (a system-prompt framing string, keyed by a small internal map — only `'log'` needs a real entry for this phase; an unknown `kind` falls back to a generic framing rather than throwing, since later phases will add more `kind`s without needing to revisit this fallback) and `text` (sent as the user message content). Parses the response's `content[0].text` as the returned explanation string. On a non-OK HTTP response, throws an `Error` with `e.statusCode` set from the response status and `e.expose = true` (matching this codebase's established "safe to show this error text to the user" convention used throughout `lib/incusClient.js`/`lib/incusTransport.js`) and a message built from the response body's error text if present. `fetchFn` is an injected parameter (defaulting to the global `fetch`) purely for testability — no production code path needs to pass anything other than the default.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { explainText } from '../lib/assistant.js';

test('explainText posts to the Anthropic Messages API with the right headers/body and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'This log shows a normal startup sequence.' }] }) };
  };
  const result = await explainText({ apiKey: 'sk-test', text: 'systemd[1]: Started.', kind: 'log', fetchFn });
  assert.equal(result, 'This log shows a normal startup sequence.');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].opts.headers['x-api-key'], 'sk-test');
  assert.equal(calls[0].opts.headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.messages[0].content, 'systemd[1]: Started.');
  assert.match(body.system, /log/i); // the 'log' kind's framing mentions logs
});

test('an unknown kind falls back to a generic framing rather than throwing', async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) });
  await assert.doesNotReject(() => explainText({ apiKey: 'sk-test', text: 'x', kind: 'something-not-yet-defined', fetchFn }));
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
  await assert.rejects(
    () => explainText({ apiKey: 'bad-key', text: 'x', kind: 'log', fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid x-api-key/.test(e.message),
  );
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant.test.js`
Expected: FAIL — `../lib/assistant.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/assistant.js
// Thin wrapper around Anthropic's Messages API. No SDK dependency — a single
// well-scoped HTTP call, matching this codebase's existing pattern for
// third-party API calls (see lib/simplestreams.js).

// NOTE: this model identifier could not be verified against Anthropic's live
// model catalog while writing this code (no real API key available in this
// environment) — confirm/update it against Anthropic's current model list on
// first real use.
const MODEL = 'claude-3-5-haiku-latest';

const SYSTEM_PROMPTS = {
  log: 'You are helping a system administrator understand log output from Incus Control, a web-based management platform for Incus containers and virtual machines. Explain what the following log output means in plain language: what happened, whether it indicates a problem, and what (if anything) the administrator should look into. Be concise — a few sentences, not an essay.',
};
const DEFAULT_SYSTEM_PROMPT = 'You are helping a system administrator understand output from Incus Control, a web-based management platform for Incus containers and virtual machines. Explain the following in plain language, concisely.';

export async function explainText({ apiKey, text, kind, fetchFn = fetch }) {
  const system = SYSTEM_PROMPTS[kind] || DEFAULT_SYSTEM_PROMPT;
  const res = await fetchFn('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 1024, system, messages: [{ role: 'user', content: text }] }),
  });
  const json = await res.json();
  if (!res.ok) {
    const e = new Error((json && json.error && json.error.message) || `Anthropic API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  return (json.content && json.content[0] && json.content[0].text) || '';
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant.test.js`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/assistant.js incus-control/test/assistant.test.js
git commit -m "feat(incus-control): Anthropic API wrapper for log/error explanation"
```

---

### Task 2: `routes/assistant.js` + `server.js`/`test/_agent.js` wiring

**Files:**
- Create: `incus-control/routes/assistant.js`
- Modify: `incus-control/server.js` (imports; `createApp` signature gains `assistantApiKey`/`explainText`; route registration)
- Modify: `incus-control/test/_agent.js` (new caller-facing `explainText`/`assistantApiKey` options on `makeApp`, mirroring how `backupSecret` is already caller-facing there)
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- `assistantRoutes({ getAssistantApiKey, explainText }) -> Router`:
  - `GET /api/assistant/status` — any authenticated role (no role middleware beyond the global `/api` auth gate, matching `GET /api/updates`'s precedent). Returns `{ enabled: !!getAssistantApiKey() }`.
  - `POST /api/assistant/explain` — any authenticated role. Body: `{ text, kind }`. If `!getAssistantApiKey()`, respond `501 { error: 'log explanation requires ANTHROPIC_API_KEY' }` (matching the exact wording style of the existing `webhook secret requires BACKUP_SECRET` precedent). Validate `text` is a non-empty string, `400` otherwise. Enforce a length cap: if `text.length > 12000`, truncate to the first 12000 characters before sending (do not reject outright — a truncated-but-real explanation is more useful than a hard failure for an oversized paste; note in a code comment that this is a deliberate choice, not an oversight). Call `explainText({ apiKey: getAssistantApiKey(), text, kind })` and respond `{ explanation }`. Let a thrown error from `explainText` propagate to the existing `asyncHandler`/error-handling middleware (matching how every other route in this codebase already lets `e.statusCode`/`e.expose` errors propagate rather than catching them locally).
- `createApp`'s signature gains `assistantApiKey = process.env.ANTHROPIC_API_KEY || ''` and `explainText = realExplainText` (imported from `lib/assistant.js` under an aliased name, matching the `fetchLatestIncusVersion`/`realFetchLatestIncusVersion` aliasing convention already used in `server.js`).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-api.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/assistant/status reflects whether an API key is configured', async () => {
  const off = await makeApp({});
  const adOff = await loggedInAgent(off.app);
  assert.deepEqual((await adOff.get('/api/assistant/status')).body, { enabled: false });

  const on = await makeApp({ assistantApiKey: 'sk-test' });
  const adOn = await loggedInAgent(on.app);
  assert.deepEqual((await adOn.get('/api/assistant/status')).body, { enabled: true });
});

test('POST /api/assistant/explain returns 501 when unconfigured, and the explanation when configured', async () => {
  const off = await makeApp({});
  const adOff = await loggedInAgent(off.app);
  assert.equal((await adOff.post('/api/assistant/explain').send({ text: 'log line', kind: 'log' })).status, 501);

  const explainText = async ({ apiKey, text, kind }) => `explained(${apiKey}/${kind}): ${text}`;
  const on = await makeApp({ assistantApiKey: 'sk-test', explainText });
  const adOn = await loggedInAgent(on.app);
  const res = await adOn.post('/api/assistant/explain').send({ text: 'log line', kind: 'log' });
  assert.equal(res.status, 200);
  assert.equal(res.body.explanation, 'explained(sk-test/log): log line');
});

test('POST /api/assistant/explain rejects empty text and truncates oversized text before calling explainText', async () => {
  let capturedText = null;
  const explainText = async ({ text }) => { capturedText = text; return 'ok'; };
  const { app } = await makeApp({ assistantApiKey: 'sk-test', explainText });
  const ad = await loggedInAgent(app);
  assert.equal((await ad.post('/api/assistant/explain').send({ text: '', kind: 'log' })).status, 400);
  await ad.post('/api/assistant/explain').send({ text: 'x'.repeat(20000), kind: 'log' });
  assert.equal(capturedText.length, 12000);
});

test('any authenticated role can use the assistant endpoints (not operator/admin-gated)', async () => {
  const explainText = async () => 'ok';
  const { app } = await makeApp({ assistantApiKey: 'sk-test', explainText, users: [{ username: 'val', role: 'viewer' }] });
  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.get('/api/assistant/status')).status, 200);
  assert.equal((await val.post('/api/assistant/explain').send({ text: 'x', kind: 'log' })).status, 200);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — 404s (routes don't exist; `makeApp` doesn't accept `assistantApiKey`/`explainText` yet).

- [ ] **Step 3: Implement**

Create `incus-control/routes/assistant.js`:

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

const MAX_TEXT_LENGTH = 12000;

export function assistantRoutes({ getAssistantApiKey, explainText }) {
  const router = Router();

  router.get('/api/assistant/status', (_req, res) => {
    res.json({ enabled: !!getAssistantApiKey() });
  });

  router.post('/api/assistant/explain', asyncHandler(async (req, res) => {
    if (!getAssistantApiKey()) return res.status(501).json({ error: 'log explanation requires ANTHROPIC_API_KEY' });
    const { text, kind } = req.body || {};
    if (!text || typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    // Truncate rather than reject an oversized paste — a partial explanation is
    // more useful than a hard failure, and this is just a basic cost/abuse guardrail.
    const bounded = text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
    const explanation = await explainText({ apiKey: getAssistantApiKey(), text: bounded, kind });
    res.json({ explanation });
  }));

  return router;
}
```

In `incus-control/server.js`:

1. Add imports near the other lib/route imports:

```js
import { assistantRoutes } from './routes/assistant.js';
import { explainText as realExplainText } from './lib/assistant.js';
```

2. Extend `createApp`'s destructured signature to add `assistantApiKey = process.env.ANTHROPIC_API_KEY || '', explainText = realExplainText`.
3. Register the route alongside the other route registrations: `app.use(assistantRoutes({ getAssistantApiKey: () => assistantApiKey, explainText }));`.

In `incus-control/test/_agent.js`, add `assistantApiKey` and `explainText` to `makeApp`'s destructured options (alongside the existing `backupSecret`, which is the caller-facing-option pattern to mirror — NOT the auto-generated-tmpdir-path pattern used for `alertDataPath`/`updatesDataPath`), and pass both straight through into the `createApp({...})` call.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS (all 4 tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/assistant.js incus-control/server.js incus-control/test/_agent.js incus-control/test/assistant-api.test.js
git commit -m "feat(incus-control): GET /api/assistant/status + POST /api/assistant/explain routes"
```

---

### Task 3: "Explain" button in the Logs dialog

**Files:**
- Modify: `incus-control/public/index.html` (`#logs-dialog` gains an Explain button, a privacy note, and an embedded explanation panel)
- Modify: `incus-control/public/app.js` (fetch `/api/assistant/status` once, gate the button's visibility on it; click handler)
- Test: `incus-control/test/assistant-ui.test.js`

**Interfaces:**
- A module-level `let assistantEnabled = false;` populated once (e.g. near app boot, alongside other one-time startup fetches — read `public/app.js`'s boot sequence first to find the right place) via `GET /api/assistant/status`, degrading silently to `false` on fetch failure (never blocking app boot).
- `#logs-dialog` gains: an "Explain" button (only actually functional/visible when `assistantEnabled` — hide it via a CSS class toggle rather than not rendering it at all, matching this codebase's established `.hidden`-class convention already used elsewhere in this same dialog for `#logs-follow-btn`); a small privacy note (`<small>` or `<p class="muted">`) shown alongside the button, text: *"Explanations are generated by Anthropic's API — log content is sent for processing."*; an embedded `<div id="logs-explanation">` panel (starts empty/hidden) that displays the returned explanation or an inline error.
- Click handler: reads `$('#logs-content').textContent` at click-time (the CURRENTLY displayed log text — do not cache it in a variable ahead of time, since the log content can change via Refresh/Follow between dialog-open and button-click), POSTs to `/api/assistant/explain` with `{ text, kind: 'log' }`, shows a "Generating explanation…" loading state in `#logs-explanation` while awaiting, then the result or a graceful error message (not a thrown/unhandled rejection, not a blocking `alert()`).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('Logs dialog has an Explain button, a privacy note, and an embedded explanation panel', () => {
  assert.match(html, /id="logs-explain"/);
  assert.match(html, /id="logs-explanation"/);
  assert.match(html, /Anthropic/);
});

test('the Explain button is gated on /api/assistant/status and reads the currently-displayed log text at click-time', () => {
  assert.match(js, /\/api\/assistant\/status/);
  assert.match(js, /assistantEnabled/);
  assert.match(js, /\$\('#logs-content'\)\.textContent/);
  assert.match(js, /\/api\/assistant\/explain/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-ui.test.js`
Expected: FAIL — none of this exists yet.

- [ ] **Step 3: Implement**

Read the current `#logs-dialog` markup and its surrounding JS (`openLogs`/`loadLogs`, already read during this plan's research — confirm it still matches) in full first, and find this app's boot sequence (where other one-time startup fetches happen) to place the `assistantEnabled` fetch sensibly.

In `incus-control/public/index.html`, extend `#logs-dialog`:

```html
<dialog id="logs-dialog">
  <div class="images-head">
    <h2 id="logs-title">Logs</h2>
    <select id="logs-source"></select>
    <button type="button" id="logs-refresh">Refresh</button>
    <button type="button" id="logs-follow-btn" class="hidden">Follow (live)</button>
    <button type="button" id="logs-explain" class="hidden">Explain</button>
    <span class="spacer"></span>
    <button type="button" id="logs-close">Close</button>
  </div>
  <pre id="logs-content" class="logs-content"></pre>
  <div id="logs-explanation" class="hidden">
    <p class="muted">Explanations are generated by Anthropic's API — log content is sent for processing.</p>
    <div id="logs-explanation-body"></div>
  </div>
</dialog>
```

In `incus-control/public/app.js`:

1. Add `let assistantEnabled = false;` near other module-level state.
2. Fetch it once at boot (find the existing boot sequence and add alongside it): `try { ({ enabled: assistantEnabled } = await api('GET', '/api/assistant/status')); } catch { assistantEnabled = false; }`.
3. In `openLogs(name)` (or right after `#logs-dialog` is shown), toggle `$('#logs-explain').classList.toggle('hidden', !assistantEnabled)` and clear any previous explanation panel state (`$('#logs-explanation').classList.add('hidden')`).
4. Add the click handler:

```js
$('#logs-explain')?.addEventListener('click', async () => {
  const text = $('#logs-content').textContent;
  const panel = $('#logs-explanation'); const body = $('#logs-explanation-body');
  panel.classList.remove('hidden');
  body.textContent = 'Generating explanation…';
  try {
    const { explanation } = await api('POST', '/api/assistant/explain', { text, kind: 'log' });
    body.textContent = explanation;
  } catch (e) { body.textContent = `Unable to generate an explanation: ${e.message}`; }
});
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/assistant-ui.test.js`
Expected: valid syntax; PASS (2 tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/assistant-ui.test.js
git commit -m "feat(incus-control): Explain button in the Logs dialog"
```

---

### Task 4: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build `incus-control:vNN` (next number after whatever is currently live — `:v63` as of Milestone 4's completion), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

Note: the app deploys and runs fine with NO `ANTHROPIC_API_KEY` set — the feature is simply invisible (`GET /api/assistant/status` returns `enabled: false`, no Explain button renders). Do not add the env var to `k8s/incus-control/deployment.yaml` as part of this deploy unless the user explicitly wants to configure a real API key now — ask before adding any real secret to the cluster.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API: confirm `GET /api/assistant/status` returns `{ enabled: false }` (expected, since no real key is configured yet) and `POST /api/assistant/explain` returns `501`. This confirms the graceful-absence path works correctly in production — the main thing to verify before any real API key is ever added. If/when the user later wants to actually try the feature end-to-end with a real Anthropic API key, that's a separate, explicit follow-up (adding a Kubernetes secret + env var reference to the deployment), not part of this task.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Milestone 5 Phase 1 (log & error explanation) shipped on `:vNN` — first piece of the Assistant Preview milestone. Note the feature is deployed but INACTIVE (no `ANTHROPIC_API_KEY` configured) until the user decides to add one. Note the remaining Milestone 5 phases (natural-language inventory queries, configuration guidance, suggested remediation plans, generalizing "Explain" to other UI surfaces) are not yet planned.
