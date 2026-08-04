# Incus Control — Assistant: Multi-Provider Support — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generalize the log-explanation feature (shipped on `:v64`, Anthropic-only) to support OpenAI, Google Gemini, and local Ollama, one active provider at a time, selected by configuration — per the approved design spec.

**Architecture:** Extract the existing Anthropic call into its own provider module; add sibling OpenAI and Gemini modules; rewrite `lib/assistant.js` from a one-shot function into a `createAssistant(...)` factory (matching this codebase's established `createXStore`/`createIncusClient` pattern) that resolves provider/model/credentials once at construction and exposes `{ enabled, explainText({text, kind}) }`; Ollama reuses the OpenAI module with a different `baseUrl` and no real API key, not a fourth bespoke integration.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-04-incus-control-assistant-multi-provider-design.md` — read it once before starting.
- **Verified against the actual currently-shipped code before this plan was written** (not assumed from the earlier design session, which initially got this wrong): `routes/assistant.js` currently is `assistantRoutes({ getAssistantApiKey, explainText })`, where `explainText({ apiKey, text, kind })` still takes `apiKey` per-call. `server.js`'s `createApp` currently has `assistantApiKey = process.env.ANTHROPIC_API_KEY || ''` and `explainText = realExplainText` as separate parameters, and registers `assistantRoutes({ getAssistantApiKey: () => assistantApiKey, explainText })`. `test/_agent.js`'s `makeApp` currently has `assistantApiKey`/`explainText` as two separate caller-facing options, passed straight through to `createApp`. **All three of these must change** in this plan — they are not already shaped for the factory design.
- `lib/assistant.js`'s CURRENT content (to be refactored, not deleted-and-rewritten from scratch — the Anthropic logic within it becomes `lib/assistantProviders/anthropic.js`) is: a `MODEL` constant (`claude-haiku-4-5-20251001`, already corrected once from a retired placeholder), a `SYSTEM_PROMPTS`/`DEFAULT_SYSTEM_PROMPT` pair (kind-based prompt selection — this logic is PROVIDER-AGNOSTIC and moves to the new factory in `lib/assistant.js`, not into `anthropic.js`), and the `explainText` function itself (the HTTP call — this becomes `anthropic.js`'s `send`).
- **Per-provider default model identifiers in this plan (`gpt-4o-mini` for OpenAI, `gemini-2.0-flash` for Gemini, `llama3.1` for Ollama) are UNVERIFIED PLACEHOLDERS**, exactly like the original Anthropic model was — this plan cannot call any of these live APIs to confirm current model catalogs. Each provider module's default model constant must carry the same "confirm against the provider's current model list" code-comment flag the Anthropic module already uses, and the new `ASSISTANT_MODEL` env var exists specifically so a wrong default doesn't require a code change to fix.
- **Ollama has no universally-correct default model** (it depends entirely on what the operator has pulled locally) — its fallback constant (`llama3.1`) should be flagged even more explicitly than the cloud providers' as "you almost certainly need to override this via `ASSISTANT_MODEL` to match what you've actually pulled."
- Every provider module's `send({ apiKey, baseUrl, model, system, text, fetchFn })` signature is IDENTICAL across all three files, even though a given provider may not use every parameter (e.g. Anthropic's endpoint is fixed regardless of `baseUrl` unless explicitly overridden) — this uniformity is what lets `lib/assistant.js`'s factory dispatch without per-provider special-casing beyond picking which module to call.
- An invalid/unrecognized `ASSISTANT_PROVIDER` value (including typos) must resolve to `enabled: false`, never a startup crash.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: `lib/assistantProviders/anthropic.js` — extract the existing integration

**Files:**
- Create: `incus-control/lib/assistantProviders/anthropic.js`
- Test: `incus-control/test/assistant-provider-anthropic.test.js`
- (`lib/assistant.js` itself is NOT modified in this task — Task 4 does the factory rewrite that actually wires this new module in. This task only extracts the HTTP-call logic into its new shape and proves it independently.)

**Interfaces:**
- Produces: `async function send({ apiKey, baseUrl, model, system, text, fetchFn = fetch })` — identical request/response handling to the current `lib/assistant.js`'s `explainText`, MINUS the `kind`-to-system-prompt resolution (the caller now passes the already-resolved `system` string directly, since that resolution is provider-agnostic and moves to the factory in Task 4). `baseUrl` is accepted for interface uniformity with the other provider modules but Anthropic's endpoint is fixed (`https://api.anthropic.com/v1/messages`) unless `baseUrl` is explicitly provided, in which case use `` `${baseUrl}/v1/messages` `` instead (this makes the module technically overridable without ever needing it in practice for real Anthropic usage). Same error-shape convention (`e.statusCode`, `e.expose = true`) as the current code.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-provider-anthropic.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { send } from '../lib/assistantProviders/anthropic.js';

test('send posts to the Anthropic Messages API with the right headers/body and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Explanation here.' }] }) };
  };
  const result = await send({ apiKey: 'sk-test', model: 'claude-haiku-4-5-20251001', system: 'You explain logs.', text: 'log line', fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].opts.headers['x-api-key'], 'sk-test');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.model, 'claude-haiku-4-5-20251001');
  assert.equal(body.system, 'You explain logs.');
  assert.equal(body.messages[0].content, 'log line');
});

test('a custom baseUrl is respected', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  await send({ apiKey: 'sk-test', baseUrl: 'https://my-proxy.example', model: 'm', system: 's', text: 't', fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1/messages');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', text: 't', fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid x-api-key/.test(e.message),
  );
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-provider-anthropic.test.js`
Expected: FAIL — `../lib/assistantProviders/anthropic.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/assistantProviders/anthropic.js
// Anthropic Messages API. No SDK dependency — see lib/simplestreams.js for
// this codebase's established plain-fetch pattern for third-party APIs.

export async function send({ apiKey, baseUrl, model, system, text, fetchFn = fetch }) {
  const url = baseUrl ? `${baseUrl}/v1/messages` : 'https://api.anthropic.com/v1/messages';
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1024, system, messages: [{ role: 'user', content: text }] }),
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

Run: `cd incus-control && node --test test/assistant-provider-anthropic.test.js`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/assistantProviders/anthropic.js incus-control/test/assistant-provider-anthropic.test.js
git commit -m "feat(incus-control): extract Anthropic call into its own provider module"
```

---

### Task 2: `lib/assistantProviders/openai.js` — new adapter (also serves Ollama)

**Files:**
- Create: `incus-control/lib/assistantProviders/openai.js`
- Test: `incus-control/test/assistant-provider-openai.test.js`

**Interfaces:**
- Produces: `async function send({ apiKey, baseUrl, model, system, text, fetchFn = fetch })` — same signature as `anthropic.js`. `POST {baseUrl || 'https://api.openai.com/v1'}/chat/completions`, header `Authorization: Bearer ${apiKey}` (when `apiKey` is falsy/empty — the Ollama case — omit the header entirely rather than sending `Bearer undefined`/`Bearer `), body `{ model, max_tokens: 1024, messages: [{ role: 'system', content: system }, { role: 'user', content: text }] }`. Response parsed from `choices[0].message.content`. Same error-shape convention as `anthropic.js` (`e.statusCode`, `e.expose = true`), with the error message sourced from `json.error.message` if present (matching OpenAI's documented error envelope shape).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-provider-openai.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { send } from '../lib/assistantProviders/openai.js';

test('send posts to the OpenAI chat/completions API with the right headers/body and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'Explanation here.' } }] }) }; };
  const result = await send({ apiKey: 'sk-test', model: 'gpt-4o-mini', system: 'You explain logs.', text: 'log line', fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-test');
  const body = JSON.parse(calls[0].opts.body);
  assert.deepEqual(body.messages, [{ role: 'system', content: 'You explain logs.' }, { role: 'user', content: 'log line' }]);
});

test('a custom baseUrl is respected (this is how Ollama is served by this same module)', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await send({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', text: 't', fetchFn });
  assert.equal(calls[0], 'http://ollama.local:11434/v1/chat/completions');
});

test('an empty/falsy apiKey omits the Authorization header entirely (the Ollama case)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await send({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', text: 't', fetchFn });
  assert.equal('Authorization' in calls[0].headers, false);
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid api key' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', text: 't', fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid api key/.test(e.message),
  );
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-provider-openai.test.js`
Expected: FAIL — `../lib/assistantProviders/openai.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/assistantProviders/openai.js
// OpenAI chat/completions API. Also serves local Ollama instances, which
// expose an OpenAI-compatible endpoint — Ollama is just this same module
// pointed at a local baseUrl with no real apiKey, not a separate integration.

export async function send({ apiKey, baseUrl, model, system, text, fetchFn = fetch }) {
  const url = `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: 'system', content: system }, { role: 'user', content: text }] }),
  });
  const json = await res.json();
  if (!res.ok) {
    const e = new Error((json && json.error && json.error.message) || `OpenAI-compatible API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  return (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '';
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-provider-openai.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/assistantProviders/openai.js incus-control/test/assistant-provider-openai.test.js
git commit -m "feat(incus-control): OpenAI-compatible provider module (serves OpenAI and Ollama)"
```

---

### Task 3: `lib/assistantProviders/gemini.js` — new adapter

**Files:**
- Create: `incus-control/lib/assistantProviders/gemini.js`
- Test: `incus-control/test/assistant-provider-gemini.test.js`

**Interfaces:**
- Produces: `async function send({ apiKey, baseUrl, model, system, text, fetchFn = fetch })` — same signature. `POST {baseUrl || 'https://generativelanguage.googleapis.com/v1beta'}/models/{model}:generateContent?key={apiKey}` (the API key is a QUERY PARAMETER for Gemini, not a header — this is a genuine, documented difference from the other two providers, not an inconsistency to "fix"). Body: `{ system_instruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text }] }] }`. Response parsed from `candidates[0].content.parts[0].text`. Same error-shape convention, with the error message sourced from `json.error.message` if present (matching Gemini's documented error envelope shape, which nests similarly to OpenAI's).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-provider-gemini.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { send } from '../lib/assistantProviders/gemini.js';

test('send posts to the Gemini generateContent API with the key as a query param and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Explanation here.' }] } }] }) }; };
  const result = await send({ apiKey: 'ai-key', model: 'gemini-2.0-flash', system: 'You explain logs.', text: 'log line', fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=ai-key');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.system_instruction.parts[0].text, 'You explain logs.');
  assert.equal(body.contents[0].parts[0].text, 'log line');
});

test('a custom baseUrl is respected', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  await send({ apiKey: 'k', baseUrl: 'https://my-proxy.example/v1beta', model: 'm', system: 's', text: 't', fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1beta/models/m:generateContent?key=k');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', text: 't', fetchFn }),
    (e) => e.statusCode === 400 && e.expose === true && /API key not valid/.test(e.message),
  );
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-provider-gemini.test.js`
Expected: FAIL — `../lib/assistantProviders/gemini.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/assistantProviders/gemini.js
// Google Gemini generateContent API. Note: the API key is a query parameter
// here, not a header — a genuine, documented difference from the other two
// providers, not an inconsistency to normalize away.

export async function send({ apiKey, baseUrl, model, system, text, fetchFn = fetch }) {
  const base = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
  const url = `${base}/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ system_instruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text }] }] }),
  });
  const json = await res.json();
  if (!res.ok) {
    const e = new Error((json && json.error && json.error.message) || `Gemini API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  return (json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts && json.candidates[0].content.parts[0] && json.candidates[0].content.parts[0].text) || '';
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-provider-gemini.test.js`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/assistantProviders/gemini.js incus-control/test/assistant-provider-gemini.test.js
git commit -m "feat(incus-control): Gemini provider module"
```

---

### Task 4: Rewrite `lib/assistant.js` as a `createAssistant(...)` factory

**Files:**
- Modify: `incus-control/lib/assistant.js` (full rewrite of its exports — the file itself stays, its contents change substantially)
- Modify: `incus-control/test/assistant.test.js` (this file currently tests the OLD one-shot `explainText` export directly against a fake `fetchFn` — it must be rewritten to test the NEW `createAssistant` factory instead; the old direct-HTTP-call test coverage for Anthropic specifically now lives in `test/assistant-provider-anthropic.test.js`, Task 1)

**Interfaces:**
- Consumes: `send` from each of `./assistantProviders/anthropic.js`, `./assistantProviders/openai.js`, `./assistantProviders/gemini.js` (Tasks 1-3).
- Produces: `createAssistant({ provider, apiKey, baseUrl, model }) -> { enabled: boolean, explainText: async ({ text, kind }) => string }`.
  - `enabled` is `true` iff `provider` is one of `'anthropic' | 'openai' | 'gemini' | 'ollama'` AND that provider's required credential is present: `anthropic`/`openai`/`gemini` require a truthy `apiKey`; `ollama` requires a truthy `baseUrl` (it does NOT require `apiKey`). Any other `provider` value (including `undefined`/empty string/a typo) yields `enabled: false`.
  - `explainText({ text, kind })` resolves the `kind`-based system prompt (the SAME `SYSTEM_PROMPTS`/`DEFAULT_SYSTEM_PROMPT` logic currently in `lib/assistant.js`, moved here unchanged — this logic is provider-agnostic and does not move into any provider module), resolves which `send` function to call and which default `model` to use if none was passed to `createAssistant`, then calls that provider's `send({ apiKey, baseUrl, model, system, text })`. Calling `explainText` when `enabled` is `false` should still work mechanically (it would just fail with whatever error the underlying `send` call produces given empty/missing credentials) — the ROUTE layer (Task 5) is responsible for checking `enabled` before ever calling `explainText`, matching Phase 1's existing pattern of checking a boolean before doing the expensive/networked thing.
  - Provider resolution table: `'anthropic'` → `anthropic.js`'s `send`, default model `'claude-haiku-4-5-20251001'` (already-confirmed-current, per Task 1's carried-over constant — do not mark this one as unverified, it was already fixed). `'openai'` → `openai.js`'s `send` with `apiKey`/`baseUrl` passed through as given, default model `'gpt-4o-mini'` (UNVERIFIED placeholder — flag with a code comment). `'gemini'` → `gemini.js`'s `send`, default model `'gemini-2.0-flash'` (UNVERIFIED placeholder — flag with a code comment). `'ollama'` → `openai.js`'s `send` (the same module as real OpenAI) but with `apiKey` forced to `''` regardless of what was passed to `createAssistant` (Ollama's compatible endpoint doesn't need one) and `baseUrl` set to `` `${baseUrl}/v1` `` (the `baseUrl` given to `createAssistant` for the `ollama` provider is the bare Ollama server address, e.g. `http://ollama.local:11434` — the `/v1` suffix for its OpenAI-compatible path is added here, not required from the caller), default model `'llama3.1'` (UNVERIFIED and provider-specific to whatever the operator has actually pulled locally — flag this one's comment even more explicitly than the cloud providers').
  - `model` passed to `createAssistant(...)` (i.e. the resolved `ASSISTANT_MODEL` env var, if set) always overrides whichever per-provider default would otherwise apply, for all 4 provider values.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant.test.js — REPLACES the current content, which tested the old one-shot explainText directly
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistant } from '../lib/assistant.js';

test('enabled is true only for a recognized provider with its required credential present', () => {
  assert.equal(createAssistant({ provider: 'anthropic', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'anthropic', apiKey: '' }).enabled, false);
  assert.equal(createAssistant({ provider: 'openai', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'gemini', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'ollama', baseUrl: 'http://x:11434' }).enabled, true); // no apiKey needed
  assert.equal(createAssistant({ provider: 'ollama', baseUrl: '' }).enabled, false);
  assert.equal(createAssistant({ provider: 'not-a-real-provider', apiKey: 'k' }).enabled, false);
  assert.equal(createAssistant({ provider: undefined }).enabled, false);
  assert.equal(createAssistant({}).enabled, false);
});

test('explainText dispatches to the anthropic provider module with the resolved kind-based system prompt and default model', async () => {
  const calls = [];
  // Inject a fake by temporarily monkey-patching is not available here (no DI param on createAssistant per the
  // interface) — instead this test exercises the REAL dispatch path with a fake global fetch, matching how
  // lib/assistantProviders/*.js's own tests already inject fetchFn one level down; createAssistant itself doesn't
  // take a fetchFn param (that would leak an implementation detail up two layers) — it always uses the real fetch
  // via the provider module's own default, so this test uses globalThis.fetch stubbing for this one integration check.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'sk-test' });
    const result = await assistant.explainText({ text: 'log line', kind: 'log' });
    assert.equal(result, 'ok');
    assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
    const body = JSON.parse(calls[0].opts.body);
    assert.equal(body.model, 'claude-haiku-4-5-20251001');
    assert.match(body.system, /log/i);
  } finally { globalThis.fetch = originalFetch; }
});

test('the ollama provider dispatches through the openai module, with apiKey cleared and /v1 appended to baseUrl', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'ollama', apiKey: 'should-be-ignored', baseUrl: 'http://ollama.local:11434' });
    await assistant.explainText({ text: 'x', kind: 'log' });
    assert.equal(calls[0].url, 'http://ollama.local:11434/v1/chat/completions');
    assert.equal('Authorization' in calls[0].opts.headers, false);
  } finally { globalThis.fetch = originalFetch; }
});

test('an explicit model overrides the per-provider default', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k', model: 'some-other-model' });
    await assistant.explainText({ text: 'x', kind: 'log' });
    assert.equal(JSON.parse(calls[0].body).model, 'some-other-model');
  } finally { globalThis.fetch = originalFetch; }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant.test.js`
Expected: FAIL — `createAssistant` does not exist yet (current export is `explainText`).

- [ ] **Step 3: Implement**

```js
// incus-control/lib/assistant.js
// Factory that resolves ONE active provider (Anthropic, OpenAI, Gemini, or a
// local Ollama instance reached via the OpenAI-compatible module) at
// construction time, matching this codebase's established createXStore/
// createIncusClient factory pattern. kind-based system-prompt selection is
// provider-agnostic and lives here, not in any individual provider module.
import { send as sendAnthropic } from './assistantProviders/anthropic.js';
import { send as sendOpenAI } from './assistantProviders/openai.js';
import { send as sendGemini } from './assistantProviders/gemini.js';

const SYSTEM_PROMPTS = {
  log: 'You are helping a system administrator understand log output from Incus Control, a web-based management platform for Incus containers and virtual machines. Explain what the following log output means in plain language: what happened, whether it indicates a problem, and what (if anything) the administrator should look into. Be concise — a few sentences, not an essay.',
};
const DEFAULT_SYSTEM_PROMPT = 'You are helping a system administrator understand output from Incus Control, a web-based management platform for Incus containers and virtual machines. Explain the following in plain language, concisely.';

// Anthropic's model ID was already confirmed current as of the prior phase.
const DEFAULT_MODELS = {
  anthropic: 'claude-haiku-4-5-20251001',
  // UNVERIFIED placeholder — this plan could not confirm OpenAI's current model
  // catalog. Override via ASSISTANT_MODEL if this has since changed/retired.
  openai: 'gpt-4o-mini',
  // UNVERIFIED placeholder — same caveat as openai, for Gemini's catalog.
  gemini: 'gemini-2.0-flash',
  // No universally-correct default exists for a self-hosted Ollama instance —
  // this depends entirely on what the operator has pulled locally. Almost
  // certainly needs ASSISTANT_MODEL set explicitly for a real deployment.
  ollama: 'llama3.1',
};

function requiredCredentialPresent(provider, apiKey, baseUrl) {
  if (provider === 'ollama') return !!baseUrl;
  if (provider === 'anthropic' || provider === 'openai' || provider === 'gemini') return !!apiKey;
  return false;
}

export function createAssistant({ provider, apiKey, baseUrl, model } = {}) {
  const enabled = requiredCredentialPresent(provider, apiKey, baseUrl);
  async function explainText({ text, kind }) {
    const system = SYSTEM_PROMPTS[kind] || DEFAULT_SYSTEM_PROMPT;
    const resolvedModel = model || DEFAULT_MODELS[provider];
    if (provider === 'anthropic') return sendAnthropic({ apiKey, baseUrl, model: resolvedModel, system, text });
    if (provider === 'openai') return sendOpenAI({ apiKey, baseUrl, model: resolvedModel, system, text });
    if (provider === 'gemini') return sendGemini({ apiKey, baseUrl, model: resolvedModel, system, text });
    if (provider === 'ollama') return sendOpenAI({ apiKey: '', baseUrl: `${baseUrl}/v1`, model: resolvedModel, system, text });
    throw Object.assign(new Error('no assistant provider configured'), { statusCode: 501, expose: true });
  }
  return { enabled, explainText };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant.test.js`
Expected: PASS (all tests)

Then the full suite: `cd incus-control && node --test`
Expected: FAIL at this point specifically in `test/assistant-api.test.js` and possibly `server.js`'s own require of `lib/assistant.js` — this is EXPECTED, since `routes/assistant.js`/`server.js`/`test/_agent.js` still reference the OLD `explainText` export, which no longer exists. Task 5 fixes this. Do not attempt to fix those files in this task — confirm via `node --check public/app.js` (unaffected, UI never imports this file) and via `node --test test/assistant.test.js` specifically (which must pass in isolation) that THIS task's own work is correct, and note the expected downstream breakage in your report so Task 5's implementer isn't surprised by it.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/assistant.js incus-control/test/assistant.test.js
git commit -m "feat(incus-control): rewrite lib/assistant.js as a multi-provider createAssistant factory"
```

---

### Task 5: Wire the factory through `routes/assistant.js`, `server.js`, `test/_agent.js`

**Files:**
- Modify: `incus-control/routes/assistant.js`
- Modify: `incus-control/server.js`
- Modify: `incus-control/test/_agent.js`
- Modify: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- `assistantRoutes({ getAssistant })` (replaces `assistantRoutes({ getAssistantApiKey, explainText })`) — `getAssistant()` returns the `{ enabled, explainText }` object `createAssistant(...)` produces. `GET /api/assistant/status` becomes `res.json({ enabled: getAssistant().enabled })`. `POST /api/assistant/explain`'s `501` check becomes `if (!getAssistant().enabled) return res.status(501).json({ error: '...' })`, and the call becomes `await getAssistant().explainText({ text: bounded, kind })` (no `apiKey` passed — it's already resolved inside the assistant object). The `501` error message text should be updated from the Anthropic-specific `'log explanation requires ANTHROPIC_API_KEY'` to a provider-agnostic message, e.g. `'log explanation requires an assistant provider to be configured (ASSISTANT_PROVIDER)'`.
- `server.js`: replace the current `assistantApiKey = process.env.ANTHROPIC_API_KEY || '', explainText = realExplainText` `createApp` parameters with a single injectable `assistant` parameter, defaulting to a real `createAssistant(...)` call built from the new env vars:

```js
assistant = createAssistant({
  provider: process.env.ASSISTANT_PROVIDER || '',
  apiKey: process.env.ASSISTANT_PROVIDER === 'openai' ? process.env.OPENAI_API_KEY
    : process.env.ASSISTANT_PROVIDER === 'gemini' ? process.env.GEMINI_API_KEY
    : process.env.ANTHROPIC_API_KEY,
  baseUrl: process.env.OLLAMA_BASE_URL,
  model: process.env.ASSISTANT_MODEL,
})
```

  (Read the CURRENT `createApp` signature in `server.js` first — the exact insertion point and how the import line for `createAssistant` should be aliased, matching how `fetchLatestIncusVersion`/`realFetchLatestIncusVersion` and the old `explainText`/`realExplainText` were already aliased — before writing this edit; the snippet above shows the VALUE to compute, not necessarily the exact literal placement/formatting to match this file's existing style.) Route registration becomes `app.use(assistantRoutes({ getAssistant: () => assistant }));`.
- `test/_agent.js`: replace the current `assistantApiKey`, `explainText` caller-facing `makeApp` options with a single `assistant` option (an object, or `undefined` to get the real default), passed straight through to `createApp({ ..., assistant })`.
- `test/assistant-api.test.js`: update every test's setup to construct/inject an `assistant`-shaped fake (`{ enabled, explainText }`) instead of the old separate `assistantApiKey`/`explainText`. The test SCENARIOS themselves (status reflects enabled state, 501 when disabled, 400 on empty text, tail-truncation-with-notice, any-authenticated-role access) carry over unchanged in intent — only the fake object's shape and how it's passed to `makeApp` changes.

- [ ] **Step 1: Update the tests first**

Read the CURRENT `test/assistant-api.test.js` in full (it was written against the old `{ assistantApiKey, explainText }` shape in Phase 1 and updated once already during Phase 1's final-review fix round — confirm its exact present state) and rewrite its `makeApp(...)` calls to pass `assistant: { enabled: true/false, explainText: async (...) => ... }` fakes instead of the old two separate options, preserving every existing test's assertions/scenario coverage. This is primarily a mechanical rename/reshape, not new test-writing — do not remove or weaken any existing assertion in the process.

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — `routes/assistant.js`/`server.js`/`test/_agent.js` still use the old shape at this point.

- [ ] **Step 3: Implement**

Make the changes described in the Interfaces section above to `routes/assistant.js`, `server.js`, and `test/_agent.js`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS (all tests, using the new `assistant`-shaped fakes)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail — this is the point where the whole chain (Tasks 1-5) must be consistent together; confirm no leftover reference to the old `assistantApiKey`/`getAssistantApiKey`/two-separate-param shape remains anywhere (`grep -rn "assistantApiKey\|getAssistantApiKey" incus-control/` should return nothing after this task, since the UI never referenced these directly — only backend files did).

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/assistant.js incus-control/server.js incus-control/test/_agent.js incus-control/test/assistant-api.test.js
git commit -m "feat(incus-control): wire the multi-provider assistant factory through routes/server/test-harness"
```

---

### Task 6: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build `incus-control:vNN` (next number after whatever is currently live — `:v64` as of Milestone 5 Phase 1), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

Note: exactly like Phase 1, this deploys with NO provider configured (`ASSISTANT_PROVIDER` unset) — the feature stays fully inactive. Do not add any real provider credentials to `k8s/incus-control/deployment.yaml` as part of this deploy unless the user explicitly wants to configure one now.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API: confirm `GET /api/assistant/status` still returns `{ enabled: false }` (same as before this feature — no regression in the unconfigured case) and `POST /api/assistant/explain` still returns `501`, now with the updated provider-agnostic error message. This is the most important thing to verify — that generalizing the backend to 4 possible providers didn't change the observable "nothing configured" behavior that Phase 1 already shipped and verified.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: multi-provider assistant support shipped on `:vNN` — the log-explanation feature (UI unchanged from Phase 1) can now be configured against Anthropic, OpenAI, Gemini, or a local Ollama instance via `ASSISTANT_PROVIDER` + the relevant credential env var, one active provider at a time, no automatic failover. Note the per-provider default model IDs for OpenAI/Gemini/Ollama are unverified placeholders (same caveat Anthropic's already-corrected default once had) — `ASSISTANT_MODEL` exists specifically to override them without a redeploy.
