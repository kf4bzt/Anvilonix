# New Instance Configuration Guidance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an on-demand "Get AI suggestions" button to the New Instance dialog that reviews the currently-filled-in proposed spec and returns plain-language advice, via the existing Explain infrastructure — purely advisory, no backend route changes.

**Architecture:** `lib/assistant.js`'s `SYSTEM_PROMPTS` map gains one entry, `createInstance`. The frontend adds a new `#c-suggest` button to `#create-dialog`'s `<menu>`, gated on `assistantEnabled` (toggled once at boot, alongside the other `assistantEnabled`-gated elements — this element's visibility never needs to change mid-session since `assistantEnabled` itself is only set once at boot). Its click handler runs the already-existing `collectCreateFields()` through a new pure formatter, `formatCreateSpecForGuidance(spec, name)`, and passes the result to the existing `openExplainDialog(text, kind, contextLabel)` with `kind: 'createInstance'`.

**Tech Stack:** Node.js/Express (ESM, no build step); vanilla DOM JS (`public/app.js`, classic script) for the frontend; `node --test` for all automated tests.

## Global Constraints

- No backend route changes — `POST /api/assistant/explain` is unchanged; only `lib/assistant.js`'s `SYSTEM_PROMPTS` map grows by one entry.
- The button sends whatever fields are currently filled in, even if incomplete (e.g. no name yet) — no client-side validation gating on the button itself.
- Purely advisory: no "apply this suggestion" affordance, no directive/ticket mechanism, no change to what clicking Create actually does.
- Same permission model as every other Explain button: gated on `assistantEnabled` only, no role gating.
- No new dependencies, no build step.

---

### Task 1: Backend — `createInstance` system prompt

**Files:**
- Modify: `lib/assistant.js` (the `SYSTEM_PROMPTS` const)
- Test: `test/assistant.test.js`

**Interfaces:**
- Produces: `SYSTEM_PROMPTS.createInstance` — consumed by Task 2's frontend call to `explainText({text, kind: 'createInstance'})` (via the existing `explainRequest`/`openExplainDialog` chain, unchanged).

- [ ] **Step 1: Write the failing test**

Add to `test/assistant.test.js` (append near the existing kind-resolution test):

```javascript
test('explainText resolves a distinct system prompt for the createInstance kind, reviewing a proposed spec rather than an existing one', async () => {
  const originalFetch = globalThis.fetch;
  let capturedSystem;
  globalThis.fetch = async (_url, opts) => { capturedSystem = JSON.parse(opts.body).system; return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    await assistant.explainText({ text: 'x', kind: 'createInstance' });
    assert.match(capturedSystem, /proposed/i);
    // must not collide with any of the five prompts added in the prior phase
    assert.doesNotMatch(capturedSystem, /\balert\b|\bconfidence\b|\baudit\b|\bupdate\b/i);
  } finally { globalThis.fetch = originalFetch; }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/assistant.test.js`
Expected: FAIL — `capturedSystem` doesn't match `/proposed/i` (currently falls back to `DEFAULT_SYSTEM_PROMPT`, which doesn't contain "proposed").

- [ ] **Step 3: Implement**

In `lib/assistant.js`, add to the `SYSTEM_PROMPTS` const (alongside the existing `log`/`alert`/`confidence`/`audit`/`update` entries):

```javascript
  createInstance: 'You are helping a system administrator configure a new Incus container or virtual machine in Anvilonix, a web-based management platform for Incus containers and virtual machines. You are reviewing a proposed instance-creation spec that has NOT been created yet — you are not creating, changing, or about to change anything yourself. Suggest concrete, specific improvements: resource sizing (cpu/memory/disk) appropriate for the image, any profile the workload likely needs (e.g. GPU passthrough, extra storage) that appears to be missing, and anything about the network exposure that looks unintentional. If the spec looks reasonable as-is, say so briefly rather than inventing concerns. Be concise — a few sentences, not an essay.',
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/assistant.test.js`
Expected: PASS, all tests in the file green.

- [ ] **Step 5: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add lib/assistant.js test/assistant.test.js
git commit -m "feat(incus-control): add createInstance system prompt for configuration guidance"
```

---

### Task 2: Frontend — "Get AI suggestions" button in the New Instance dialog

**Files:**
- Modify: `public/index.html` (`#create-dialog`'s `<menu>`)
- Modify: `public/app.js` (boot-time gate, new `formatCreateSpecForGuidance`, new click handler)
- Modify: `test/static.test.js`
- Test: `test/formatCreateSpecForGuidance.test.js` (new — this is a pure, DOM-free function, directly unit-testable, unlike the surrounding click-handler code)

**Interfaces:**
- Consumes: `openExplainDialog(text, kind, contextLabel)` and `explainRequest` (already exist in `public/app.js` from the prior M5 phase — do not redefine). `collectCreateFields()` (already exists, unchanged — this task becomes its third consumer alongside the create-submit handler and Save-as-template).
- Produces: `formatCreateSpecForGuidance(spec, name)` — a pure function extracted so it can be unit-tested directly with `node:test` (mirrors the reasoning behind Task 2's own note in the prior phase's plan about DOM-free helpers).

- [ ] **Step 1: Add the button markup + failing static assertion**

In `public/index.html`, inside `#create-dialog`'s `<menu>`, replace:

```html
      <menu>
        <button type="button" id="c-cancel">Cancel</button>
        <button type="button" id="c-save-template" class="ghost">Save as template</button>
        <button id="c-submit" value="default">Launch container</button>
      </menu>
```

with:

```html
      <menu>
        <button type="button" id="c-cancel">Cancel</button>
        <button type="button" id="c-save-template" class="ghost">Save as template</button>
        <button type="button" id="c-suggest" class="ghost hidden">Get AI suggestions</button>
        <button id="c-submit" value="default">Launch container</button>
      </menu>
```

In `test/static.test.js`, add to the existing shell test:

```javascript
  assert.match(res.text, /id="c-suggest"/);
```

- [ ] **Step 2: Run test to verify it fails, then passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL before the markup exists, PASS after Step 1's HTML edit.

- [ ] **Step 3: Write the failing test for `formatCreateSpecForGuidance`**

Create `test/formatCreateSpecForGuidance.test.js`. This function is defined inline in `public/app.js` (a classic script, not an ES module, matching every other formatter added in the prior phase — `formatAlertForExplain`, `formatConfidenceForExplain`, `formatUpdateRowForExplain` are all defined the same way, with no dedicated test file of their own because they're exercised only via the surrounding DOM-wiring code). Since this plan explicitly wants this one function directly unit-tested (per its Interfaces note above), extract it via source-extraction the same way `stripMarkdownForSpeech`/`pickBestJarvisVoice` are tested elsewhere in this codebase (search `public/app.js`'s test files for `new Function(` to see the established pattern before writing this):

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const start = src.indexOf('function formatCreateSpecForGuidance');
if (start === -1) throw new Error('formatCreateSpecForGuidance not found in public/app.js — has it been renamed or moved?');
const end = src.indexOf('\n}\n', start) + 3;
const fnSource = src.slice(start, end);
const formatCreateSpecForGuidance = new Function(`${fnSource}\nreturn formatCreateSpecForGuidance;`)();

test('includes every present field in a readable, labeled multi-line summary', () => {
  const spec = { type: 'virtual-machine', image: 'debian/12', cpu: '2', memory: '2GiB', disk: '20GiB', profiles: ['default', 'gpu'], network: 'br0', ports: [{ host: 8080, container: 80, protocol: 'tcp' }], target: 'node-2' };
  const text = formatCreateSpecForGuidance(spec, 'my-vm');
  assert.match(text, /my-vm/);
  assert.match(text, /virtual-machine/);
  assert.match(text, /debian\/12/);
  assert.match(text, /2GiB/);
  assert.match(text, /20GiB/);
  assert.match(text, /default, gpu/);
  assert.match(text, /br0/);
  assert.match(text, /8080/);
  assert.match(text, /node-2/);
});

test('omits fields that are absent rather than printing "undefined"', () => {
  const spec = { type: 'container', image: 'alpine' };
  const text = formatCreateSpecForGuidance(spec, '');
  assert.doesNotMatch(text, /undefined/);
  assert.match(text, /alpine/);
  assert.match(text, /container/);
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `cd incus-control && node --test test/formatCreateSpecForGuidance.test.js`
Expected: FAIL — `formatCreateSpecForGuidance not found in public/app.js` (thrown Error).

- [ ] **Step 5: Implement**

In `public/app.js`, add the boot-time gate. Locate this block (search for `#jarvis-launcher`):

```javascript
  $('#jarvis-launcher').classList.toggle('hidden', !assistantEnabled);
  $('#jarvis-mic')?.classList.toggle('hidden', !assistantEnabled || !jarvisRecognition);
  $('#jarvis-voice-toggle')?.classList.toggle('hidden', !assistantEnabled);
  $('#jarvis-voice-select')?.classList.toggle('hidden', !assistantEnabled);
  $('#nav-jarvis')?.classList.toggle('hidden', !assistantEnabled);
```

Add one line immediately after it:

```javascript
  $('#c-suggest')?.classList.toggle('hidden', !assistantEnabled);
```

Then add the formatter and click handler. Find the existing `$('#c-save-template').addEventListener('click', async () => { ... });` block (search for `c-save-template`) and add this immediately after it:

```javascript
function formatCreateSpecForGuidance(spec, name) {
  const lines = [];
  if (name) lines.push(`Proposed name: ${name}`);
  lines.push(`Workload type: ${spec.type || 'container'}`);
  if (spec.image) lines.push(`Image: ${spec.image}`);
  if (spec.imageFingerprint) lines.push(`Local image fingerprint: ${spec.imageFingerprint}`);
  if (spec.cpu) lines.push(`CPU: ${spec.cpu}`);
  if (spec.memory) lines.push(`Memory: ${spec.memory}`);
  if (spec.disk) lines.push(`Disk: ${spec.disk}`);
  if (spec.profiles?.length) lines.push(`Profiles: ${spec.profiles.join(', ')}`);
  if (spec.network) lines.push(`Network: ${spec.network}`);
  if (spec.ports?.length) lines.push(`Port forwards: ${spec.ports.map((p) => `${p.host}->${p.container}/${p.protocol}`).join(', ')}`);
  if (spec.target) lines.push(`Target cluster member: ${spec.target}`);
  return lines.join('\n');
}

$('#c-suggest')?.addEventListener('click', () => {
  const name = $('#c-name').value.trim();
  const spec = collectCreateFields();
  openExplainDialog(formatCreateSpecForGuidance(spec, name), 'createInstance', name || 'New instance');
});
```

- [ ] **Step 6: Run the formatter test to verify it passes**

Run: `cd incus-control && node --test test/formatCreateSpecForGuidance.test.js`
Expected: PASS, 2/2.

- [ ] **Step 7: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 8: Commit**

```bash
cd incus-control && git add public/index.html public/app.js test/static.test.js test/formatCreateSpecForGuidance.test.js
git commit -m "feat(incus-control): add Get AI suggestions button to New Instance dialog"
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

1. Confirm `GET /` serves the new `#c-suggest` markup (`curl`, grep for `id="c-suggest"`).
2. Confirm `GET /api/assistant/status` — if `enabled:true` (an AI provider is configured on this deployment, as was true for the prior phase's verification), do a real round-trip: `POST /api/assistant/explain` with `kind: 'createInstance'` and a representative proposed-spec text, confirm a genuine, on-topic suggestion comes back (not a generic fallback) and that the response doesn't claim to have created or changed anything.
3. If no provider is configured at verify time, confirm the button correctly stays hidden (inert state) and note that the round-trip could not be live-verified this deploy.
4. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: New Instance configuration guidance shipped on `:vNN` — a "Get AI suggestions" button in the New Instance dialog reviews the currently-filled-in proposed spec (via the existing `collectCreateFields()`, now with a third consumer) and returns advisory-only text through the same shared Explain dialog/endpoint the prior M5 phase built, with one new `lib/assistant.js` system prompt (`createInstance`) and no backend route changes. No apply/action mechanism — purely informational, gated on `assistantEnabled`. Record whatever the live round-trip verification in Step 3 actually found. Note remaining M5 items: natural-language inventory queries, suggested remediation plans.
