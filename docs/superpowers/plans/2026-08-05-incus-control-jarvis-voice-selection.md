# Incus Control — Jarvis Voice Selection — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Jarvis's voice output sound more "Jarvis-like" by auto-picking a deep/British-leaning installed voice (with manual override via a dropdown), tuning pitch/rate, and remembering the choice across reloads.

**Architecture:** A pure heuristic function scores installed `speechSynthesis` voices by name pattern; a small async-aware loader populates a new dropdown in the panel header and applies either a valid stored `localStorage` preference or the heuristic's pick; `speakJarvisReply` (already shipped) is extended to set `utterance.voice`/`pitch`/`rate`.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-05-incus-control-jarvis-voice-selection-design.md` — read it once before starting.
- **No backend changes** — this plan touches only `incus-control/public/index.html`, `incus-control/public/app.js`, `incus-control/public/styles.css`, and a new test file.
- **Current exact state, verified by direct reads before writing this plan** (re-verify at implementation time regardless — this file has drifted from stated line numbers in every prior Jarvis plan so far, including a real bug caught in the immediately-preceding voice-control plan where a stated `boot()` insertion point pointed at the wrong function entirely):
  - `public/index.html` lines 351-356: `#jarvis-panel` → `.jarvis-panel-head` containing, in order, `<h2>Jarvis</h2>`, `#jarvis-voice-toggle` (`class="ghost hidden"`), `#jarvis-close`. The new `#jarvis-voice-select` is inserted between `#jarvis-voice-toggle` and `#jarvis-close`.
  - `public/app.js` line 192-193 (inside the real boot/`showApp()` sequence — NOT `restoreJarvisPanel()`, confirmed the hard way in the prior plan): `$('#jarvis-mic')?.classList.toggle('hidden', !assistantEnabled || !jarvisRecognition);` then `$('#jarvis-voice-toggle')?.classList.toggle('hidden', !assistantEnabled || !window.speechSynthesis);` — the new `#jarvis-voice-select` gating line goes directly after these two, in the SAME function.
  - `public/app.js` lines 4103-4108 (current, exact): `let jarvisVoiceOutputEnabled = false;` then `function speakJarvisReply(text) { if (!jarvisVoiceOutputEnabled || !window.speechSynthesis || !text) return; window.speechSynthesis.cancel(); window.speechSynthesis.speak(new SpeechSynthesisUtterance(stripMarkdownForSpeech(text))); }` — Task 1 modifies this function's body to set `voice`/`pitch`/`rate` before `speak(...)`.
  - `public/app.js` line 4167-4173: the existing `#jarvis-voice-toggle` click listener (verbatim, not modified by this plan — the new dropdown's own listener is added nearby, not merged into this one).
  - `public/app.js` line 4211: `speakJarvisReply(res.reply);` inside the chat submit handler — unchanged, not touched by this plan (the voice/pitch/rate application happens inside `speakJarvisReply` itself, so this call site needs no change).
  - `public/styles.css`: 504 lines total as of this plan's writing, last Jarvis rule `#jarvis-voice-toggle.active{color:var(--primary)}` at line 503 (`.jarvis-voice-note{...}` at 504 was added by the immediately-preceding fix, not part of the original voice-control plan — re-verify the true current last line before appending).
  - `public/app.js`'s established `localStorage` key-naming convention (verified by grep — existing keys are `incus-control-theme` and `` `incus-control.nav.${name}` ``, both prefixed): the new key is `incus-control.jarvis.voiceUri`, matching the dotted-namespace style.
- **The Web Speech API's `SpeechSynthesisVoice` objects have no "gender" field** — matching by substrings in the human-readable `.name` is the only practical signal, and it varies by OS/browser (this is explicitly a best-effort heuristic, not a guarantee — the manual dropdown exists specifically because the heuristic can and will guess wrong on some systems).
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: Voice auto-pick, dropdown, persistence, and applying it to speech

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/public/styles.css`
- Test: `incus-control/test/jarvis-voice-selection-ui.test.js`

**Interfaces:**
- Produces: `pickBestJarvisVoice(voices) -> voiceObject|null` — pure function, no DOM/browser-API dependency once given a plain array of `{name, lang, default, voiceURI}`-shaped objects (mirrors `SpeechSynthesisVoice`'s real shape closely enough to test in isolation, same technique as `stripMarkdownForSpeech`'s test in the prior plan).
- Produces: `populateJarvisVoiceSelect()` (re-populates `#jarvis-voice-select` from `speechSynthesis.getVoices()`, resolving a valid stored preference or the auto-pick result) and wires it to both an immediate call AND `speechSynthesis.addEventListener('voiceschanged', ...)`, since voice lists load asynchronously in many browsers.
- Modifies: `speakJarvisReply(text)` — same signature, same call sites (none change), but now sets `utterance.voice`/`utterance.pitch`/`utterance.rate` before speaking when a resolved voice is available.

- [ ] **Step 1: Add the dropdown to the markup**

In `incus-control/public/index.html`, inside `.jarvis-panel-head` (read the current exact contents first — reproduced in Global Constraints), insert the select between the toggle and the close button:

```html
<header class="jarvis-panel-head">
  <h2>Jarvis</h2>
  <button id="jarvis-voice-toggle" class="ghost hidden" type="button" aria-label="Toggle reading replies aloud">🔇</button>
  <select id="jarvis-voice-select" class="ghost hidden" aria-label="Choose a voice"></select>
  <button id="jarvis-close" class="ghost" type="button" aria-label="Close Jarvis chat">×</button>
</header>
```

- [ ] **Step 2: Implement the auto-pick heuristic and the voice loader**

Read the current file around `let jarvisVoiceOutputEnabled = false;`/`function speakJarvisReply(text) {...}` (lines 4103-4108 as of this plan's writing — re-verify) and insert the following immediately BEFORE that block:

```js
const JARVIS_VOICE_STORAGE_KEY = 'incus-control.jarvis.voiceUri';
const JARVIS_PREFERRED_VOICE_NAMES = ['daniel', 'uk english male', 'google uk english male', 'george', 'ryan', 'arthur'];
function pickBestJarvisVoice(voices) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  for (const pref of JARVIS_PREFERRED_VOICE_NAMES) {
    const match = voices.find((v) => (v.name || '').toLowerCase().includes(pref));
    if (match) return match;
  }
  const gbVoice = voices.find((v) => (v.lang || '').toLowerCase().startsWith('en-gb'));
  if (gbVoice) return gbVoice;
  const maleVoice = voices.find((v) => {
    const n = (v.name || '').toLowerCase();
    return n.includes('male') && !n.includes('female');
  });
  if (maleVoice) return maleVoice;
  return voices.find((v) => v.default) || voices[0];
}

let jarvisVoices = [];
let jarvisSelectedVoiceUri = localStorage.getItem(JARVIS_VOICE_STORAGE_KEY) || null;
function populateJarvisVoiceSelect() {
  const select = $('#jarvis-voice-select');
  if (!select) return;
  jarvisVoices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
  if (jarvisVoices.length === 0) {
    select.innerHTML = '<option disabled selected>Loading voices…</option>';
    return;
  }
  const storedStillValid = jarvisSelectedVoiceUri && jarvisVoices.some((v) => v.voiceURI === jarvisSelectedVoiceUri);
  if (!storedStillValid) {
    const picked = pickBestJarvisVoice(jarvisVoices);
    jarvisSelectedVoiceUri = picked ? picked.voiceURI : null;
  }
  select.innerHTML = jarvisVoices.map((v) => `<option value="${escapeHtml(v.voiceURI)}" ${v.voiceURI === jarvisSelectedVoiceUri ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('');
}
if (window.speechSynthesis) {
  populateJarvisVoiceSelect();
  window.speechSynthesis.addEventListener('voiceschanged', populateJarvisVoiceSelect);
}
```

Then update the (now-following) `speakJarvisReply` to apply the resolved voice and fixed pitch/rate tuning:

```js
function speakJarvisReply(text) {
  if (!jarvisVoiceOutputEnabled || !window.speechSynthesis || !text) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(stripMarkdownForSpeech(text));
  const voice = jarvisVoices.find((v) => v.voiceURI === jarvisSelectedVoiceUri);
  if (voice) { utterance.voice = voice; utterance.pitch = 0.85; utterance.rate = 0.95; }
  window.speechSynthesis.speak(utterance);
}
```

(This REPLACES the existing single-line-body version of `speakJarvisReply` shown verbatim in Global Constraints — confirm the current body matches before replacing it, since only this one function's body changes, nothing else nearby.)

Add the dropdown's own change listener near the other `#jarvis-*` listeners (e.g. right after the existing `$('#jarvis-voice-toggle')?.addEventListener(...)` block — do not merge into it, this is a separate control):

```js
$('#jarvis-voice-select')?.addEventListener('change', (e) => {
  jarvisSelectedVoiceUri = e.target.value;
  localStorage.setItem(JARVIS_VOICE_STORAGE_KEY, jarvisSelectedVoiceUri);
});
```

In the real boot/`showApp()` sequence (confirmed at lines 192-193 as of this plan's writing — re-verify by locating the actual function, NOT trusting the stated line number blindly, per the established lesson from the prior plan), add one more gating line directly after the existing `#jarvis-voice-toggle` gating line:

```js
$('#jarvis-voice-select')?.classList.toggle('hidden', !assistantEnabled || !window.speechSynthesis);
```

- [ ] **Step 3: Add CSS for the dropdown**

In `incus-control/public/styles.css`, find the actual current last Jarvis rule (re-verify — stated as `.jarvis-voice-note{...}` at line 504 as of this plan's writing) and append after it:

```css
#jarvis-voice-select{max-width:160px;font-size:12px}
```

- [ ] **Step 4: Write the tests, including a real functional test of `pickBestJarvisVoice`**

Following the same technique already used for `stripMarkdownForSpeech` in the prior voice-control plan: `pickBestJarvisVoice` has zero DOM/browser-API dependency (it operates on a plain array of plain objects), so extract its source and evaluate it in isolation for genuine functional coverage, not just a structural check.

```js
// incus-control/test/jarvis-voice-selection-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

function loadPickBestJarvisVoice() {
  const start = js.indexOf('const JARVIS_VOICE_STORAGE_KEY');
  const end = js.indexOf('\nlet jarvisVoices');
  const src = js.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function(`${src}\nreturn pickBestJarvisVoice;`)();
}

test('the voice dropdown exists in the markup and starts hidden', () => {
  assert.match(html, /id="jarvis-voice-select" class="ghost hidden"/);
});

test('voices are loaded both immediately and via voiceschanged, to handle async voice-list loading', () => {
  assert.match(js, /window\.speechSynthesis\.addEventListener\('voiceschanged', populateJarvisVoiceSelect\)/);
});

test('a stored voice preference is written to and read from localStorage under the established key-naming convention', () => {
  assert.match(js, /localStorage\.getItem\(JARVIS_VOICE_STORAGE_KEY\)/);
  assert.match(js, /localStorage\.setItem\(JARVIS_VOICE_STORAGE_KEY, jarvisSelectedVoiceUri\)/);
  assert.match(js, /const JARVIS_VOICE_STORAGE_KEY = 'incus-control\.jarvis\.voiceUri';/);
});

test('speakJarvisReply applies the resolved voice with a lowered pitch and slightly slower rate', () => {
  const fnBody = js.slice(js.indexOf('function speakJarvisReply'), js.indexOf('function speakJarvisReply') + 500);
  assert.match(fnBody, /utterance\.voice = voice/);
  assert.match(fnBody, /utterance\.pitch = 0\.85/);
  assert.match(fnBody, /utterance\.rate = 0\.95/);
});

test('CSS for the dropdown exists', () => {
  assert.match(css, /#jarvis-voice-select\{/);
});

test('pickBestJarvisVoice: prefers a named match (e.g. Daniel) over everything else', () => {
  const pick = loadPickBestJarvisVoice();
  const voices = [
    { name: 'Microsoft Zira - English (United States)', lang: 'en-US', default: true, voiceURI: 'zira' },
    { name: 'Daniel', lang: 'en-GB', default: false, voiceURI: 'daniel' },
  ];
  assert.equal(pick(voices).voiceURI, 'daniel');
});

test('pickBestJarvisVoice: falls back to any en-GB voice when no preferred name matches', () => {
  const pick = loadPickBestJarvisVoice();
  const voices = [
    { name: 'Microsoft Zira - English (United States)', lang: 'en-US', default: true, voiceURI: 'zira' },
    { name: 'Some UK Voice', lang: 'en-GB', default: false, voiceURI: 'uk-voice' },
  ];
  assert.equal(pick(voices).voiceURI, 'uk-voice');
});

test('pickBestJarvisVoice: falls back to a name containing "male" (not "female") when nothing else matches', () => {
  const pick = loadPickBestJarvisVoice();
  const voices = [
    { name: 'Generic Female Voice', lang: 'en-US', default: false, voiceURI: 'female' },
    { name: 'Generic Male Voice', lang: 'en-US', default: false, voiceURI: 'male' },
  ];
  assert.equal(pick(voices).voiceURI, 'male');
});

test('pickBestJarvisVoice: falls back to the marked default voice, then the first voice, when nothing else matches', () => {
  const pick = loadPickBestJarvisVoice();
  const voices = [
    { name: 'Voice A', lang: 'fr-FR', default: false, voiceURI: 'a' },
    { name: 'Voice B', lang: 'de-DE', default: true, voiceURI: 'b' },
  ];
  assert.equal(pick(voices).voiceURI, 'b');
  assert.equal(pick([{ name: 'Only One', lang: 'ja-JP', default: false, voiceURI: 'only' }]).voiceURI, 'only');
});

test('pickBestJarvisVoice: returns null for an empty or invalid voice list', () => {
  const pick = loadPickBestJarvisVoice();
  assert.equal(pick([]), null);
  assert.equal(pick(null), null);
});
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd incus-control && node --test test/jarvis-voice-selection-ui.test.js`
Expected: PASS (10 tests)

Then: `node --check public/app.js`.

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/jarvis-voice-selection-ui.test.js
git commit -m "feat(incus-control): auto-pick a more Jarvis-like voice, with a manual override dropdown"
```

---

### Task 2: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Same constraint as every prior Jarvis UI feature: no browser-automation tool is available in this environment, so this is a `curl` smoke check (confirm the new markup/function are genuinely served: `curl -s http://localhost:PORT/ | grep 'id="jarvis-voice-select"'`, `curl -s http://localhost:PORT/app.js | grep 'pickBestJarvisVoice'`) plus a port-forward handoff for the user to actually try voice selection in a real browser — open the dropdown, confirm it's populated with real installed voices (not stuck on "Loading voices…"), pick a different one, reload the page, confirm the choice persisted.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis voice selection shipped on `:vNN` — auto-picks a deep/British-leaning installed voice by name-pattern heuristic (no reliable "gender" field exists in the Web Speech API), tunes pitch/rate, with a manual override dropdown; the chosen voice persists via `localStorage` (the one deliberate exception to Jarvis's otherwise-ephemeral session state, since voice choice is a personal preference not conversation data).
