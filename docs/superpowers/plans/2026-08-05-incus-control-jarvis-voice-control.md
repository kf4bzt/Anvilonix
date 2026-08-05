# Incus Control — Jarvis Voice Control — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add voice input (speak a question, transcript lands in the text box for review) and voice output (toggleable read-aloud of replies) to the existing Jarvis chat panel, using only the browser's native Web Speech API — no backend changes.

**Architecture:** Two independent additions to the single shared `#jarvis-panel` element (so both the slide-out and full-page presentations get them for free): a feature-detected mic button wired to `SpeechRecognition`, and a feature-detected speaker toggle wired to `speechSynthesis`, plus a small plain-text-for-speech converter distinct from the existing HTML markdown renderer.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-05-incus-control-jarvis-voice-control-design.md` — read it once before starting.
- **No backend changes whatsoever** — this plan touches only `incus-control/public/index.html`, `incus-control/public/app.js`, `incus-control/public/styles.css`, and new test files.
- **Refinement of the spec, decided while grounding this plan:** the spec says the speech-friendly text conversion "strips markdown syntax (... table pipes, table separator rows ...) down to plain prose." Read literally, this would read a flattened table's cell values aloud as an unintelligible run of words with no structure. The refined, better behavior: table blocks are **skipped entirely and replaced with a short spoken note** ("See the table above.") rather than flattened — the visual table is still fully there for reading, voice output just doesn't try to narrate tabular data cell-by-cell. Everything else in the spec (strip bold/code markers, strip list bullets, join into prose) is unchanged.
- **Current exact state, verified by direct reads before writing this plan:**
  - `public/index.html` lines 351-359: `#jarvis-panel` → `.jarvis-panel-head` (contains `<h2>Jarvis</h2>` then `#jarvis-close`) → `#jarvis-messages` → `#jarvis-form.jarvis-input-row` (contains `#jarvis-input` then a `Send` submit button).
  - `public/app.js` line 2872: `function escapeHtml(value) { ... }` — reused unchanged, not modified by this plan.
  - `public/app.js` line 4048: `let jarvisMessages = [];` — the module-level state new voice-related state lives alongside.
  - `public/app.js` line 4065: `function renderJarvisMarkdown(text) { ... }` (the HTML renderer shipped in the prior plan) — the new speech converter is a SEPARATE function, not a variant of this one (different output type: plain string for `SpeechSynthesisUtterance`, never inserted into the DOM as HTML, so it must NOT go through `escapeHtml` — there is no XSS surface here since `speechSynthesis.speak()` never touches innerHTML).
  - `public/app.js` lines 4115-4134: the exact current `#jarvis-form` submit handler (verbatim, reproduced here since Task 2 edits it precisely):
    ```js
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
        if (res.trimmed) jarvisMessages.unshift({ role: 'system', content: '(earlier messages were trimmed from this conversation to stay within length limits)' });
        renderJarvisMessages();
      } catch (err) {
        jarvisMessages.push({ role: 'system', content: `Unable to get a response: ${err.message}` });
        renderJarvisMessages();
      }
    });
    ```
    Task 2 inserts exactly one line (a `speakJarvisReply(res.reply);` call) into the `try` branch, right after `jarvisMessages.push(assistantMsg);` and before the `if (res.trimmed)` line — so a trimmed-notice system message is never spoken, only the actual assistant reply.
  - `public/app.js` line 191 area (inside `boot()`): the existing `$('#jarvis-launcher').classList.toggle('hidden', !assistantEnabled);` / `$('#nav-jarvis')?.classList.toggle('hidden', !assistantEnabled);` lines are the established pattern for gating Jarvis UI on `assistantEnabled` — the new mic/speaker buttons are gated the same way, ADDITIONALLY requiring their respective Web Speech API to be present (re-verify the exact current lines at implementation time — this file grows across plans).
  - `public/styles.css` lines 479-491 area: the current complete `.jarvis-*` rule set (re-verify exact current line numbers/content at implementation time) — new rules are appended after the existing block, matching its established custom-property usage (`--panel2`, `--edge`, `--primary`, `--muted`), never introducing new ones.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: Voice input — mic button, `SpeechRecognition`

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/public/styles.css`
- Test: `incus-control/test/jarvis-voice-input-ui.test.js`

**Interfaces:**
- Produces: a module-level `jarvisRecognition` (a constructed `SpeechRecognition` instance, or `null` if the browser doesn't support it), and click/event wiring on `#jarvis-mic`. Does NOT touch voice output (Task 2) — if `#jarvis-voice-toggle`/`speakJarvisReply` don't exist yet when this task runs, that's expected; this task only needs `window.speechSynthesis?.cancel()` guarded with optional chaining so it doesn't throw if that API happens to be unsupported, which is independent of whether Task 2 has landed.

- [ ] **Step 1: Add the mic button and note element to the markup**

In `incus-control/public/index.html`, inside `#jarvis-form` (read the current exact form contents first — reproduced in Global Constraints), insert a mic button between the input and the Send button:

```html
<form id="jarvis-form" class="jarvis-input-row">
  <input id="jarvis-input" type="text" placeholder="Ask Jarvis…" autocomplete="off" />
  <button id="jarvis-mic" class="ghost hidden" type="button" aria-label="Speak your question">🎤</button>
  <button class="primary" type="submit">Send</button>
</form>
<p id="jarvis-voice-note" class="jarvis-voice-note"></p>
```

(The `<p id="jarvis-voice-note">` goes as a sibling immediately after the `</form>` closing tag, still inside `#jarvis-panel`.)

- [ ] **Step 2: Wire `SpeechRecognition` in `app.js`**

Read the current file around `let jarvisMessages = [];` (line 4048 as of this plan's writing) and add the following module-level state/wiring immediately before that line:

```js
const jarvisSpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
const jarvisRecognition = jarvisSpeechRecognitionCtor ? new jarvisSpeechRecognitionCtor() : null;
if (jarvisRecognition) {
  jarvisRecognition.continuous = false;
  jarvisRecognition.interimResults = false;
  jarvisRecognition.lang = navigator.language || 'en-US';
}
```

Add the event wiring near the other `#jarvis-*` listeners (after the existing `$('#jarvis-close')?.addEventListener(...)` block, before `$('#jarvis-form')?.addEventListener(...)`):

```js
$('#jarvis-mic')?.addEventListener('click', () => {
  if (!jarvisRecognition) return;
  if (jarvisRecognition._jarvisListening) { jarvisRecognition.stop(); return; }
  window.speechSynthesis?.cancel();
  $('#jarvis-voice-note').textContent = '';
  try { jarvisRecognition.start(); } catch (_e) { /* already started; ignore */ }
});
if (jarvisRecognition) {
  jarvisRecognition.addEventListener('start', () => {
    jarvisRecognition._jarvisListening = true;
    $('#jarvis-mic')?.classList.add('listening');
  });
  jarvisRecognition.addEventListener('end', () => {
    jarvisRecognition._jarvisListening = false;
    $('#jarvis-mic')?.classList.remove('listening');
  });
  jarvisRecognition.addEventListener('result', (e) => {
    const transcript = e.results[0][0].transcript;
    const input = $('#jarvis-input');
    if (!input) return;
    const existing = input.value.trim();
    input.value = existing ? `${existing} ${transcript}` : transcript;
  });
  jarvisRecognition.addEventListener('error', (e) => {
    const note = (e.error === 'not-allowed' || e.error === 'permission-denied')
      ? 'Microphone access was denied — you can still type your question.'
      : "Didn't catch that — try again or type your question.";
    const el = $('#jarvis-voice-note');
    if (el) el.textContent = note;
  });
}
```

(`jarvisRecognition._jarvisListening` is a small piece of state hung directly off the recognition instance rather than a separate module-level `let` — keeps the listening-state and the object that owns it co-located; this is a deliberate, minor simplification, not an oversight.)

In `boot()`, right after the existing `$('#jarvis-launcher').classList.toggle('hidden', !assistantEnabled);` line (re-verify its exact current location first), add:

```js
$('#jarvis-mic')?.classList.toggle('hidden', !assistantEnabled || !jarvisRecognition);
```

- [ ] **Step 3: Add CSS for the mic button and note**

In `incus-control/public/styles.css`, append after the existing Jarvis rule block (re-verify the exact last current line first):

```css
.jarvis-voice-note{margin:0;padding:0 16px 8px;font-size:12px;color:var(--muted);min-height:14px}
#jarvis-mic.listening{background:var(--primary);color:#fff}
```

- [ ] **Step 4: Write the UI string-assertion tests**

```js
// incus-control/test/jarvis-voice-input-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('the mic button and voice note element exist in the markup, mic starts hidden', () => {
  assert.match(html, /id="jarvis-mic" class="ghost hidden"/);
  assert.match(html, /id="jarvis-voice-note"/);
});

test('SpeechRecognition is feature-detected, not assumed present', () => {
  assert.match(js, /window\.SpeechRecognition \|\| window\.webkitSpeechRecognition \|\| null/);
});

test('the mic button is gated on both assistantEnabled and SpeechRecognition support', () => {
  assert.match(js, /jarvis-mic['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled \|\| !jarvisRecognition\)/);
});

test('starting to listen cancels any in-progress speech synthesis first', () => {
  const fnBody = js.slice(js.indexOf("$('#jarvis-mic')?.addEventListener"), js.indexOf("$('#jarvis-mic')?.addEventListener") + 400);
  assert.match(fnBody, /speechSynthesis\?\.cancel\(\)/);
});

test('a recognized transcript is appended to the input value, not overwritten, and never auto-submits the form', () => {
  const fnBody = js.slice(js.indexOf("addEventListener('result'"), js.indexOf("addEventListener('result'") + 400);
  assert.match(fnBody, /existing \? `\$\{existing\} \$\{transcript\}` : transcript/);
  assert.doesNotMatch(fnBody, /requestSubmit|\.submit\(\)/);
});

test('recognition errors surface as an inline note, not a blocking alert', () => {
  assert.doesNotMatch(js.slice(js.indexOf("addEventListener('error'", js.indexOf('jarvisRecognition')), js.indexOf("addEventListener('error'", js.indexOf('jarvisRecognition')) + 400), /alert\(/);
});
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd incus-control && node --test test/jarvis-voice-input-ui.test.js`
Expected: PASS (6 tests)

Then: `node --check public/app.js`.

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/jarvis-voice-input-ui.test.js
git commit -m "feat(incus-control): Jarvis voice input via the browser's SpeechRecognition API"
```

---

### Task 2: Voice output — speaker toggle, `speechSynthesis`

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/public/styles.css`
- Test: `incus-control/test/jarvis-voice-output-ui.test.js`

**Interfaces:**
- Produces: `stripMarkdownForSpeech(text) -> string` (pure function, converts a raw reply into speech-friendly plain text — skips table blocks with a short spoken note instead of flattening them, strips bold/code/list markers from everything else); `speakJarvisReply(text)` (checks the voice-output-enabled flag and API support, calls `speechSynthesis.speak(...)` with the converted text); a `#jarvis-voice-toggle` button wired to flip the enabled flag and call `speechSynthesis.cancel()` when turning off.
- Consumes: inserts exactly one call, `speakJarvisReply(res.reply);`, into the EXISTING `#jarvis-form` submit handler (reproduced verbatim in Global Constraints) — right after `jarvisMessages.push(assistantMsg);`, before the `if (res.trimmed)` line, so trimmed/system notices are never spoken.

- [ ] **Step 1: Add the speaker toggle to the markup**

In `incus-control/public/index.html`, inside `.jarvis-panel-head` (read the current exact contents first — reproduced in Global Constraints), insert the toggle between the `<h2>` and the close button:

```html
<header class="jarvis-panel-head">
  <h2>Jarvis</h2>
  <button id="jarvis-voice-toggle" class="ghost hidden" type="button" aria-label="Toggle reading replies aloud">🔇</button>
  <button id="jarvis-close" class="ghost" type="button" aria-label="Close Jarvis chat">×</button>
</header>
```

- [ ] **Step 2: Implement the speech conversion, the speak function, and the toggle**

Add near `renderJarvisMarkdown` (a distinct function, not a variant of it — different output type, see Global Constraints):

```js
// Speech-friendly plain text for a reply — NOT HTML, never inserted into the
// DOM, so this does not go through escapeHtml (no XSS surface here; it's
// only ever passed to SpeechSynthesisUtterance). Table blocks are skipped
// with a short spoken note rather than read cell-by-cell, since a flattened
// pipe-delimited table is unintelligible out loud; the visual table is still
// fully there for reading.
function stripMarkdownForSpeech(text) {
  const lines = String(text ?? '').split('\n');
  const spoken = [];
  let i = 0;
  while (i < lines.length) {
    if (/^\s*$/.test(lines[i])) { i += 1; continue; }
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && lines[i + 1] && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      spoken.push('See the table above.');
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) i += 1;
      continue;
    }
    const clean = lines[i]
      .replace(/^\s*[-*]\s+/, '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`([^`]+?)`/g, '$1');
    spoken.push(clean);
    i += 1;
  }
  return spoken.join('. ');
}

let jarvisVoiceOutputEnabled = false;
function speakJarvisReply(text) {
  if (!jarvisVoiceOutputEnabled || !window.speechSynthesis || !text) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(stripMarkdownForSpeech(text)));
}
```

Add the toggle's click listener near the other `#jarvis-*` listeners:

```js
$('#jarvis-voice-toggle')?.addEventListener('click', () => {
  jarvisVoiceOutputEnabled = !jarvisVoiceOutputEnabled;
  const btn = $('#jarvis-voice-toggle');
  btn?.classList.toggle('active', jarvisVoiceOutputEnabled);
  if (btn) btn.textContent = jarvisVoiceOutputEnabled ? '🔊' : '🔇';
  if (!jarvisVoiceOutputEnabled) window.speechSynthesis?.cancel();
});
```

In the EXISTING `#jarvis-form` submit handler (reproduced verbatim in Global Constraints — read the current file to confirm it matches before editing), insert one line:

```js
    jarvisMessages.push(assistantMsg);
    speakJarvisReply(res.reply);
    if (res.trimmed) jarvisMessages.unshift({ role: 'system', content: '(earlier messages were trimmed from this conversation to stay within length limits)' });
```

(Only the `speakJarvisReply(res.reply);` line is new — everything else in this block is unchanged, shown here for exact insertion-point context.)

In `boot()`, right after the mic button's visibility line added in Task 1 (`$('#jarvis-mic')?.classList.toggle('hidden', !assistantEnabled || !jarvisRecognition);`), add:

```js
$('#jarvis-voice-toggle')?.classList.toggle('hidden', !assistantEnabled || !window.speechSynthesis);
```

- [ ] **Step 3: Add CSS for the toggle**

In `incus-control/public/styles.css`, append after Task 1's new rules:

```css
#jarvis-voice-toggle.active{color:var(--primary)}
```

- [ ] **Step 4: Write the UI string-assertion tests, PLUS a real functional test of `stripMarkdownForSpeech`**

Unlike most of this codebase's UI tests (structural/string-assertion only, since there's no DOM harness), `stripMarkdownForSpeech` is a pure text-in/text-out function with no DOM dependency — it CAN be executed directly in a Node test by extracting/reproducing it, giving genuine functional coverage rather than only checking the source text exists. Do this the same way `assistant-directive.test.js`-style pure-logic tests work elsewhere in this codebase: since `stripMarkdownForSpeech` is defined as a plain function inside `public/app.js` (not exported as an ES module — this file is a plain browser script, not a module, confirmed by the absence of `export` anywhere in it), it cannot be `import`ed directly; instead, extract the function's source text from the file and `eval` it in an isolated scope for the test (a narrow, deliberate exception to this codebase's usual "no DOM harness" limitation, justified because this one function has zero DOM/browser API dependency and is worth verifying for real).

```js
// incus-control/test/jarvis-voice-output-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

// Extract stripMarkdownForSpeech's source and evaluate it in isolation — it has
// no DOM/browser API dependency, so this gives real functional coverage rather
// than only checking the source text exists.
function loadStripMarkdownForSpeech() {
  const start = js.indexOf('function stripMarkdownForSpeech');
  const end = js.indexOf('\nlet jarvisVoiceOutputEnabled');
  const src = js.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function(`${src}\nreturn stripMarkdownForSpeech;`)();
}

test('the speaker toggle exists in the markup and starts hidden', () => {
  assert.match(html, /id="jarvis-voice-toggle" class="ghost hidden"/);
});

test('speakJarvisReply is inserted into the chat submit handler, before the trimmed-notice push (so notices are never spoken)', () => {
  const pushIdx = js.indexOf('jarvisMessages.push(assistantMsg);');
  const speakIdx = js.indexOf('speakJarvisReply(res.reply);');
  const trimmedIdx = js.indexOf('if (res.trimmed)');
  assert.ok(pushIdx < speakIdx && speakIdx < trimmedIdx, 'expected push -> speak -> trimmed-check order');
});

test('turning the toggle off cancels in-progress speech', () => {
  const fnBody = js.slice(js.indexOf("jarvis-voice-toggle')?.addEventListener('click'"), js.indexOf("jarvis-voice-toggle')?.addEventListener('click'") + 400);
  assert.match(fnBody, /if \(!jarvisVoiceOutputEnabled\) window\.speechSynthesis\?\.cancel\(\);/);
});

test('speechSynthesis support is feature-detected for the toggle\'s visibility', () => {
  assert.match(js, /jarvis-voice-toggle['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled \|\| !window\.speechSynthesis\)/);
});

test('CSS for the active toggle state exists, reusing --primary', () => {
  assert.match(css, /#jarvis-voice-toggle\.active\{color:var\(--primary\)\}/);
});

test('stripMarkdownForSpeech: plain prose passes through with bold/code markers stripped', () => {
  const strip = loadStripMarkdownForSpeech();
  assert.equal(strip('**gitlab-runner** is using `875 MB`.'), 'gitlab-runner is using 875 MB.');
});

test('stripMarkdownForSpeech: bullet lists lose their markers and join as sentences', () => {
  const strip = loadStripMarkdownForSpeech();
  assert.equal(strip('- point one\n- point two'), 'point one. point two');
});

test('stripMarkdownForSpeech: a pipe table is replaced with a short spoken note, not read cell-by-cell', () => {
  const strip = loadStripMarkdownForSpeech();
  const table = 'Here you go:\n\n| Name | Status |\n|------|--------|\n| gitlab-runner | Running |\n\nDone.';
  const result = strip(table);
  assert.match(result, /See the table above\./);
  assert.doesNotMatch(result, /gitlab-runner/);
});
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd incus-control && node --test test/jarvis-voice-output-ui.test.js`
Expected: PASS (8 tests)

Then: `node --check public/app.js`.

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/jarvis-voice-output-ui.test.js
git commit -m "feat(incus-control): Jarvis voice output via the browser's speechSynthesis API"
```

---

### Task 3: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Same constraint as every prior Jarvis UI feature: no browser-automation tool is available in this environment, so this is a `curl` smoke check (confirm the new markup/functions are genuinely served: `curl -s http://localhost:PORT/ | grep 'id="jarvis-mic"'`, `curl -s http://localhost:PORT/app.js | grep 'stripMarkdownForSpeech'`) plus a port-forward handoff for the user to actually try voice input/output in a real browser (Chrome/Edge recommended, per the spec's documented browser-support caveat) — click the mic, speak a question, confirm the transcript lands in the input box for review; toggle the speaker on, send a message, confirm the reply is read aloud with any table replaced by "See the table above."

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis voice control shipped on `:vNN` — mic button (SpeechRecognition, transcript lands in the input box for review, never auto-sent) and speaker toggle (speechSynthesis, off by default, tables replaced with a short spoken note rather than read cell-by-cell) added to the one shared `#jarvis-panel`, so both the slide-out and full-page presentations get them automatically. Browser-native only (no backend changes, no new dependencies) — best support in Chrome/Edge, controls simply don't appear in browsers lacking the relevant API.
