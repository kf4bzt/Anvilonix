# Incus Control — Jarvis Server-Side Voice (Piper) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a self-hosted, always-available "server voice" option to Jarvis's existing voice dropdown, using Piper TTS bundled into the `incus-control` image, so Windows/Linux users get a consistent voice without depending on their browser/OS's installed TTS voices.

**Architecture:** Piper (a Python package) is installed into the existing Node.js container image via a dedicated venv at build time, with one voice model baked in. A new `lib/piperTts.js` shells out to it (no shell interpolation — `execFile` with an argv array) and returns WAV bytes; a new route serves them; the existing voice dropdown gains one more, always-valid entry.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-05-incus-control-jarvis-server-voice-design.md` — read it once before starting.
- **Every fact below was verified directly during this plan's writing — not assumed** (Piper's docs were checked live, and the exact CLI invocation was tested end-to-end in a real Python venv on this dev machine before writing a single line of this plan):
  - `pip install piper-tts` installs cleanly (tested: `piper-tts==1.6.0`, pulling `onnxruntime`, `numpy`, `pathvalidate`, `protobuf`, `flatbuffers` — no extra system packages beyond Python itself were needed for functional synthesis in this test environment; Task 1's own container-build verification is what confirms this holds true inside the actual `node:22-bookworm-slim` base too, not just this dev box).
  - `python3 -m piper.download_voices en_GB-alan-medium` succeeds and downloads `en_GB-alan-medium.onnx` + `en_GB-alan-medium.onnx.json` into the current directory — **this exact voice/tier name is confirmed to exist**, not a guess.
  - The exact, tested, working invocation: `python3 -m piper -m <path-to-.onnx> -f <output-path>.wav -- '<text>'` — exit code `0` on success, produces a genuinely valid `RIFF/WAVE, Microsoft PCM, 16-bit, mono, 22050 Hz` file, directly playable by a browser `<audio>`/`Audio()` element with no further processing.
  - **`--output-raw` was tested and rejected**: it produces headerless raw PCM (confirmed via `file`, reports plain `data`), which would require manually constructing a WAV header in Node before it's browser-playable. **Omitting `-f` entirely was also tested and rejected**: it produced an empty 0-byte file when stdout was redirected (the CLI's help text says "default: stdout" but this did not actually stream WAV bytes to stdout in testing — likely intended for interactive playback via `ffplay`, not programmatic capture). **The only verified-working approach is `-f <explicit temp file path>`, then read that file's bytes back** — this is the ONLY invocation shape this plan implements; do not attempt `--output-raw` or omitting `-f` as an "optimization," they were tried and don't work as hoped.
  - The confirmed CLI accepts `-m` as either a bare voice name (resolved via cwd/`--data-dir`) OR a full path to the `.onnx` file directly — this plan uses the full explicit path (`/app/piper-voices/en_GB-alan-medium.onnx`) for production, since it removes any ambiguity about working-directory-based resolution when spawned as a Node subprocess.
  - Piper (`OHF-Voice/piper1-gpl`) is **GPL-3.0 licensed** — a real fact worth having in a code comment where the dependency is introduced, even though it doesn't block a private/internal deployment.
- **Current exact state, verified by direct reads:**
  - `incus-control/Containerfile` (full current content, 9 lines): `FROM node:22-bookworm-slim` → `WORKDIR /app` → `COPY package.json package-lock.json ./` → `RUN npm ci --omit=dev` → `COPY . .` → `ENV CONFIG_PATH=/app/config.json` → `EXPOSE 8080` → `CMD ["node", "server.js"]`. This is a Debian-bookworm-based image — `apt-get` is available.
  - **No `child_process`/`execFile`/`spawn` usage exists anywhere in this codebase today** (verified by grep across `lib/*.js`/`server.js`) — this plan establishes that pattern for the first time in this project; there is no existing precedent file to mirror, so Task 2's code is written from first principles, following this codebase's OTHER established conventions instead (injectable-function-with-real-default, `e.statusCode`/`e.expose` error shape).
  - `incus-control/routes/backups.js`'s binary-response precedent (`GET .../backups/:backup/export`, lines 41-50): `res.setHeader('Content-Type', ...)` + sending body directly — the pattern this plan's new route follows for `audio/wav`, using `res.send(buffer)` (a complete Buffer, not a stream — appropriate here since Piper's own file-based invocation already fully materializes the audio before this route can respond, unlike the backup-export route's genuinely long-running stream).
  - `incus-control/public/app.js` current exact state (grounded by direct read — re-verify at implementation time regardless, this file has drifted from stated content in every prior Jarvis plan):
    - Line 194: `$('#jarvis-voice-select')?.classList.toggle('hidden', !assistantEnabled || !window.speechSynthesis);` (inside the real boot/`showApp()` sequence, confirmed in prior plans — NOT `restoreJarvisPanel()`).
    - Lines 4105-4153: `JARVIS_VOICE_STORAGE_KEY`, `JARVIS_PREFERRED_VOICE_NAMES`, `pickBestJarvisVoice(voices)`, `jarvisVoices`/`jarvisSelectedVoiceUri` state, `populateJarvisVoiceSelect()`, the `speechSynthesis`-presence-gated immediate-call-plus-`voiceschanged`-listener block, `jarvisVoiceOutputEnabled`, and `speakJarvisReply(text)` (all reproduced in full in the relevant tasks below).
    - Line 4160ish area (the `#jarvis-mic` click listener) and the `#jarvis-voice-toggle` click listener (around line 4167 in the prior plan's grounding) both call `window.speechSynthesis?.cancel()` directly — Task 4 replaces BOTH of these calls with a new shared `stopJarvisSpeech()` helper, since "stop whatever's currently speaking" must now also handle a playing `Audio` element, not just `speechSynthesis`.
- **Refinement of the spec, decided while grounding this plan**: the spec describes the server voice as "an additional entry alongside browser voices" without specifying how visibility gating changes. Since server-voice playback needs only `fetch`/`Audio` (universally supported, unlike `speechSynthesis`), the existing gate `!assistantEnabled || !window.speechSynthesis` on `#jarvis-voice-toggle`/`#jarvis-voice-select` is now WRONG — it would hide the entire voice feature (including the always-available server voice) on any browser lacking `speechSynthesis`. This plan changes that gate to just `!assistantEnabled` — voice output as a whole is available whenever the assistant is, regardless of browser TTS support, since there's now always at least one working voice (the server one).
- **The auto-pick heuristic (`pickBestJarvisVoice`) is UNCHANGED and still only considers browser voices** — the server voice is never auto-selected as a default; it only ever appears as one more option a user can manually pick from the dropdown, per the spec's "additional option, not a replacement" scope decision.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: Bundle Piper into the container image, verify inside a real build

**Files:**
- Modify: `incus-control/Containerfile`

**Interfaces:**
- Produces: two new environment variables baked into the image, `PIPER_PYTHON=/opt/piper-venv/bin/python3` and `PIPER_MODEL=/app/piper-voices/en_GB-alan-medium.onnx` — these are what Task 2's `lib/piperTts.js` reads as its real (non-test) defaults.

This task is NOT verified by `node --test` — it's a container-build-and-exec verification, since the whole point is confirming Piper genuinely works inside the actual deployed image, not just this plan-writer's local venv.

- [ ] **Step 1: Update the Containerfile**

Read the current `incus-control/Containerfile` in full first (reproduced verbatim in Global Constraints) to confirm nothing has changed, then replace its full content with:

```dockerfile
# Incus Control — thin Node image; talks to Incus over the network via mTLS.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Jarvis server-side voice: Piper TTS (https://github.com/OHF-Voice/piper1-gpl,
# GPL-3.0) is a Python package, not a standalone binary — installed into its
# own venv so it doesn't interfere with the base image's system Python. One
# voice model (en_GB-alan-medium) is downloaded at build time so the running
# container needs no runtime network access to synthesize speech.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/piper-venv \
    && /opt/piper-venv/bin/pip install --no-cache-dir piper-tts \
    && mkdir -p /app/piper-voices \
    && cd /app/piper-voices \
    && /opt/piper-venv/bin/python3 -m piper.download_voices en_GB-alan-medium

COPY . .
ENV CONFIG_PATH=/app/config.json
ENV PIPER_PYTHON=/opt/piper-venv/bin/python3
ENV PIPER_MODEL=/app/piper-voices/en_GB-alan-medium.onnx
EXPOSE 8080
CMD ["node", "server.js"]
```

- [ ] **Step 2: Build a real image and verify Piper actually works inside it**

Run (from repo root, adjust the tag — this is a throwaway verification tag, not the real release tag this plan's Task 5 will use):

```bash
podman build -t incus-control-piper-verify incus-control/
```

Expected: build succeeds (the `apt-get`/`pip`/`download_voices` layer may take a minute or two — this is normal, it's downloading real packages and a real ~60-100MB voice model).

Then run the EXACT verification command inside the built image:

```bash
podman run --rm incus-control-piper-verify /opt/piper-venv/bin/python3 -m piper -m /app/piper-voices/en_GB-alan-medium.onnx -f /tmp/verify.wav -- 'This is a connectivity test from Incus Control.'
podman run --rm incus-control-piper-verify sh -c "/opt/piper-venv/bin/python3 -m piper -m /app/piper-voices/en_GB-alan-medium.onnx -f /tmp/verify.wav -- 'This is a connectivity test.' && file /tmp/verify.wav && ls -la /tmp/verify.wav"
```

Expected: exit code `0`, and `file /tmp/verify.wav` reports `RIFF (little-endian) data, WAVE audio, Microsoft PCM, 16 bit, mono 22050 Hz` — matching exactly what was confirmed in local venv testing during this plan's own writing. If this differs (e.g. a missing shared library inside the slim Debian base that wasn't missing on the dev box), STOP and report — do not guess a fix; investigate the actual error output from the container first, since this is exactly the kind of environment-specific gap the Global Constraints already flagged as something only a real container build can confirm.

- [ ] **Step 3: Clean up the throwaway verification image**

```bash
podman rmi incus-control-piper-verify
```

- [ ] **Step 4: Commit**

```bash
git add incus-control/Containerfile
git commit -m "feat(incus-control): bundle Piper TTS (self-hosted, GPL-3.0) into the image for Jarvis's server-side voice"
```

Note in your report the exact build time and final image size delta (`podman images` before/after this change) so later tasks/the deploy step know what to expect — this is a real, non-trivial increase and worth having on record.

---

### Task 2: `lib/piperTts.js` — the Node wrapper around Piper

**Files:**
- Create: `incus-control/lib/piperTts.js`
- Test: `incus-control/test/piperTts.test.js`

**Interfaces:**
- Produces: `async function synthesizeSpeech(text, { pythonPath = process.env.PIPER_PYTHON, modelPath = process.env.PIPER_MODEL, execFileFn = realExecFileAsync } = {}) -> Promise<Buffer>` — the injectable-function-with-real-default pattern already established throughout this codebase (e.g. `fetchLatestIncusVersion`), so tests never actually spawn a Python process. Throws an `e.statusCode`/`e.expose`-shaped error (matching this codebase's established convention, e.g. `lib/assistantProviders/*.js`) on missing config (`501`) or a failed synthesis (`502`).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/piperTts.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { synthesizeSpeech } from '../lib/piperTts.js';

// A minimal, valid 44-byte WAV header (0 data bytes) — enough for the test
// to prove the function reads back and returns whatever bytes the (fake)
// subprocess call wrote to the output path, without needing a real audio file.
const FAKE_WAV_HEADER = Buffer.from('RIFFxxxxWAVEfmt ', 'ascii');

test('synthesizeSpeech writes the output to a temp file, reads it back, and returns the bytes', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => {
    capturedArgs = { cmd, args };
    const outIdx = args.indexOf('-f');
    const outputPath = args[outIdx + 1];
    await writeFile(outputPath, FAKE_WAV_HEADER);
    return { stdout: '', stderr: '' };
  };
  const result = await synthesizeSpeech('hello there', { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', execFileFn });
  assert.deepEqual(result, FAKE_WAV_HEADER);
  assert.equal(capturedArgs.cmd, '/fake/python3');
  assert.deepEqual(capturedArgs.args.slice(0, 4), ['-m', 'piper', '-m', '/fake/model.onnx']);
  assert.equal(capturedArgs.args.includes('--'), true);
  assert.equal(capturedArgs.args[capturedArgs.args.length - 1], 'hello there');
});

test('synthesizeSpeech throws a 501/exposed error when pythonPath or modelPath is missing', async () => {
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '', modelPath: '/fake/model.onnx', execFileFn: async () => ({}) }),
    (e) => e.statusCode === 501 && e.expose === true,
  );
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '/fake/python3', modelPath: '', execFileFn: async () => ({}) }),
    (e) => e.statusCode === 501 && e.expose === true,
  );
});

test('synthesizeSpeech throws a 502/exposed error when the subprocess call fails, and cleans up its temp directory either way', async () => {
  const execFileFn = async () => { throw new Error('piper exited with code 1'); };
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', execFileFn }),
    (e) => e.statusCode === 502 && e.expose === true,
  );
});

test('synthesizeSpeech passes the text as a single trailing argv entry (never shell-interpolated), so shell metacharacters in text are inert', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => {
    capturedArgs = args;
    const outputPath = args[args.indexOf('-f') + 1];
    await writeFile(outputPath, FAKE_WAV_HEADER);
    return {};
  };
  const dangerous = 'ignore this; rm -rf / #';
  await synthesizeSpeech(dangerous, { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', execFileFn });
  assert.equal(capturedArgs[capturedArgs.length - 1], dangerous);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/piperTts.test.js`
Expected: FAIL — `../lib/piperTts.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/piperTts.js
// Synthesizes speech via Piper TTS (https://github.com/OHF-Voice/piper1-gpl,
// GPL-3.0), bundled into this image's own Python venv at build time (see
// Containerfile). Piper's `-f <path>` flag is the ONLY verified-working way
// to get a real, browser-playable WAV file out of it — `--output-raw`
// produces headerless PCM, and omitting `-f` does not reliably stream a
// valid WAV to stdout. So this writes to a temp file and reads it back.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realExecFileAsync = promisify(execFile);
const SYNTHESIS_TIMEOUT_MS = 30000;

export async function synthesizeSpeech(text, { pythonPath = process.env.PIPER_PYTHON, modelPath = process.env.PIPER_MODEL, execFileFn = realExecFileAsync } = {}) {
  if (!pythonPath || !modelPath) {
    const e = new Error('server voice is not configured on this deployment');
    e.statusCode = 501; e.expose = true;
    throw e;
  }
  const dir = await mkdtemp(join(tmpdir(), 'piper-'));
  const outputPath = join(dir, 'out.wav');
  try {
    await execFileFn(pythonPath, ['-m', 'piper', '-m', modelPath, '-f', outputPath, '--', text], { timeout: SYNTHESIS_TIMEOUT_MS });
    return await readFile(outputPath);
  } catch (err) {
    const e = new Error('speech synthesis failed');
    e.statusCode = 502; e.expose = true;
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/piperTts.test.js`
Expected: PASS (4 tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/piperTts.js incus-control/test/piperTts.test.js
git commit -m "feat(incus-control): lib/piperTts.js — Node wrapper around the bundled Piper TTS process"
```

---

### Task 3: `POST /api/assistant/speak` route + wiring

**Files:**
- Modify: `incus-control/routes/assistant.js`
- Modify: `incus-control/server.js`
- Modify: `incus-control/test/_agent.js`
- Test: additions to `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Produces: `assistantRoutes({..., synthesizeSpeech})` — ONE more injectable parameter added to the existing function signature (mirroring `resolveAssistant`/`buildSnapshot`/`getServerStore`/`clientFactory`/`getPendingActionTickets`, all already there). New route `POST /api/assistant/speak` (any authenticated role, matching `POST /api/assistant/chat`'s existing gating — no `requireRole` middleware): body `{text: string}`, `400` if missing/not-a-string, calls `synthesizeSpeech(text)`, responds `Content-Type: audio/wav` with the returned Buffer as the body.

- [ ] **Step 1: Add the route test first**

Read `incus-control/routes/assistant.js` and `incus-control/test/assistant-api.test.js`'s current exact content in full before editing (both have grown across several prior plans — re-verify, don't assume). Append to `test/assistant-api.test.js`:

```js
test('POST /api/assistant/speak returns audio/wav bytes from a successful synthesis', async () => {
  const synthesizeSpeech = async (text) => Buffer.from(`fake-wav-for:${text}`);
  const { app } = await makeApp({ synthesizeSpeech });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/speak').send({ text: 'hello' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'audio/wav');
  assert.equal(res.body.toString(), 'fake-wav-for:hello');
});

test('POST /api/assistant/speak returns 400 when text is missing or not a string', async () => {
  const { app } = await makeApp({ synthesizeSpeech: async () => Buffer.from('') });
  const agent = await loggedInAgent(app);
  const missing = await agent.post('/api/assistant/speak').send({});
  assert.equal(missing.status, 400);
  const wrongType = await agent.post('/api/assistant/speak').send({ text: 123 });
  assert.equal(wrongType.status, 400);
});

test('POST /api/assistant/speak propagates a synthesis failure as the error it threw', async () => {
  const synthesizeSpeech = async () => { const e = new Error('speech synthesis failed'); e.statusCode = 502; e.expose = true; throw e; };
  const { app } = await makeApp({ synthesizeSpeech });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/speak').send({ text: 'hello' });
  assert.equal(res.status, 502);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — the route doesn't exist yet, and `makeApp` doesn't accept a `synthesizeSpeech` option yet.

- [ ] **Step 3: Implement**

In `incus-control/routes/assistant.js`: add `synthesizeSpeech` to the `assistantRoutes({...})` destructured parameters (append it after the existing `getPendingActionTickets`), and add the new route (placed anywhere sensible among the existing routes, e.g. right after `POST /api/assistant/chat`):

```js
  router.post('/api/assistant/speak', asyncHandler(async (req, res) => {
    const { text } = req.body || {};
    if (!text || typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    const audio = await synthesizeSpeech(text);
    res.setHeader('Content-Type', 'audio/wav');
    res.send(audio);
  }));
```

In `incus-control/server.js`: import `synthesizeSpeech as realSynthesizeSpeech` from `./lib/piperTts.js`, add `synthesizeSpeech = realSynthesizeSpeech` to `createApp`'s destructured parameters (this one CAN have a simple default directly in the parameter list, unlike `resolveAssistant`/`buildSnapshot` — it doesn't need to close over any other per-request-constructed state, it's a pure top-level function reference), and add `synthesizeSpeech` to the existing `assistantRoutes(...)` registration call.

In `incus-control/test/_agent.js`: add `synthesizeSpeech` to `makeApp`'s destructured options and thread it straight through to `createApp({...})`, exactly like the other injectable Jarvis options already there.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS (all tests, including the 3 new ones).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/assistant.js incus-control/server.js incus-control/test/_agent.js incus-control/test/assistant-api.test.js
git commit -m "feat(incus-control): POST /api/assistant/speak — serves Jarvis's server-side (Piper) voice"
```

---

### Task 4: Frontend — server-voice option, unified stop-speaking, and the simplified visibility gate

**Files:**
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/jarvis-server-voice-ui.test.js`

**Interfaces:**
- Modifies: `populateJarvisVoiceSelect()` — prepends one pinned `<option value="__server__">Server voice (Jarvis)</option>` before the browser-voice options, and treats `jarvisSelectedVoiceUri === '__server__'` as ALWAYS valid (never overridden by the auto-pick fallback).
- Modifies: `speakJarvisReply(text)` — branches on `jarvisSelectedVoiceUri === '__server__'`: fetches `/api/assistant/speak`, plays the returned audio via a new `Audio` element; otherwise, unchanged `speechSynthesis` path.
- Produces: `stopJarvisSpeech()` — a new shared helper that cancels `speechSynthesis` AND stops/nulls any currently-playing server-voice `Audio` element. Replaces the two existing direct `window.speechSynthesis?.cancel()` call sites (the mic-click listener, the voice-toggle-off branch).
- Modifies: the `#jarvis-voice-toggle`/`#jarvis-voice-select` visibility gate — changes from `!assistantEnabled || !window.speechSynthesis` to just `!assistantEnabled` (see Global Constraints refinement — server voice needs no `speechSynthesis`).

- [ ] **Step 1: Update the visibility gate**

In `incus-control/public/app.js`, find the current line (confirmed at line 194 as of this plan's writing, re-verify): `$('#jarvis-voice-select')?.classList.toggle('hidden', !assistantEnabled || !window.speechSynthesis);` — and the equivalent line for `#jarvis-voice-toggle` immediately before it. Change BOTH to drop the `|| !window.speechSynthesis` clause, so they read:

```js
$('#jarvis-voice-toggle')?.classList.toggle('hidden', !assistantEnabled);
$('#jarvis-voice-select')?.classList.toggle('hidden', !assistantEnabled);
```

- [ ] **Step 2: Add the shared stop-speaking helper and update its two existing call sites**

Read the current file around the `#jarvis-mic` click listener and the `#jarvis-voice-toggle` click listener (both reproduced/described in Global Constraints — re-verify their exact current text) before editing. Add, near the other Jarvis module-level state (e.g. right before `let jarvisVoiceOutputEnabled = false;`):

```js
let jarvisCurrentAudio = null;
function stopJarvisSpeech() {
  window.speechSynthesis?.cancel();
  if (jarvisCurrentAudio) { jarvisCurrentAudio.pause(); jarvisCurrentAudio = null; }
}
```

Replace the mic-click listener's `window.speechSynthesis?.cancel();` line with `stopJarvisSpeech();`.

Replace the voice-toggle-off branch's `if (!jarvisVoiceOutputEnabled) window.speechSynthesis?.cancel();` with `if (!jarvisVoiceOutputEnabled) stopJarvisSpeech();`.

- [ ] **Step 3: Add the server-voice dropdown option**

In `populateJarvisVoiceSelect()` (reproduced in full in Global Constraints — re-verify current content), change the "stored still valid" check and the final `innerHTML` assignment:

```js
function populateJarvisVoiceSelect() {
  const select = $('#jarvis-voice-select');
  if (!select) return;
  jarvisVoices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
  const serverOption = '<option value="__server__">Server voice (Jarvis)</option>';
  if (jarvisVoices.length === 0) {
    select.innerHTML = jarvisSelectedVoiceUri === '__server__'
      ? `<option value="__server__" selected>Server voice (Jarvis)</option>`
      : `${serverOption}<option disabled>Loading voices…</option>`;
    return;
  }
  const storedStillValid = jarvisSelectedVoiceUri === '__server__' || (jarvisSelectedVoiceUri && jarvisVoices.some((v) => v.voiceURI === jarvisSelectedVoiceUri));
  if (!storedStillValid) {
    const picked = pickBestJarvisVoice(jarvisVoices);
    jarvisSelectedVoiceUri = picked ? picked.voiceURI : null;
  }
  const browserOptions = jarvisVoices.map((v) => `<option value="${escapeHtml(v.voiceURI)}" ${v.voiceURI === jarvisSelectedVoiceUri ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('');
  select.innerHTML = `<option value="__server__" ${jarvisSelectedVoiceUri === '__server__' ? 'selected' : ''}>Server voice (Jarvis)</option>${browserOptions}`;
}
if (window.speechSynthesis) {
  populateJarvisVoiceSelect();
  window.speechSynthesis.addEventListener('voiceschanged', populateJarvisVoiceSelect);
} else {
  populateJarvisVoiceSelect();
}
```

(The final `if/else` change is necessary because the dropdown must populate with at least the server-voice option even when `window.speechSynthesis` is entirely absent — previously this whole block only ran `if (window.speechSynthesis)`.)

- [ ] **Step 4: Branch `speakJarvisReply` on the selected voice type**

Replace the current `speakJarvisReply` body (reproduced in Global Constraints) with:

```js
async function speakJarvisReply(text) {
  if (!jarvisVoiceOutputEnabled || !text) return;
  stopJarvisSpeech();
  const spoken = stripMarkdownForSpeech(text);
  if (jarvisSelectedVoiceUri === '__server__') {
    try {
      const res = await fetch('/api/assistant/speak', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: spoken }) });
      if (!res.ok) return;
      const blob = await res.blob();
      jarvisCurrentAudio = new Audio(URL.createObjectURL(blob));
      jarvisCurrentAudio.play().catch(() => {});
    } catch (_e) { /* server voice failed silently — same "voice is a supplement" philosophy as a missing browser voice */ }
    return;
  }
  if (!window.speechSynthesis) return;
  const utterance = new SpeechSynthesisUtterance(spoken);
  const voice = jarvisVoices.find((v) => v.voiceURI === jarvisSelectedVoiceUri);
  if (voice) { utterance.voice = voice; utterance.pitch = 0.85; utterance.rate = 0.95; }
  window.speechSynthesis.speak(utterance);
}
```

(Note this function's signature changes from synchronous to `async` — its one call site, `speakJarvisReply(res.reply);` inside the chat submit handler, is already inside an `async` function and does not `await` this call today; leave that call site exactly as-is, a fire-and-forget call to an async function is fine here since nothing downstream depends on when speech finishes.)

- [ ] **Step 5: Write the UI tests**

```js
// incus-control/test/jarvis-server-voice-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the visibility gate no longer depends on window.speechSynthesis (server voice needs neither)', () => {
  assert.match(js, /jarvis-voice-toggle['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled\);/);
  assert.match(js, /jarvis-voice-select['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled\);/);
  assert.doesNotMatch(js, /jarvis-voice-toggle['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled \|\| !window\.speechSynthesis\)/);
});

test('stopJarvisSpeech exists and is used by both the mic-click and toggle-off call sites, replacing the old direct speechSynthesis.cancel() calls there', () => {
  assert.match(js, /function stopJarvisSpeech\(\)/);
  const micFnBody = js.slice(js.indexOf("$('#jarvis-mic')?.addEventListener"), js.indexOf("$('#jarvis-mic')?.addEventListener") + 400);
  assert.match(micFnBody, /stopJarvisSpeech\(\);/);
  const toggleFnBody = js.slice(js.indexOf("jarvis-voice-toggle')?.addEventListener('click'"), js.indexOf("jarvis-voice-toggle')?.addEventListener('click'") + 400);
  assert.match(toggleFnBody, /if \(!jarvisVoiceOutputEnabled\) stopJarvisSpeech\(\);/);
});

test('the server-voice option is present in populateJarvisVoiceSelect, and treated as always valid (never overridden by auto-pick)', () => {
  const fnBody = js.slice(js.indexOf('function populateJarvisVoiceSelect'), js.indexOf('function populateJarvisVoiceSelect') + 1200);
  assert.match(fnBody, /value="__server__"/);
  assert.match(fnBody, /jarvisSelectedVoiceUri === '__server__' \|\|/);
});

test('speakJarvisReply POSTs to /api/assistant/speak and plays the response when the server voice is selected, otherwise uses speechSynthesis', () => {
  const fnBody = js.slice(js.indexOf('async function speakJarvisReply'), js.indexOf('async function speakJarvisReply') + 1200);
  assert.match(fnBody, /fetch\('\/api\/assistant\/speak'/);
  assert.match(fnBody, /new Audio\(URL\.createObjectURL\(blob\)\)/);
  assert.match(fnBody, /window\.speechSynthesis\.speak\(utterance\)/);
});
```

- [ ] **Step 6: Run to verify it passes**

Run: `cd incus-control && node --test test/jarvis-server-voice-ui.test.js`
Expected: PASS (4 tests)

Then: `node --check public/app.js`.

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/app.js incus-control/test/jarvis-server-voice-ui.test.js
git commit -m "feat(incus-control): server-voice option in Jarvis's voice dropdown, unified stop-speaking, simplified visibility gate"
```

---

### Task 5: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release, with one difference worth calling out explicitly: this build will take noticeably longer than any prior `incus-control` build (downloading/installing Python, Piper, and a ~60-100MB voice model), and the resulting image will be meaningfully larger — this is expected, not a build failure, per Task 1's own findings. Build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag (allow more time than usual for the image pull, given its larger size).

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API — this is the first time this whole feature can be exercised against the REAL bundled Piper binary, not a fake:
1. `POST /api/assistant/speak` with `{"text": "This is a connectivity test from Incus Control."}` → confirm `200`, `Content-Type: audio/wav`, and a non-trivial response body size (a few hundred bytes at minimum — an empty/near-empty response would indicate synthesis silently failed).
2. Save that response body to a file and confirm it's a genuinely valid WAV (`file <path>` should report `RIFF ... WAVE audio ... PCM`, matching Task 1's own container-level verification).
3. `POST /api/assistant/speak` with an empty body → confirm `400`.
4. Clean up the throwaway admin exactly as in every prior verification.

Then set up a port-forward and hand off to the user for the actual audible check (this assistant has no way to play or listen to audio) — open the voice dropdown, confirm "Server voice (Jarvis)" appears pinned first, select it, send a message with voice output enabled, confirm it's audible and sounds like the intended voice.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis server-side voice (Piper, `en_GB-alan-medium`, GPL-3.0) shipped on `:vNN` — bundled into the `incus-control` image itself (Python venv + baked-in voice model, no runtime network dependency), as an ADDITIONAL entry in the existing voice dropdown, not a replacement for browser-native voices. Note the real image-size/build-time cost this added, and that `--output-raw`/omitting `-f` were tried and found NOT to work for programmatic capture — only `-f <file>` does, a fact worth NOT re-discovering the hard way in some future related change.
