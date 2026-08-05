# Incus Control — Jarvis Chat — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a persistent, live-data-aware chat assistant ("Jarvis") — a topbar launcher opening a slide-out panel, available from anywhere in the app — on top of the existing multi-provider assistant infrastructure, while leaving the single-shot Logs-dialog "Explain" feature fully intact.

**Architecture:** Generalize the three provider modules from a single `text` string to a `messages` array (each provider's own API already wants roughly this shape). Add a `chat({messages, system})` method to `lib/assistant.js`'s factory alongside the existing unchanged `explainText`. Add a new pure-ish `lib/assistantSnapshot.js` that assembles a compact fleet-state summary by reusing `lib/overview.js`'s existing `summarizeServer` (the same function `GET /api/overview` already calls) plus active alerts. Add `POST /api/assistant/chat`, which builds a system prompt from a Jarvis persona + that snapshot, applies an oldest-first length guard, and calls `chat(...)`. Add a topbar launcher + slide-out panel UI.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-04-incus-control-jarvis-chat-design.md` — read it once before starting.
- **Refinement of the spec, decided while grounding this plan (not a contradiction, a necessary precision):** the spec's Architecture section describes `chat({messages, kind})` "passing straight through" while the system prompt is built by the route layer with live snapshot data folded in. Read literally, `{kind}` would imply `lib/assistant.js` looks up the system prompt via its internal `SYSTEM_PROMPTS` map by `kind` — but that map is a fixed, hardcoded set of prompts (currently just `log`) and cannot contain per-request live snapshot data. The correct interface, used throughout this plan, is **`chat({messages, system})`** — the caller (the route) builds the complete system prompt string (persona + snapshot) and passes it in directly; `lib/assistant.js` never does kind-based lookup for `chat`, only for the pre-existing `explainText`. This keeps `lib/assistant.js` provider-agnostic and free of any snapshot-shaped knowledge.
- **Current exact state of the 3 provider modules** (verified by direct reads before writing this plan — every one of these files changes in Task 1):
  - `lib/assistantProviders/anthropic.js`: `send({apiKey, baseUrl, model, system, text, fetchFn=fetch})`, body `{model, max_tokens:1024, system, messages:[{role:'user',content:text}]}`.
  - `lib/assistantProviders/openai.js`: same signature shape, body `{model, max_tokens:1024, messages:[{role:'system',content:system},{role:'user',content:text}]}`, `Authorization` header only when `apiKey` truthy.
  - `lib/assistantProviders/gemini.js`: same signature shape, URL `{base}/models/{model}:generateContent?key={apiKey}`, body `{system_instruction:{parts:[{text:system}]}, contents:[{role:'user',parts:[{text}]}]}`.
  - All three share the identical error convention: non-OK response → `Error` with `.statusCode = res.status`, `.expose = true`, message from `json.error.message` when present.
- **Current exact state of `lib/assistant.js`** (verified by direct read): `createAssistant({provider,apiKey,baseUrl,model}) -> {enabled, explainText}`. `explainText({text,kind})` resolves `SYSTEM_PROMPTS[kind] || DEFAULT_SYSTEM_PROMPT`, resolves `model || DEFAULT_MODELS[provider]`, then calls the matching provider's `send({apiKey,baseUrl,model:resolvedModel,system,text})` (ollama routes through `sendOpenAI` with `apiKey:''`, `baseUrl:` + `/v1`). An unrecognized `provider` throws a `501`/`expose:true` error. This dispatch logic is reused, not rewritten, by the new `chat` method.
- **Current exact state of `routes/assistant.js`** (verified by direct read): `assistantRoutes({resolveAssistant})` — `resolveAssistant` is async, called once per route. `GET /api/assistant/status`, `POST /api/assistant/explain` (12000-char tail-truncation with a `truncated` flag) are the only two routes today. `POST /api/assistant/chat` is added alongside them in this same file.
- **Current exact state of `routes/overview.js`** (verified by direct read): `overviewRoutes({getServerStore, clientFactory, getUpdatesStore})` fans out `getServerStore().list()` over `clientFactory(s)` + `summarizeServer(client, s.name, guestUpdatesByInstance)` with a per-server `try/catch` that degrades to `{id,name,reachable:false}` — this exact isolation pattern is copied (not re-derived) into `lib/assistantSnapshot.js`.
- `lib/overview.js`'s `summarizeServer(client, serverName, guestUpdatesByInstance={})` returns `{reachable:true, instances:{total,running}, cpuThreads, memoryUsed, memoryTotal, worstPoolPct, confidence:{score,label}}` — verified by direct read, this exact shape is what the snapshot's per-server line is built from.
- `lib/alertStore.js`'s `snapshot()` returns `{active: [...], history: [...]}` where each active alert is `{key, rule, serverId, subject, severity, title, message}` (verified against `lib/alertRules.js`'s `mk(...)` helper) — the snapshot uses `title` for the alert summary line.
- `lib/updatesStore.js`'s `snapshot()` returns `{latestIncusVersion, daemon:{}, images:{}, guestUpdates:{}}` (verified by direct read).
- `server.js` already constructs `alertStore` (as `const alertStore = createAlertStore(...)`), `updatesStore` (`const updatesStore = createUpdatesStore(...)`), `getServerStore` (`const getServerStore = () => serverStore;`), and `resolvedClientFactory` — all BEFORE line 250, where `assistantRoutes(...)` is currently registered. The new `buildSnapshot`-providing closure and the updated `assistantRoutes(...)` registration both go at/near that same line 250 — no reordering of existing `const` declarations is needed, since closures read these by reference at call time, not at definition time.
- `public/app.js`'s `api(method, path, body)` helper (verified: `async fetch` wrapper, throws `Error(json.error || status)` on a non-OK response) and its global `assistantEnabled` boolean (set once in `boot()` from `GET /api/assistant/status`, already used to gate the Logs dialog's Explain button visibility) are the exact primitives the new launcher button's gating and the chat panel's HTTP calls reuse — no new fetch wrapper, no new enablement check.
- `public/index.html`'s topbar already has `#alerts-bell` (`class="topbar-bell ghost"`) as the precedent for a topbar icon button; `public/styles.css` defines CSS custom properties `--panel`, `--edge`, `--shadow`, `--text`, `--muted`, `--primary` used throughout — the new slide-out panel's CSS must use these, not hardcoded colors, and `.hidden{display:none!important}` already exists as a utility class. **The slide-out panel itself must NOT use `.hidden` for its open/closed state** — `display:none` cannot be transitioned, so open/closed is a dedicated `.open` class toggling a CSS `transform`, while `.hidden` is reserved for the launcher BUTTON's assistant-disabled gating only.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: Generalize provider modules to a `messages` array; add `chat()` to `lib/assistant.js`

**Files:**
- Modify: `incus-control/lib/assistantProviders/anthropic.js`
- Modify: `incus-control/lib/assistantProviders/openai.js`
- Modify: `incus-control/lib/assistantProviders/gemini.js`
- Modify: `incus-control/lib/assistant.js`
- Modify: `incus-control/test/assistant-provider-anthropic.test.js`
- Modify: `incus-control/test/assistant-provider-openai.test.js`
- Modify: `incus-control/test/assistant-provider-gemini.test.js`
- Modify: `incus-control/test/assistant.test.js`

**Interfaces:**
- Produces: `send({apiKey, baseUrl, model, system, messages, fetchFn=fetch})` for all three provider modules — `messages` is `[{role:'user'|'assistant', content:string}]`, replacing the single `text` parameter. Anthropic and OpenAI's own APIs already want an array in almost exactly this shape (drop-in, OpenAI needs the `system` message prepended); Gemini needs a role remap (`'assistant'` → `'model'`).
- Produces: `createAssistant(...).chat({messages, system}) -> Promise<string>` — dispatches to the same provider `send(...)` the existing `explainText` uses, with the CALLER-SUPPLIED `system` string used as-is (no `kind` lookup for chat — see Global Constraints).
- Consumes/preserves: `createAssistant(...).explainText({text, kind})` — public behavior is UNCHANGED; internally it now builds `messages: [{role:'user', content:text}]` and calls the same dispatch logic `chat` uses.

- [ ] **Step 1: Update the three provider modules' tests first**

```js
// incus-control/test/assistant-provider-anthropic.test.js — REPLACES current content
import test from 'node:test';
import assert from 'node:assert/strict';
import { send } from '../lib/assistantProviders/anthropic.js';

test('send posts to the Anthropic Messages API with the messages array as given and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Explanation here.' }] }) };
  };
  const messages = [{ role: 'user', content: 'log line' }];
  const result = await send({ apiKey: 'sk-test', model: 'claude-haiku-4-5-20251001', system: 'You explain logs.', messages, fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].opts.headers['x-api-key'], 'sk-test');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.model, 'claude-haiku-4-5-20251001');
  assert.equal(body.system, 'You explain logs.');
  assert.deepEqual(body.messages, messages);
});

test('a multi-turn messages array is sent through unchanged (Anthropic already uses this shape natively)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  const messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  assert.deepEqual(JSON.parse(calls[0].body).messages, messages);
});

test('a custom baseUrl is respected', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  await send({ apiKey: 'sk-test', baseUrl: 'https://my-proxy.example', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1/messages');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid x-api-key/.test(e.message),
  );
});
```

```js
// incus-control/test/assistant-provider-openai.test.js — REPLACES current content
import test from 'node:test';
import assert from 'node:assert/strict';
import { send } from '../lib/assistantProviders/openai.js';

test('send posts to the OpenAI chat/completions API, prepending the system message, and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'Explanation here.' } }] }) }; };
  const messages = [{ role: 'user', content: 'log line' }];
  const result = await send({ apiKey: 'sk-test', model: 'gpt-4o-mini', system: 'You explain logs.', messages, fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-test');
  const body = JSON.parse(calls[0].opts.body);
  assert.deepEqual(body.messages, [{ role: 'system', content: 'You explain logs.' }, { role: 'user', content: 'log line' }]);
});

test('a multi-turn messages array is appended after the system message, in order', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  const messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.messages, [{ role: 'system', content: 's' }, ...messages]);
});

test('a custom baseUrl is respected (this is how Ollama is served by this same module)', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await send({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  assert.equal(calls[0], 'http://ollama.local:11434/v1/chat/completions');
});

test('an empty/falsy apiKey omits the Authorization header entirely (the Ollama case)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await send({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  assert.equal('Authorization' in calls[0].headers, false);
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid api key' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid api key/.test(e.message),
  );
});
```

```js
// incus-control/test/assistant-provider-gemini.test.js — REPLACES current content
import test from 'node:test';
import assert from 'node:assert/strict';
import { send } from '../lib/assistantProviders/gemini.js';

test('send posts to the Gemini generateContent API with the key as a query param, maps roles, and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Explanation here.' }] } }] }) }; };
  const messages = [{ role: 'user', content: 'log line' }];
  const result = await send({ apiKey: 'ai-key', model: 'gemini-2.0-flash', system: 'You explain logs.', messages, fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=ai-key');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.system_instruction.parts[0].text, 'You explain logs.');
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'log line' }] }]);
});

test('a multi-turn messages array maps assistant -> model role, preserving order', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  const messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.contents, [
    { role: 'user', parts: [{ text: 'first' }] },
    { role: 'model', parts: [{ text: 'reply' }] },
    { role: 'user', parts: [{ text: 'second' }] },
  ]);
});

test('a custom baseUrl is respected', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  await send({ apiKey: 'k', baseUrl: 'https://my-proxy.example/v1beta', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1beta/models/m:generateContent?key=k');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn }),
    (e) => e.statusCode === 400 && e.expose === true && /API key not valid/.test(e.message),
  );
});
```

Then ADD new tests to `incus-control/test/assistant.test.js` (keep every existing test in that file — they cover `enabled` computation, `explainText` dispatch, ollama routing, model override — and update ONLY their body-shape assertions where they currently inspect a `text` field in the outgoing JSON body, changing them to inspect `messages: [{role:'user', content:'...'}]` instead, since the underlying provider modules no longer accept `text`):

```js
test('chat dispatches to the anthropic provider module with the caller-supplied system prompt and full messages array', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'sk-test' });
    const messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }];
    const result = await assistant.chat({ messages, system: 'You are Jarvis. Fleet snapshot: 2 servers.' });
    assert.equal(result, 'ok');
    const body = JSON.parse(calls[0].opts.body);
    assert.equal(body.system, 'You are Jarvis. Fleet snapshot: 2 servers.');
    assert.deepEqual(body.messages, messages);
    assert.equal(body.model, 'claude-haiku-4-5-20251001'); // default model still resolved the same way
  } finally { globalThis.fetch = originalFetch; }
});

test('chat does NOT perform kind-based system prompt lookup — it always uses the caller-supplied system string verbatim', async () => {
  const originalFetch = globalThis.fetch;
  let capturedSystem;
  globalThis.fetch = async (url, opts) => { capturedSystem = JSON.parse(opts.body).system; return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    await assistant.chat({ messages: [{ role: 'user', content: 'x' }], system: 'custom snapshot text, not a kind lookup' });
    assert.equal(capturedSystem, 'custom snapshot text, not a kind lookup');
  } finally { globalThis.fetch = originalFetch; }
});

test('the ollama provider dispatches chat through the openai module, with apiKey cleared and /v1 appended to baseUrl', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'ollama', apiKey: 'should-be-ignored', baseUrl: 'http://ollama.local:11434' });
    await assistant.chat({ messages: [{ role: 'user', content: 'x' }], system: 's' });
    assert.equal(calls[0].url, 'http://ollama.local:11434/v1/chat/completions');
    assert.equal('Authorization' in calls[0].opts.headers, false);
  } finally { globalThis.fetch = originalFetch; }
});
```

- [ ] **Step 2: Run to verify the new/updated tests fail**

Run: `cd incus-control && node --test test/assistant-provider-anthropic.test.js test/assistant-provider-openai.test.js test/assistant-provider-gemini.test.js test/assistant.test.js`
Expected: FAIL — the provider modules still expect `text`, not `messages`; `chat` doesn't exist yet on `createAssistant(...)`'s return value.

- [ ] **Step 3: Implement the three provider modules**

```js
// incus-control/lib/assistantProviders/anthropic.js
// Anthropic Messages API. No SDK dependency — see lib/simplestreams.js for
// this codebase's established plain-fetch pattern for third-party APIs.
// `messages` is [{role:'user'|'assistant', content}] — Anthropic's own API
// already wants roughly this exact shape, so no transformation is needed.

export async function send({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const url = baseUrl ? `${baseUrl}/v1/messages` : 'https://api.anthropic.com/v1/messages';
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1024, system, messages }),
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

```js
// incus-control/lib/assistantProviders/openai.js
// OpenAI chat/completions API. Also serves local Ollama instances, which
// expose an OpenAI-compatible endpoint — Ollama is just this same module
// pointed at a local baseUrl with no real apiKey, not a separate integration.
// `messages` is [{role:'user'|'assistant', content}] — appended after a
// synthesized {role:'system', content:system} message.

export async function send({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const url = `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: 'system', content: system }, ...messages] }),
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

```js
// incus-control/lib/assistantProviders/gemini.js
// Google Gemini generateContent API. Note: the API key is a query parameter
// here, not a header — a genuine, documented difference from the other two
// providers, not an inconsistency to normalize away.
// `messages` is [{role:'user'|'assistant', content}] — Gemini's own API uses
// 'model' instead of 'assistant' for the assistant's turns, so that's remapped.

export async function send({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const base = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
  const url = `${base}/models/${model}:generateContent?key=${apiKey}`;
  const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ system_instruction: { parts: [{ text: system }] }, contents }),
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

- [ ] **Step 4: Implement `lib/assistant.js`**

```js
// incus-control/lib/assistant.js
// Factory that resolves ONE active provider (Anthropic, OpenAI, Gemini, or a
// local Ollama instance reached via the OpenAI-compatible module) at
// construction time, matching this codebase's established createXStore/
// createIncusClient factory pattern. kind-based system-prompt selection is
// provider-agnostic and lives here (for the single-shot explainText only —
// chat's system prompt is caller-supplied, since it carries live snapshot
// data this factory has no access to).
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
  // catalog. Override via the Jarvis AI tab's model field if this has since changed/retired.
  openai: 'gpt-4o-mini',
  // UNVERIFIED placeholder — same caveat as openai, for Gemini's catalog.
  gemini: 'gemini-2.0-flash',
  // No universally-correct default exists for a self-hosted Ollama instance —
  // this depends entirely on what the operator has pulled locally. Almost
  // certainly needs a model override set explicitly (Jarvis AI tab) for a real deployment.
  ollama: 'llama3.1',
};

function requiredCredentialPresent(provider, apiKey, baseUrl) {
  if (provider === 'ollama') return !!baseUrl;
  if (provider === 'anthropic' || provider === 'openai' || provider === 'gemini') return !!apiKey;
  return false;
}

export function createAssistant({ provider, apiKey, baseUrl, model } = {}) {
  const enabled = requiredCredentialPresent(provider, apiKey, baseUrl);

  function dispatch({ system, messages, resolvedModel }) {
    if (provider === 'anthropic') return sendAnthropic({ apiKey, baseUrl, model: resolvedModel, system, messages });
    if (provider === 'openai') return sendOpenAI({ apiKey, baseUrl, model: resolvedModel, system, messages });
    if (provider === 'gemini') return sendGemini({ apiKey, baseUrl, model: resolvedModel, system, messages });
    if (provider === 'ollama') return sendOpenAI({ apiKey: '', baseUrl: `${baseUrl}/v1`, model: resolvedModel, system, messages });
    throw Object.assign(new Error('no assistant provider configured'), { statusCode: 501, expose: true });
  }

  async function explainText({ text, kind }) {
    const system = SYSTEM_PROMPTS[kind] || DEFAULT_SYSTEM_PROMPT;
    const resolvedModel = model || DEFAULT_MODELS[provider];
    return dispatch({ system, messages: [{ role: 'user', content: text }], resolvedModel });
  }

  async function chat({ messages, system }) {
    const resolvedModel = model || DEFAULT_MODELS[provider];
    return dispatch({ system, messages, resolvedModel });
  }

  return { enabled, explainText, chat };
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-provider-anthropic.test.js test/assistant-provider-openai.test.js test/assistant-provider-gemini.test.js test/assistant.test.js`
Expected: PASS (all tests).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail — `explainText`'s public behavior is unchanged, so nothing outside these files should be affected (`routes/assistant.js` still only calls `explainText`/`enabled` at this point — `chat` isn't wired into any route yet, that's Task 3).

- [ ] **Step 6: Commit**

```bash
git add incus-control/lib/assistantProviders/anthropic.js incus-control/lib/assistantProviders/openai.js incus-control/lib/assistantProviders/gemini.js incus-control/lib/assistant.js incus-control/test/assistant-provider-anthropic.test.js incus-control/test/assistant-provider-openai.test.js incus-control/test/assistant-provider-gemini.test.js incus-control/test/assistant.test.js
git commit -m "feat(incus-control): generalize provider modules to a messages array; add chat() to the assistant factory"
```

---

### Task 2: `lib/assistantSnapshot.js` — fleet-state summary for the chat's system prompt

**Files:**
- Create: `incus-control/lib/assistantSnapshot.js`
- Test: `incus-control/test/assistant-snapshot.test.js`

**Interfaces:**
- Consumes: `summarizeServer` from `../lib/overview.js` (unchanged, already shipped).
- Produces: `async function buildSnapshot({ getServerStore, clientFactory, getAlertStore, getUpdatesStore }) -> Promise<string>` — a single plain-text, LLM-ready summary string, never a JSON object (folds directly into a system prompt via string concatenation with no separate serialization step needed by the caller).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-snapshot.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot } from '../lib/assistantSnapshot.js';

function fakeStores({ servers = [], instancesByServer = {}, active = [] } = {}) {
  const getServerStore = () => ({ list: async () => servers });
  const clientFactory = async (server) => ({
    listInstances: async () => instancesByServer[server.id] || [],
    getResources: async () => ({}),
    listStoragePools: async () => [],
    storagePoolResources: async () => ({ space: {} }),
    listSnapshots: async () => [],
  });
  const getAlertStore = () => ({ snapshot: async () => ({ active, history: [] }) });
  const getUpdatesStore = () => ({ snapshot: async () => ({ latestIncusVersion: null, daemon: {}, images: {}, guestUpdates: {} }) });
  return { getServerStore, clientFactory, getAlertStore, getUpdatesStore };
}

test('an empty fleet with no alerts produces a minimal, still-readable snapshot', async () => {
  const snapshot = await buildSnapshot(fakeStores({ servers: [] }));
  assert.match(snapshot, /Fleet snapshot \(0 servers\)/);
  assert.match(snapshot, /no servers registered/);
  assert.match(snapshot, /No active alerts\./);
});

test('a reachable server contributes an instance/confidence/storage line', async () => {
  const servers = [{ id: 's1', name: 'tardis-lab' }];
  const snapshot = await buildSnapshot(fakeStores({ servers, instancesByServer: {} }));
  assert.match(snapshot, /Fleet snapshot \(1 server\)/);
  assert.match(snapshot, /tardis-lab: reachable/);
  assert.match(snapshot, /0\/0 instances running/);
});

test('an unreachable server is isolated and does not break the rest of the snapshot', async () => {
  const getServerStore = () => ({ list: async () => [{ id: 's1', name: 'bad-server' }, { id: 's2', name: 'good-server' }] });
  const clientFactory = async (server) => {
    if (server.id === 's1') throw new Error('connection refused');
    return { listInstances: async () => [], getResources: async () => ({}), listStoragePools: async () => [], storagePoolResources: async () => ({ space: {} }), listSnapshots: async () => [] };
  };
  const getAlertStore = () => ({ snapshot: async () => ({ active: [], history: [] }) });
  const getUpdatesStore = () => ({ snapshot: async () => ({ latestIncusVersion: null, daemon: {}, images: {}, guestUpdates: {} }) });
  const snapshot = await buildSnapshot({ getServerStore, clientFactory, getAlertStore, getUpdatesStore });
  assert.match(snapshot, /bad-server: unreachable/);
  assert.match(snapshot, /good-server: reachable/);
});

test('active alerts are summarized by severity and title', async () => {
  const active = [{ key: 'k1', severity: 'critical', title: 'tardis-lab is unreachable', message: 'The Incus API is not responding.' }];
  const snapshot = await buildSnapshot(fakeStores({ servers: [], active }));
  assert.match(snapshot, /Active alerts \(1\)/);
  assert.match(snapshot, /\[critical\] tardis-lab is unreachable/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-snapshot.test.js`
Expected: FAIL — `../lib/assistantSnapshot.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/assistantSnapshot.js
// Assembles a compact, LLM-ready plain-text summary of current fleet state
// for the chat assistant's system prompt. Reuses summarizeServer — the same
// per-server confidence/health computation GET /api/overview already uses —
// and copies its per-server try/catch isolation exactly (one unreachable
// server never breaks the rest of the snapshot).
import { summarizeServer } from './overview.js';

export async function buildSnapshot({ getServerStore, clientFactory, getAlertStore, getUpdatesStore }) {
  const servers = await getServerStore().list();
  const updatesSnap = await getUpdatesStore().snapshot();
  const serverLines = await Promise.all(servers.map(async (s) => {
    try {
      const client = await clientFactory(s);
      const guestUpdatesByInstance = (updatesSnap.guestUpdates || {})[s.id] || {};
      const summary = await summarizeServer(client, s.name, guestUpdatesByInstance);
      const pool = summary.worstPoolPct == null ? 'n/a' : `${summary.worstPoolPct}%`;
      return `- ${s.name}: reachable, ${summary.instances.running}/${summary.instances.total} instances running, confidence ${summary.confidence.score}% (${summary.confidence.label}), worst storage pool ${pool}`;
    } catch {
      return `- ${s.name}: unreachable`;
    }
  }));

  const { active } = await getAlertStore().snapshot();
  const alertLines = active.length
    ? active.map((a) => `- [${a.severity || 'warning'}] ${a.title || a.key}`).join('\n')
    : 'No active alerts.';

  return [
    `Fleet snapshot (${servers.length} server${servers.length === 1 ? '' : 's'}):`,
    serverLines.join('\n') || '(no servers registered)',
    '',
    `Active alerts (${active.length}):`,
    alertLines,
  ].join('\n');
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-snapshot.test.js`
Expected: PASS (4 tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/assistantSnapshot.js incus-control/test/assistant-snapshot.test.js
git commit -m "feat(incus-control): fleet-state snapshot builder for the Jarvis chat system prompt"
```

---

### Task 3: `POST /api/assistant/chat` route + `server.js`/`test/_agent.js` wiring

**Files:**
- Modify: `incus-control/routes/assistant.js`
- Modify: `incus-control/server.js`
- Modify: `incus-control/test/_agent.js`
- Modify: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: `buildSnapshot` (Task 2), `chat` (Task 1, already on the object `resolveAssistant()` resolves to).
- Produces: `assistantRoutes({ resolveAssistant, buildSnapshot })` — `buildSnapshot` is a NEW second parameter, an async function taking no arguments (the caller in `server.js` binds the store accessors as a closure — mirroring how `resolveAssistant` itself is already bound). Registers `POST /api/assistant/chat` (any authenticated role, matching `POST /api/assistant/explain`'s existing gating): body `{messages: [{role,content}, ...]}`.
  - `501` if `!(await resolveAssistant()).enabled` (same convention as the other two routes).
  - `400` if `messages` is missing, not an array, or empty.
  - Builds the system prompt: `` `${JARVIS_PERSONA}\n\n${await buildSnapshot()}` `` where `JARVIS_PERSONA` is a module-level constant string (see Step 3 code).
  - Applies `boundMessages(messages)` — a pure helper in this same file — which drops the OLDEST messages (never the newest) until the combined `content.length` across all remaining messages is ≤ `MAX_CONVERSATION_LENGTH` (16000, the same order of magnitude as the existing `MAX_TEXT_LENGTH=12000` used for single log pastes, sized up slightly since a conversation naturally accumulates more total text than one paste), always leaving at least the single most recent message even if it alone exceeds the cap (never returns an empty array). Returns `{bounded, trimmed}`.
  - Calls `(await resolveAssistant()).chat({messages: bounded, system})`, responds `{reply, trimmed}`.
- `server.js`: adds a new `createApp` parameter `buildSnapshot` (no default in the parameter list — same reasoning as `resolveAssistant`: the real default closes over `getServerStore`/`resolvedClientFactory`/`alertStore`/`updatesStore`, none of which exist yet at parameter-default-evaluation time). Inside the body, AFTER `alertStore` and `updatesStore` are both constructed (both already exist by the line where `assistantRoutes(...)` is registered today — no reordering needed), build: `const doBuildSnapshot = buildSnapshot || (() => buildFleetSnapshot({ getServerStore, clientFactory: resolvedClientFactory, getAlertStore: () => alertStore, getUpdatesStore: () => updatesStore }));` (import `buildSnapshot` from `./lib/assistantSnapshot.js` aliased as `buildFleetSnapshot` to avoid a name collision with the new parameter). Update the existing registration line to `app.use(assistantRoutes({ resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot }));`.
- `test/_agent.js`: add a `buildSnapshot` option to `makeApp`, straight passthrough to `createApp`, same pattern as `resolveAssistant`.
- `test/assistant-api.test.js`: existing tests are UNAFFECTED (they never call the chat route or pass `buildSnapshot`) — only ADD new tests for the chat route, injecting both `resolveAssistant` and `buildSnapshot` fakes.

- [ ] **Step 1: Add the chat route tests first**

Append to `incus-control/test/assistant-api.test.js` (read the file's current imports/style first — it already imports `makeApp`/`loggedInAgent` from `./_agent.js`):

```js
test('POST /api/assistant/chat returns 501 when disabled', async () => {
  const { app } = await makeApp({ resolveAssistant: async () => ({ enabled: false }) });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(res.status, 501);
});

test('POST /api/assistant/chat returns 400 when messages is missing or empty', async () => {
  const { app } = await makeApp({ resolveAssistant: async () => ({ enabled: true, chat: async () => 'unused' }) });
  const agent = await loggedInAgent(app);
  const missing = await agent.post('/api/assistant/chat').send({});
  assert.equal(missing.status, 400);
  const empty = await agent.post('/api/assistant/chat').send({ messages: [] });
  assert.equal(empty.status, 400);
});

test('POST /api/assistant/chat builds the system prompt from the persona + snapshot and returns the reply', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'Jarvis reply text.'; } });
  const buildSnapshot = async () => 'Fleet snapshot (1 server):\n- tardis-lab: reachable, 2/3 instances running, confidence 90% (excellent), worst storage pool 40%\n\nActive alerts (0):\nNo active alerts.';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'which servers are unhealthy?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Jarvis reply text.');
  assert.equal(res.body.trimmed, false);
  assert.match(chatCalls[0].system, /tardis-lab: reachable/);
  assert.deepEqual(chatCalls[0].messages, [{ role: 'user', content: 'which servers are unhealthy?' }]);
});

test('POST /api/assistant/chat trims the oldest messages when the conversation exceeds the length cap, and reports trimmed:true', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'ok'; } });
  const buildSnapshot = async () => 'Fleet snapshot (0 servers):\n(no servers registered)\n\nActive alerts (0):\nNo active alerts.';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const oldest = { role: 'user', content: 'x'.repeat(9000) };
  const middle = { role: 'assistant', content: 'y'.repeat(9000) };
  const newest = { role: 'user', content: 'the newest question' };
  const res = await agent.post('/api/assistant/chat').send({ messages: [oldest, middle, newest] });
  assert.equal(res.status, 200);
  assert.equal(res.body.trimmed, true);
  assert.equal(chatCalls[0].messages.some((m) => m === newest || m.content === newest.content), true);
  assert.equal(chatCalls[0].messages.some((m) => m.content === oldest.content), false);
});

test('POST /api/assistant/chat never drops the single most recent message, even if it alone exceeds the cap', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'ok'; } });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const huge = { role: 'user', content: 'z'.repeat(20000) };
  const res = await agent.post('/api/assistant/chat').send({ messages: [huge] });
  assert.equal(res.status, 200);
  assert.equal(chatCalls[0].messages.length, 1);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — `POST /api/assistant/chat` doesn't exist yet (404), and `makeApp` doesn't accept a `buildSnapshot` option yet.

- [ ] **Step 3: Implement**

In `incus-control/routes/assistant.js`, add (alongside the existing two routes, inside the same `assistantRoutes(...)` function — read the current file first to preserve the existing `MAX_TEXT_LENGTH`/`explain` route exactly as-is):

```js
const MAX_CONVERSATION_LENGTH = 16000;
const JARVIS_PERSONA = 'You are Jarvis, the assistant built into Incus Control, a web-based management platform for Incus containers and virtual machines. Answer questions about the infrastructure using the snapshot data provided below. You are strictly read-only: you can explain, summarize, and answer questions about current state, but you must never claim to have performed, or offer to perform, an action — only a human administrator can act. Be concise and specific.';

function boundMessages(messages) {
  const bounded = [...messages];
  let total = bounded.reduce((sum, m) => sum + (m.content || '').length, 0);
  let trimmed = false;
  while (total > MAX_CONVERSATION_LENGTH && bounded.length > 1) {
    const removed = bounded.shift();
    total -= (removed.content || '').length;
    trimmed = true;
  }
  return { bounded, trimmed };
}
```

And, inside `assistantRoutes({ resolveAssistant, buildSnapshot })` (updating the function signature to accept the new second parameter), add the third route:

```js
  router.post('/api/assistant/chat', asyncHandler(async (req, res) => {
    const assistant = await resolveAssistant();
    if (!assistant.enabled) return res.status(501).json({ error: 'chat requires an assistant provider to be configured in the Jarvis AI tab (Operations Center)' });
    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) return res.status(400).json({ error: 'messages is required' });
    const snapshot = await buildSnapshot();
    const system = `${JARVIS_PERSONA}\n\n${snapshot}`;
    const { bounded, trimmed } = boundMessages(messages);
    const reply = await assistant.chat({ messages: bounded, system });
    res.json({ reply, trimmed });
  }));
```

In `incus-control/server.js`: add `import { buildSnapshot as buildFleetSnapshot } from './lib/assistantSnapshot.js';`. Add `buildSnapshot` to `createApp`'s destructured parameters (no default in the parameter list). Inside the body, after `updatesStore` is constructed (the later of `alertStore`/`updatesStore` in source order — check both exist above this point before adding the line):

```js
  const doBuildSnapshot = buildSnapshot || (() => buildFleetSnapshot({ getServerStore, clientFactory: resolvedClientFactory, getAlertStore: () => alertStore, getUpdatesStore: () => updatesStore }));
```

Update the existing registration line from `app.use(assistantRoutes({ resolveAssistant: doResolveAssistant }));` to:

```js
  app.use(assistantRoutes({ resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot }));
```

In `incus-control/test/_agent.js`: add `buildSnapshot` to `makeApp`'s destructured options and thread it straight through to the `createApp({...})` call, exactly like `resolveAssistant` already is.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS (all tests, including the 5 new chat-route tests).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/assistant.js incus-control/server.js incus-control/test/_agent.js incus-control/test/assistant-api.test.js
git commit -m "feat(incus-control): POST /api/assistant/chat — Jarvis persona + fleet snapshot + oldest-first length guard"
```

---

### Task 4: Topbar launcher + slide-out chat panel

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/public/styles.css`
- Test: `incus-control/test/jarvis-chat-ui.test.js`

**Interfaces:**
- Consumes: `POST /api/assistant/chat` (Task 3), the existing `assistantEnabled` global + `api(method, path, body)` helper (both already in `app.js`, verified by direct read — no new fetch wrapper).

- [ ] **Step 1: Add the launcher button + panel markup**

In `incus-control/public/index.html`, add a launcher button in the topbar right after `#alerts-bell` (read the current topbar markup first to match its exact surrounding structure/indentation):

```html
<button id="jarvis-launcher" class="topbar-bell ghost hidden" type="button" title="Jarvis" aria-label="Open Jarvis chat">🧠</button>
```

Add the panel markup as a sibling of `<main>` inside `.workspace` (or immediately before `</body>`, wherever this codebase's other top-level overlay elements like dialogs currently live — check and match that convention):

```html
<aside id="jarvis-panel" class="jarvis-panel" aria-label="Jarvis chat">
  <header class="jarvis-panel-head">
    <h2>Jarvis</h2>
    <button id="jarvis-close" class="ghost" type="button" aria-label="Close Jarvis chat">×</button>
  </header>
  <div id="jarvis-messages" class="jarvis-messages"></div>
  <form id="jarvis-form" class="jarvis-input-row">
    <input id="jarvis-input" type="text" placeholder="Ask Jarvis…" autocomplete="off" />
    <button class="primary" type="submit">Send</button>
  </form>
</aside>
```

Note: `#jarvis-panel` deliberately does NOT start with the `hidden` class — its open/closed state is controlled entirely by CSS `transform` (see Step 3), not `display:none`, so it can animate. `#jarvis-launcher` DOES start `hidden` (gated by `assistantEnabled`, same as the Logs dialog's Explain button).

- [ ] **Step 2: Gate the launcher and wire open/close/send in `app.js`**

In `public/app.js`, find where `assistantEnabled` is set in `boot()` (currently: `try { ({ enabled: assistantEnabled } = await api('GET', '/api/assistant/status')); } catch { assistantEnabled = false; }`) and add, immediately after that line: `$('#jarvis-launcher').classList.toggle('hidden', !assistantEnabled);`.

Add this block near the other topbar-button wiring (e.g. near `$('#alerts-bell')?.addEventListener(...)`):

```js
let jarvisMessages = [];
function renderJarvisMessages() {
  const list = $('#jarvis-messages');
  list.innerHTML = jarvisMessages.map((m) => `<div class="jarvis-msg jarvis-msg-${escapeHtml(m.role)}">${escapeHtml(m.content)}</div>`).join('');
  list.scrollTop = list.scrollHeight;
}
$('#jarvis-launcher')?.addEventListener('click', () => { $('#jarvis-panel').classList.add('open'); $('#jarvis-input')?.focus(); });
$('#jarvis-close')?.addEventListener('click', () => $('#jarvis-panel').classList.remove('open'));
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
    jarvisMessages.push({ role: 'assistant', content: res.reply });
    if (res.trimmed) jarvisMessages.unshift({ role: 'system', content: '(earlier messages were trimmed from this conversation to stay within length limits)' });
    renderJarvisMessages();
  } catch (err) {
    jarvisMessages.push({ role: 'system', content: `Unable to get a response: ${err.message}` });
    renderJarvisMessages();
  }
});
```

(`escapeHtml` is this codebase's existing HTML-escaping helper, already used throughout `app.js` — confirm its exact name by grepping before using it, do not introduce a second one.)

- [ ] **Step 3: Add CSS for the slide-out panel**

In `incus-control/public/styles.css`, add (using the existing CSS custom properties `--panel`, `--edge`, `--shadow`, `--text`, `--muted`, `--primary` — do not hardcode colors):

```css
.jarvis-panel{position:fixed;top:0;right:0;height:100vh;width:380px;max-width:92vw;background:var(--panel);border-left:1px solid var(--edge);box-shadow:var(--shadow);display:flex;flex-direction:column;transform:translateX(100%);transition:transform .2s ease;z-index:60}
.jarvis-panel.open{transform:translateX(0)}
.jarvis-panel-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--edge)}
.jarvis-panel-head h2{margin:0;font-size:15px}
.jarvis-messages{flex:1;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:10px}
.jarvis-msg{padding:8px 12px;border-radius:10px;background:var(--panel2,var(--panel));max-width:88%;overflow-wrap:anywhere}
.jarvis-msg-user{align-self:flex-end;background:var(--primary);color:#fff}
.jarvis-msg-assistant{align-self:flex-start}
.jarvis-msg-system{align-self:center;color:var(--muted);font-size:12px;text-align:center;max-width:100%}
.jarvis-input-row{display:flex;gap:8px;padding:12px 16px;border-top:1px solid var(--edge)}
.jarvis-input-row input{flex:1}
```

(If `--panel2` is not defined in this stylesheet, remove that fallback reference and use `var(--panel)` directly — check first.)

- [ ] **Step 4: Write the UI string-assertion test**

```js
// incus-control/test/jarvis-chat-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('the Jarvis launcher button and chat panel exist in the markup', () => {
  assert.match(html, /id="jarvis-launcher"/);
  assert.match(html, /id="jarvis-panel"/);
  assert.match(html, /id="jarvis-messages"/);
  assert.match(html, /id="jarvis-form"/);
});

test('the launcher starts hidden and the panel does NOT start hidden (open state is CSS-transform-driven, not display:none)', () => {
  assert.match(html, /id="jarvis-launcher" class="topbar-bell ghost hidden"/);
  assert.doesNotMatch(html, /id="jarvis-panel" class="[^"]*hidden/);
});

test('the launcher is gated by assistantEnabled in app.js', () => {
  assert.match(js, /jarvis-launcher['"]\)\.classList\.toggle\('hidden', !assistantEnabled\)/);
});

test('submitting the chat form calls POST /api/assistant/chat with the accumulated messages', () => {
  assert.match(js, /api\('POST', '\/api\/assistant\/chat', \{ messages: jarvisMessages \}\)/);
});

test('the panel open state is a CSS class, not inline display toggling', () => {
  assert.match(css, /\.jarvis-panel\.open\{transform:translateX\(0\)\}/);
});
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd incus-control && node --test test/jarvis-chat-ui.test.js`
Expected: PASS (5 tests)

Then: `node --check public/app.js` (syntax check).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/jarvis-chat-ui.test.js
git commit -m "feat(incus-control): Jarvis chat launcher + slide-out panel"
```

---

### Task 5: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag (the number after whatever is currently live — `:v66` as of the Jarvis AI config sub-project), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (create → use → delete, never the user's own credentials), through the real HTTP API — the live deployment already has a real provider configured (via the Jarvis AI tab, confirmed working in the prior session), so this is the first live check in this whole effort that can exercise a REAL provider call rather than only injected fakes:
1. `GET /api/assistant/status` → confirm `{enabled:true}` (already configured).
2. `POST /api/assistant/chat` with `{messages:[{role:'user',content:'In one sentence, what is Incus Control?'}]}` → confirm `200` with a non-empty `reply` string — this is the end-to-end proof the whole chain works: real provider credentials (decrypted from the Jarvis AI config store) → `resolveAssistant()` → `chat(...)` → real provider API call → real reply.
3. Send a second message reusing the first reply to build a 2-turn `messages` array → confirm the reply is coherent with the conversation (not required to assert programmatically — a human-readable spot check is enough here, since grading reply quality isn't something to assert in code).
4. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis Chat shipped on `:vNN` — a persistent, topbar-launched slide-out chat panel, available from anywhere in the app, answering questions using a server-assembled live fleet snapshot (not tool-calling) folded into the system prompt alongside a Jarvis persona; stays at AI-safety-model stage 1 (read-only) per `PRODUCT_VISION.md` — never claims to perform actions. Conversations are ephemeral (client-held, cleared on reload). Provider modules were generalized from single-shot `text` to a `messages` array to support multi-turn; the existing Logs-dialog "Explain" feature is unchanged. This completes both sub-projects of the "Jarvis" vision (in-app config + chat) — note whether `ROADMAP.md`'s Milestone 5 status needs updating given how much of its originally-listed scope (natural-language inventory queries, context-aware "Explain" actions) this chat interface now covers, even though it wasn't built strictly phase-by-phase as originally planned.
