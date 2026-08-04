# Incus Control — Jarvis AI Config (In-App Provider Credentials) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin configure and change the active assistant provider/credentials from inside the panel (Operations Center → "Jarvis AI" tab), applied immediately with no redeploy — replacing the current env-var-only configuration shipped in `:v65`.

**Architecture:** A new single-record store (`lib/assistantConfigStore.js`) holds the active provider config, with the API key encrypted via the already-shipped `lib/secretBox.js` (same mechanism as Backup targets/Alert webhook secrets). New admin-only routes (`routes/assistantConfig.js`) do CRUD + a test-connection dry run. `server.js`'s boot-time `assistant` object is replaced with a `resolveAssistant()` function, re-reading the store (and decrypting) on every request — no restart needed to pick up a change. The existing `routes/assistant.js` (any-authenticated status/explain) and `lib/assistant.js`'s `createAssistant(...)` factory are otherwise unchanged; this plan only changes what feeds them and when.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-04-incus-control-jarvis-ai-config-design.md` — read it once before starting.
- **Env var configuration is removed entirely** — `ASSISTANT_PROVIDER`/`ANTHROPIC_API_KEY`/`OPENAI_API_KEY`/`GEMINI_API_KEY`/`OLLAMA_BASE_URL`/`ASSISTANT_MODEL` are no longer read anywhere in the app after this plan. Confirmed via `grep`: the live `k8s/incus-control/deployment.yaml` has none of these set today, so there is no migration to design for.
- **Current exact state, verified by direct reads before writing this plan** (grounding facts the implementers must not re-derive from stale assumptions):
  - `incus-control/routes/assistant.js` currently: `assistantRoutes({ getAssistant })`, both routes call the SYNC `getAssistant()` accessor. This changes to `assistantRoutes({ resolveAssistant })` with an ASYNC accessor (`await resolveAssistant()`), since resolving now requires a file read.
  - `incus-control/server.js` line 58 currently ends `..., assistant = createAssistant({ provider: process.env.ASSISTANT_PROVIDER || '', apiKey: ..., baseUrl: ..., model: process.env.ASSISTANT_MODEL }) } = {}) {` — this entire env-var-driven default is deleted. Line 248 currently `app.use(assistantRoutes({ getAssistant: () => assistant }));` — becomes `app.use(assistantRoutes({ resolveAssistant: doResolveAssistant }));` (see Task 3).
  - The established "resolved-with-real-default" closure pattern already used in `server.js` (e.g. line 93 `const resolvedClientFactory = clientFactory || makeClientFactory({ getConfig });`, line 100 `const resolvedOpenBackupStream = openBackupStream || (async ({...}) => {...});`) is what `resolveAssistant`'s wiring must follow — an injectable parameter that, when not supplied (real runtime, not tests), falls back to a closure built inside `createApp`'s body (closures need `assistantConfigStore`/`backupSecret`, which don't exist yet at parameter-default-evaluation time, hence why this can't be a simple top-level default like the old `assistant = createAssistant(...)` was).
  - Default data-file path convention (e.g. line 108 `backupDataPath || join(__dirname, 'data', 'backups.json')`) — the new store gets `assistantConfigDataPath || join(__dirname, 'data', 'assistant-config.json')`.
  - `incus-control/lib/backupStore.js`'s `read`/`write`/`mutate` (atomic tmp-file-then-rename, serialized write queue that never poisons on error via `queue = run.catch(() => {})`) is the exact pattern the new store must copy — this is a single-record store, not a collection, so it's simpler than `backupStore.js`'s targets map, but the read/write/mutate mechanics are identical.
  - `incus-control/routes/backupTargets.js` is the exact precedent for the new config routes: `encryptSecret`/`decryptSecret` imported directly from `../lib/secretBox.js` (no injection needed — pure sync crypto, no I/O); `needSecret(res)` 501-guard pattern; secrets never returned in GET/PUT responses (destructured out before sending).
  - `incus-control/test/_agent.js`'s `makeApp` currently destructures `assistant` (an object) and passes it straight to `createApp`. This becomes `resolveAssistant` (a function) — same straight-through-passthrough pattern, following the precedent set when `:v65` made this exact kind of change to this exact option.
  - `document.body.dataset.role === 'admin'` is this codebase's established client-side admin-check (used at `public/app.js` lines 350, 2914, 2922, 2928, 3327, 3377) — use this, not a new mechanism, to gate the Jarvis AI config form.
  - The Operations Center's tab strip (`public/index.html`, inside `<nav class="center-tabs">`) and its 5 panels (`#center-overview`/`#center-health`/`#center-resources`/`#center-activity`/`#center-actions`) are SHARED markup reused by every "center" kind (operations, audit, updates, images, health, resource centers) — `openCenter(kind)` in `app.js` re-populates the same panel ids differently per kind. A 6th "Jarvis AI" tab/panel must be added to this shared markup but its tab BUTTON must only be visible when `kind === 'operations'` (toggled in `openCenter`), or it would incorrectly appear in every other center type too.
  - `setCenterTab(tab)` (app.js) just toggles `.active` on tab buttons/panels by `data-center-tab`/id match — it does not fetch or render content itself. All panel content (including the new Jarvis panel) must be fully rendered by `renderOperationsCenter()` up front, same as the other 5 panels are today.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: `lib/assistantConfigStore.js` — single-record config store

**Files:**
- Create: `incus-control/lib/assistantConfigStore.js`
- Test: `incus-control/test/assistant-config-store.test.js`

**Interfaces:**
- Produces: `createAssistantConfigStore(path) -> { getConfig(), setConfig(patch), clearConfig(), flush() }`.
  - `getConfig()` returns `{ schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '' }` when the file doesn't exist yet (ENOENT), or the parsed file contents otherwise.
  - `setConfig(patch)` merges `patch`'s own keys onto the current record (`Object.assign`-style — a key ABSENT from `patch` is left untouched; a key PRESENT in `patch`, even if falsy/empty-string, overwrites), persists, and returns the updated record. This is what lets the route layer implement "omit `apiKey` to keep the existing credential": the route simply doesn't include `credentialEnc` in the patch object when no new key was submitted.
  - `clearConfig()` resets the record back to the empty shape above and persists it.
  - `flush()` returns the current write-queue promise (test-only utility, matches `backupStore.js`'s `flush()`).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-config-store.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantConfigStore } from '../lib/assistantConfigStore.js';

async function freshStore() {
  const dir = await mkdtemp(join(tmpdir(), 'icp-assistant-cfg-'));
  return createAssistantConfigStore(join(dir, 'assistant-config.json'));
}

test('getConfig returns the empty shape when no file exists yet', async () => {
  const store = await freshStore();
  const cfg = await store.getConfig();
  assert.deepEqual(cfg, { schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '' });
});

test('setConfig merges given keys and persists them', async () => {
  const store = await freshStore();
  const updated = await store.setConfig({ provider: 'anthropic', credentialEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' } });
  assert.equal(updated.provider, 'anthropic');
  assert.deepEqual(updated.credentialEnc, { v: 1, iv: 'a', tag: 'b', ct: 'c' });
  const reread = await store.getConfig();
  assert.equal(reread.provider, 'anthropic');
});

test('setConfig omitting a key leaves its previous value untouched', async () => {
  const store = await freshStore();
  await store.setConfig({ provider: 'anthropic', credentialEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' }, baseUrl: '', model: '' });
  const updated = await store.setConfig({ provider: 'anthropic', baseUrl: '', model: 'claude-x' }); // no credentialEnc key this time
  assert.equal(updated.model, 'claude-x');
  assert.deepEqual(updated.credentialEnc, { v: 1, iv: 'a', tag: 'b', ct: 'c' }); // preserved
});

test('clearConfig resets to the empty shape', async () => {
  const store = await freshStore();
  await store.setConfig({ provider: 'ollama', baseUrl: 'http://ollama.local:11434' });
  const cleared = await store.clearConfig();
  assert.deepEqual(cleared, { schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '' });
  assert.deepEqual(await store.getConfig(), { schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '' });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-config-store.test.js`
Expected: FAIL — `../lib/assistantConfigStore.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/assistantConfigStore.js
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

const EMPTY = { schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '' };

export function createAssistantConfigStore(path) {
  let queue = Promise.resolve();

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { ...EMPTY }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); const result = await fn(data); await write(data); return result; });
    queue = run.catch(() => {}); // never poison the chain
    return run;
  }

  return {
    async getConfig() { return read(); },
    async setConfig(patch) {
      return mutate((data) => { Object.assign(data, patch); data.schemaVersion = 1; return data; });
    },
    async clearConfig() {
      return mutate((data) => { Object.assign(data, EMPTY); return data; });
    },
    async flush() { return queue; },
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-config-store.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/assistantConfigStore.js incus-control/test/assistant-config-store.test.js
git commit -m "feat(incus-control): single-record store for in-app Jarvis AI provider config"
```

---

### Task 2: `routes/assistantConfig.js` — admin config CRUD + test-connection

**Files:**
- Create: `incus-control/routes/assistantConfig.js`
- Test: `incus-control/test/assistant-config-api.test.js`

**Interfaces:**
- Consumes: `createAssistantConfigStore` (Task 1, via an injected `getAssistantConfigStore` accessor — not imported directly, matching how `routes/backupTargets.js` receives `getBackupStore`); `createAssistant` from `../lib/assistant.js` (already shipped, unchanged) via an injectable `createAssistantFn` parameter defaulting to the real one — **this injection point is REQUIRED so tests never make a real network call**, following this codebase's established injectable-function-with-real-default convention (e.g. `fetchLatestIncusVersion`).
- Produces: `assistantConfigRoutes({ getAssistantConfigStore, getBackupSecret, createAssistantFn = createAssistant }) -> Router`, registering 4 admin-only routes:
  - `GET /api/assistant/config` → `{ provider, baseUrl, model, hasCredential }` (never `credentialEnc`, never a decrypted key).
  - `PUT /api/assistant/config` → body `{ provider, apiKey?, baseUrl?, model? }`. `provider` must be `''` or one of `anthropic|openai|gemini|ollama` (400 otherwise). `baseUrl`/`model` are always set to whatever was given (default `''`) — full replace, no partial-merge for these two. `apiKey`, if given (non-empty), is encrypted via `encryptSecret` and stored as `credentialEnc`; if omitted/falsy, the previously-stored `credentialEnc` is left untouched (achieved by NOT including `credentialEnc` in the patch object passed to the store's `setConfig`). Encrypting requires `getBackupSecret()` to be truthy — `501` otherwise, but ONLY when an `apiKey` is actually being written (saving `provider`/`baseUrl`/`model` alone, e.g. for `ollama`, never requires `BACKUP_SECRET`). Returns the same shape as GET, plus `ok: true`.
  - `DELETE /api/assistant/config` → clears the store, `{ ok: true }`.
  - `POST /api/assistant/config/test` → body `{ provider, apiKey?, baseUrl?, model? }`. `provider` must be one of the 4 real values (400 otherwise — unlike PUT, `''` is not valid here, there's nothing to test). If `apiKey` is omitted AND the provider is one that needs a credential (`anthropic`/`openai`/`gemini`): look up the CURRENTLY STORED config; if its `provider` matches AND it has a `credentialEnc`, decrypt it (requires `getBackupSecret()`, `501` if unset) and use that as the effective key; otherwise respond `400 { error: 'apiKey is required to test this provider' }`. `baseUrl`/`model` are always taken directly from the request body (no stored-value fallback for these two — only the credential falls back). Build `createAssistantFn({ provider, apiKey: effectiveApiKey, baseUrl: baseUrl || '', model: model || '' })` and call `.explainText({ text: 'This is a connectivity test from Incus Control.', kind: undefined })`; on success respond `{ ok: true }`; on a thrown error respond `{ ok: false, error: e.expose ? e.message : 'connection test failed' }` (still HTTP 200 — a failed connectivity test is a normal, expected response shape, not a server error). This route does NOT save anything to the store.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-config-api.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import session from 'express-session';
import { assistantConfigRoutes } from '../routes/assistantConfig.js';
import { createAssistantConfigStore } from '../lib/assistantConfigStore.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Minimal harness: a real assistantConfigStore, a fake session-role middleware
// (this route module only needs req.session.user.role — no need to boot the
// whole app via test/_agent.js for a focused route test), and an injected
// createAssistantFn so no real network call is ever made.
async function harness({ backupSecret = 'test-secret', createAssistantFn, role = 'admin' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'icp-assistant-cfg-api-'));
  const store = createAssistantConfigStore(join(dir, 'assistant-config.json'));
  const app = express();
  app.use(express.json());
  app.use(session({ secret: 'x', resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => { req.session.user = { username: 'tester', role }; next(); });
  app.use(assistantConfigRoutes({ getAssistantConfigStore: () => store, getBackupSecret: () => backupSecret, ...(createAssistantFn ? { createAssistantFn } : {}) }));
  return { app, store };
}

test('non-admin is forbidden', async () => {
  const { app } = await harness({ role: 'operator' });
  const res = await request(app).get('/api/assistant/config');
  assert.equal(res.status, 403);
});

test('GET reflects an unconfigured store', async () => {
  const { app } = await harness();
  const res = await request(app).get('/api/assistant/config');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { provider: '', baseUrl: '', model: '', hasCredential: false });
});

test('PUT rejects an invalid provider', async () => {
  const { app } = await harness();
  const res = await request(app).put('/api/assistant/config').send({ provider: 'not-a-real-provider' });
  assert.equal(res.status, 400);
});

test('PUT with an apiKey but no BACKUP_SECRET returns 501', async () => {
  const { app } = await harness({ backupSecret: '' });
  const res = await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-test' });
  assert.equal(res.status, 501);
});

test('PUT for ollama (baseUrl only, no apiKey) never requires BACKUP_SECRET', async () => {
  const { app } = await harness({ backupSecret: '' });
  const res = await request(app).put('/api/assistant/config').send({ provider: 'ollama', baseUrl: 'http://ollama.local:11434' });
  assert.equal(res.status, 200);
  assert.equal(res.body.hasCredential, false);
});

test('PUT with an apiKey encrypts it, and the response never leaks the raw key', async () => {
  const { app } = await harness();
  const res = await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-super-secret' });
  assert.equal(res.status, 200);
  assert.equal(res.body.hasCredential, true);
  assert.equal(JSON.stringify(res.body).includes('sk-super-secret'), false);
});

test('PUT omitting apiKey on a subsequent save preserves the previously stored credential', async () => {
  const { app, store } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-super-secret' });
  const before = (await store.getConfig()).credentialEnc;
  const res = await request(app).put('/api/assistant/config').send({ provider: 'anthropic', model: 'claude-x' });
  assert.equal(res.status, 200);
  assert.equal(res.body.hasCredential, true);
  const after = (await store.getConfig()).credentialEnc;
  assert.deepEqual(after, before);
});

test('DELETE clears the stored config', async () => {
  const { app } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-x' });
  const del = await request(app).delete('/api/assistant/config');
  assert.equal(del.status, 200);
  const get = await request(app).get('/api/assistant/config');
  assert.deepEqual(get.body, { provider: '', baseUrl: '', model: '', hasCredential: false });
});

test('POST test-connection succeeds with a submitted apiKey via the injected fake', async () => {
  const calls = [];
  const createAssistantFn = (opts) => { calls.push(opts); return { enabled: true, explainText: async () => 'ok' }; };
  const { app } = await harness({ createAssistantFn });
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic', apiKey: 'sk-test', baseUrl: '', model: 'claude-x' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(calls[0].apiKey, 'sk-test');
  assert.equal(calls[0].model, 'claude-x');
});

test('POST test-connection surfaces an exposed provider error', async () => {
  const createAssistantFn = () => ({ enabled: true, explainText: async () => { const e = new Error('invalid x-api-key'); e.statusCode = 401; e.expose = true; throw e; } });
  const { app } = await harness({ createAssistantFn });
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic', apiKey: 'sk-bad' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: false, error: 'invalid x-api-key' });
});

test('POST test-connection masks a non-exposed error', async () => {
  const createAssistantFn = () => ({ enabled: true, explainText: async () => { throw new Error('ECONNREFUSED'); } });
  const { app } = await harness({ createAssistantFn });
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic', apiKey: 'sk-x' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: false, error: 'connection test failed' });
});

test('POST test-connection with no apiKey and none stored returns 400', async () => {
  const { app } = await harness();
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic' });
  assert.equal(res.status, 400);
});

test('POST test-connection with no apiKey falls back to the stored, decrypted credential for the same provider', async () => {
  const calls = [];
  const createAssistantFn = (opts) => { calls.push(opts); return { enabled: true, explainText: async () => 'ok' }; };
  const { app } = await harness({ createAssistantFn });
  await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-stored' });
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic' });
  assert.equal(res.status, 200);
  assert.equal(calls[0].apiKey, 'sk-stored');
});

test('POST test-connection rejects an invalid provider', async () => {
  const { app } = await harness();
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'not-a-real-provider', apiKey: 'x' });
  assert.equal(res.status, 400);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-config-api.test.js`
Expected: FAIL — `../routes/assistantConfig.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/routes/assistantConfig.js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';
import { createAssistant } from '../lib/assistant.js';

const PROVIDERS = ['anthropic', 'openai', 'gemini', 'ollama'];
const NEEDS_CREDENTIAL = new Set(['anthropic', 'openai', 'gemini']);

export function assistantConfigRoutes({ getAssistantConfigStore, getBackupSecret, createAssistantFn = createAssistant }) {
  const router = Router();
  const admin = requireRole('admin');
  const needSecret = (res) => {
    if (!getBackupSecret()) { res.status(501).json({ error: 'Jarvis AI credentials require BACKUP_SECRET to be configured on the deployment' }); return false; }
    return true;
  };
  const publicShape = (cfg) => ({ provider: cfg.provider || '', baseUrl: cfg.baseUrl || '', model: cfg.model || '', hasCredential: !!cfg.credentialEnc });

  router.get('/api/assistant/config', admin, asyncHandler(async (_req, res) => {
    res.json(publicShape(await getAssistantConfigStore().getConfig()));
  }));

  router.put('/api/assistant/config', admin, asyncHandler(async (req, res) => {
    const { provider, apiKey, baseUrl, model } = req.body || {};
    if (provider !== '' && !PROVIDERS.includes(provider)) return res.status(400).json({ error: 'invalid provider' });
    const patch = { provider: provider || '', baseUrl: baseUrl || '', model: model || '' };
    if (apiKey) {
      if (!needSecret(res)) return;
      patch.credentialEnc = encryptSecret(apiKey, getBackupSecret());
    }
    const cfg = await getAssistantConfigStore().setConfig(patch);
    res.json({ ok: true, ...publicShape(cfg) });
  }));

  router.delete('/api/assistant/config', admin, asyncHandler(async (_req, res) => {
    await getAssistantConfigStore().clearConfig();
    res.json({ ok: true });
  }));

  router.post('/api/assistant/config/test', admin, asyncHandler(async (req, res) => {
    const { provider, apiKey, baseUrl, model } = req.body || {};
    if (!PROVIDERS.includes(provider)) return res.status(400).json({ error: 'invalid provider' });
    let effectiveApiKey = apiKey || '';
    if (!effectiveApiKey && NEEDS_CREDENTIAL.has(provider)) {
      const cfg = await getAssistantConfigStore().getConfig();
      if (cfg.provider === provider && cfg.credentialEnc) {
        if (!needSecret(res)) return;
        effectiveApiKey = decryptSecret(cfg.credentialEnc, getBackupSecret());
      } else {
        return res.status(400).json({ error: 'apiKey is required to test this provider' });
      }
    }
    const assistant = createAssistantFn({ provider, apiKey: effectiveApiKey, baseUrl: baseUrl || '', model: model || '' });
    try {
      await assistant.explainText({ text: 'This is a connectivity test from Incus Control.', kind: undefined });
      res.json({ ok: true });
    } catch (e) {
      res.json({ ok: false, error: e.expose ? e.message : 'connection test failed' });
    }
  }));

  return router;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-config-api.test.js`
Expected: PASS (14 tests). Note: if `requireRole`/session/express-session wiring in the test harness doesn't match this codebase's actual auth middleware shape exactly, READ `incus-control/auth/auth.js` and an existing focused route test (if any exist that don't go through full `test/_agent.js`) first and adjust the harness — the important thing is that `req.session.user.role` (or whatever `requireRole` actually reads) is set correctly before the router runs; if this codebase has no precedent for a standalone route-level test harness, fall back to building the harness through `test/_agent.js`'s `makeApp`/`loggedInAgent` instead (register `assistantConfigRoutes` there is NOT an option since it's not part of `createApp` until Task 3 — in that case, mount `assistantConfigRoutes` directly on a fresh `express()` app alongside the SAME session/auth middleware `test/_agent.js` itself sets up, by reading how `createApp` wires session+auth in `server.js` and replicating just that much).

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/assistantConfig.js incus-control/test/assistant-config-api.test.js
git commit -m "feat(incus-control): admin routes for Jarvis AI provider config CRUD + test-connection"
```

---

### Task 3: Wire `resolveAssistant` through `server.js`, `routes/assistant.js`, `test/_agent.js`

**Files:**
- Modify: `incus-control/server.js`
- Modify: `incus-control/routes/assistant.js`
- Modify: `incus-control/test/_agent.js`
- Modify: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- `assistantRoutes({ resolveAssistant })` (replaces `assistantRoutes({ getAssistant })`) — `resolveAssistant` is an ASYNC function (no args) returning `{ enabled, explainText }`. `GET /api/assistant/status` becomes `res.json({ enabled: (await resolveAssistant()).enabled })`. `POST /api/assistant/explain`'s guard becomes `const assistant = await resolveAssistant(); if (!assistant.enabled) return res.status(501)...`, and the explain call becomes `await assistant.explainText({ text: bounded, kind })` (resolve once per request, not twice — avoid calling `resolveAssistant()` a second time after the enabled check).
- `server.js`: delete the old `assistant = createAssistant({...process.env...})` default parameter entirely (see Global Constraints for its exact current text). Add a new `createApp` parameter `assistantConfigDataPath` (no default in the parameter list — resolved inside the body like `backupDataPath` is) and a new parameter `resolveAssistant` (no default in the parameter list either, for the reason given in Global Constraints — closures need body-scoped values). Inside the body, after other stores are constructed (near where `backupStore` is built): construct `const assistantConfigStore = createAssistantConfigStore(assistantConfigDataPath || join(__dirname, 'data', 'assistant-config.json'));`, then build the real default:

```js
const doResolveAssistant = resolveAssistant || (async () => {
  const cfg = await assistantConfigStore.getConfig();
  const apiKey = cfg.credentialEnc ? decryptSecret(cfg.credentialEnc, backupSecret) : undefined;
  return createAssistant({ provider: cfg.provider, apiKey, baseUrl: cfg.baseUrl, model: cfg.model });
});
```

  Register both routers where `assistantRoutes` is currently registered: `app.use(assistantRoutes({ resolveAssistant: doResolveAssistant }));` followed by `app.use(assistantConfigRoutes({ getAssistantConfigStore: () => assistantConfigStore, getBackupSecret: () => backupSecret }));`. Add the two new imports (`import { createAssistantConfigStore } from './lib/assistantConfigStore.js';`, `import { assistantConfigRoutes } from './routes/assistantConfig.js';`, `import { decryptSecret } from './lib/secretBox.js';` — check whether `server.js` already imports anything from `./lib/secretBox.js` before adding a duplicate import line).
- `test/_agent.js`: `makeApp`'s `assistant` option is renamed to `resolveAssistant` (still a straight passthrough to `createApp`), and a `assistantConfigDataPath` local (auto `join(dir, 'assistant-config.json')`, same as `backupDataPath`'s existing pattern) is added and threaded through the `createApp({...})` call, exactly like every other `*DataPath` option there already is.
- `test/assistant-api.test.js`: every `makeApp(...)` call's `assistant: {...}` fake is renamed to `resolveAssistant: async () => ({...})` (same fake shape, now wrapped as an async factory instead of a plain object) — preserve every existing scenario/assertion, this is a mechanical reshape only.

- [ ] **Step 1: Update the tests first**

Read the CURRENT `incus-control/test/assistant-api.test.js` in full and rewrite its `makeApp(...)` calls per the Interfaces section above — each `assistant: {enabled: X, explainText: fn}` becomes `resolveAssistant: async () => ({enabled: X, explainText: fn})`. Do not remove or weaken any existing assertion.

Then ADD two new tests to the same file that exercise the REAL default `doResolveAssistant` closure end-to-end (every other test in this file injects a fake `resolveAssistant`, which is correct for testing the ROUTE layer, but leaves the actual store-read-then-decrypt-then-createAssistant wiring inside `server.js` completely untested — these two tests close that gap, per the spec's Testing section). Do NOT inject `resolveAssistant` in these two — call `makeApp({ backupSecret: 'test-secret' })` with no `resolveAssistant` override, letting `createApp` build its real default; `makeApp` already auto-derives a per-test-tmp-dir `assistantConfigDataPath` the same way it does `backupDataPath`, per this task's Step 3 changes to `test/_agent.js`, so no extra path plumbing is needed here. Drive the flow entirely through the real HTTP config routes registered by this same task:

```js
test('the real resolveAssistant default reflects a saved ollama config with no credential needed (no network call — status is a pure sync check)', async () => {
  const { app } = await makeApp({ backupSecret: 'test-secret' });
  const agent = await loggedInAgent(app);
  await agent.put('/api/assistant/config').send({ provider: 'ollama', baseUrl: 'http://ollama.local:11434' }).expect(200);
  const res = await agent.get('/api/assistant/status');
  assert.equal(res.body.enabled, true);
});

test('the real resolveAssistant default decrypts a stored credential via BACKUP_SECRET (still no network call — status only checks enabled)', async () => {
  const { app } = await makeApp({ backupSecret: 'test-secret' });
  const agent = await loggedInAgent(app);
  await agent.put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-test-value' }).expect(200);
  const res = await agent.get('/api/assistant/status');
  assert.equal(res.body.enabled, true);
});
```

`loggedInAgent` is already imported at the top of this file per its existing content.

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — `routes/assistant.js`/`server.js`/`test/_agent.js` still use the old sync `assistant`-object shape at this point.

- [ ] **Step 3: Implement**

Make the changes described in the Interfaces section to `incus-control/routes/assistant.js`, `incus-control/server.js`, and `incus-control/test/_agent.js`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS (all tests, using the new async `resolveAssistant` fakes).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail. Confirm no leftover reference to the old shape: `grep -rn "getAssistant\b" incus-control/ --include=*.js | grep -v assistantConfig` should return nothing (the old sync `getAssistant` accessor name must be fully gone from `routes/assistant.js`/`server.js`/`test/_agent.js`/`test/assistant-api.test.js`).

- [ ] **Step 5: Commit**

```bash
git add incus-control/server.js incus-control/routes/assistant.js incus-control/test/_agent.js incus-control/test/assistant-api.test.js
git commit -m "feat(incus-control): resolve the assistant from the in-app config store on every request, not once at boot"
```

---

### Task 4: "Jarvis AI" tab in the Operations Center

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/jarvis-tab-ui.test.js`

**Interfaces:**
- Consumes: `GET /api/assistant/status` (unchanged, any-authenticated), `GET/PUT/DELETE /api/assistant/config`, `POST /api/assistant/config/test` (Task 2, admin-only — the frontend must handle a `403` gracefully for non-admin roles by simply not rendering the form, not by surfacing an error).
- Produces: a `renderJarvisTab()` function, called from `renderOperationsCenter()` (only ever invoked when `kind === 'operations'`) — mirrors how the other 5 panels are populated inline within that same function, not a separate dispatch path.

- [ ] **Step 1: Add the tab button + panel to the shared Operations Center markup**

In `incus-control/public/index.html`, inside `<nav class="center-tabs" aria-label="Workspace sections">`, add a 6th tab button after "Actions":

```html
<button class="tab" data-center-tab="jarvis" id="tab-jarvis">Jarvis AI</button>
```

Immediately after `<div id="center-actions" class="center-panel"></div>`, add the matching panel:

```html
<div id="center-jarvis" class="center-panel"></div>
```

- [ ] **Step 2: Gate the tab button to only appear in the Operations Center**

In `incus-control/public/app.js`'s `openCenter(kind)` function (defined around where `main.classList.add('center-mode')` and `setActiveNav(navId)` appear), add one line hiding/showing `#tab-jarvis` based on `kind`:

```js
$('#tab-jarvis').classList.toggle('hidden', kind !== 'operations');
```

Place this call right after the existing `setCenterTab('overview');` line in `openCenter`, so it runs on every center switch (audit/updates/resource centers hide the tab; the operations center shows it). Also add `'center-jarvis'` to the two existing arrays that clear/reset panel content in `openCenter` (the `['center-overview','center-health','center-resources','center-activity','center-actions'].forEach(...)` loading-placeholder loop, and the equivalent error-fallback loop in the `catch` block) — harmless for non-operations centers since the tab stays hidden regardless, but keeps the panel's DOM state consistent with its siblings.

- [ ] **Step 3: Implement `renderJarvisTab()` and call it from `renderOperationsCenter()`**

Add a new function in `app.js` (near `renderOperationsCenter`, which already exists and ends with the automation-runs fetch):

```js
async function renderJarvisTab() {
  const isAdmin = document.body.dataset.role === 'admin';
  let status = { enabled: false };
  try { status = await api('GET', '/api/assistant/status'); } catch (_e) { /* leave default */ }
  let cfg = null;
  if (isAdmin) {
    try { cfg = await api('GET', '/api/assistant/config'); } catch (_e) { cfg = null; }
  }
  const statusLine = status.enabled
    ? `<p class="eyebrow">Jarvis AI</p><h3>Enabled${cfg?.provider ? ` — ${escapeHtml(cfg.provider)}` : ''}</h3>`
    : `<p class="eyebrow">Jarvis AI</p><h3>Not configured</h3>`;
  if (!isAdmin) {
    $('#center-jarvis').innerHTML = `<div class="center-grid"><article class="center-card center-wide">${statusLine}<p>Log and error explanations are available wherever this indicator shows Enabled. Ask an administrator to configure a provider.</p></article></div>`;
    return;
  }
  const providerOptions = ['', 'anthropic', 'openai', 'gemini', 'ollama']
    .map((p) => `<option value="${p}" ${cfg?.provider === p ? 'selected' : ''}>${p === '' ? 'Not configured' : p}</option>`).join('');
  const needsKey = cfg && ['anthropic', 'openai', 'gemini'].includes(cfg.provider);
  const needsBaseUrl = cfg && cfg.provider === 'ollama';
  $('#center-jarvis').innerHTML = `<div class="center-grid">
    <article class="center-card center-wide">
      ${statusLine}
      <form id="jarvis-form" class="jarvis-form">
        <label>Provider<select id="jarvis-provider">${providerOptions}</select></label>
        <label id="jarvis-key-row" class="${needsKey ? '' : 'hidden'}">API key<input id="jarvis-apikey" type="password" placeholder="${cfg?.hasCredential ? '(unchanged — leave blank to keep)' : ''}" autocomplete="off" /></label>
        <label id="jarvis-baseurl-row" class="${needsBaseUrl ? '' : 'hidden'}">Base URL<input id="jarvis-baseurl" type="text" value="${escapeHtml(cfg?.baseUrl || '')}" placeholder="http://ollama.local:11434" /></label>
        <label>Model override (optional)<input id="jarvis-model" type="text" value="${escapeHtml(cfg?.model || '')}" placeholder="provider default" /></label>
        <div class="jarvis-actions">
          <button class="primary" type="submit">Save</button>
          <button class="ghost" type="button" id="jarvis-test">Test connection</button>
          <button class="ghost" type="button" id="jarvis-clear">Clear</button>
        </div>
        <p id="jarvis-result" class="muted"></p>
      </form>
    </article>
  </div>`;
  const providerSel = $('#jarvis-provider');
  providerSel.addEventListener('change', () => {
    const p = providerSel.value;
    $('#jarvis-key-row').classList.toggle('hidden', !['anthropic', 'openai', 'gemini'].includes(p));
    $('#jarvis-baseurl-row').classList.toggle('hidden', p !== 'ollama');
  });
  $('#jarvis-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { provider: providerSel.value, baseUrl: $('#jarvis-baseurl').value.trim(), model: $('#jarvis-model').value.trim() };
    const key = $('#jarvis-apikey').value;
    if (key) body.apiKey = key;
    try { await api('PUT', '/api/assistant/config', body); $('#jarvis-result').textContent = 'Saved.'; await renderJarvisTab(); }
    catch (err) { $('#jarvis-result').textContent = `Save failed: ${err.message}`; }
  });
  $('#jarvis-test').addEventListener('click', async () => {
    const body = { provider: providerSel.value, baseUrl: $('#jarvis-baseurl').value.trim(), model: $('#jarvis-model').value.trim() };
    const key = $('#jarvis-apikey').value;
    if (key) body.apiKey = key;
    $('#jarvis-result').textContent = 'Testing…';
    try {
      const res = await api('POST', '/api/assistant/config/test', body);
      $('#jarvis-result').textContent = res.ok ? 'Connection succeeded.' : `Connection failed: ${res.error}`;
    } catch (err) { $('#jarvis-result').textContent = `Test failed: ${err.message}`; }
  });
  $('#jarvis-clear').addEventListener('click', async () => {
    if (!confirm('Clear the configured Jarvis AI provider?')) return;
    try { await api('DELETE', '/api/assistant/config'); await renderJarvisTab(); }
    catch (err) { $('#jarvis-result').textContent = `Clear failed: ${err.message}`; }
  });
}
```

Then, inside the EXISTING `renderOperationsCenter()` function, add one line calling `await renderJarvisTab();` — add it near the end, after the existing automation-runs fetch block (so the tab loads alongside, not blocking, the rest of the center's content). Wrap it so a Jarvis-tab failure can't break the rest of the center: `try { await renderJarvisTab(); } catch (_e) { $('#center-jarvis').innerHTML = '<div class="center-empty">Unable to load Jarvis AI status.</div>'; }`.

- [ ] **Step 4: Add minimal CSS for the new form (if `.jarvis-form`/`.jarvis-actions` don't already resolve to something sane via existing generic form/button styles)**

Check `incus-control/public/style.css` (or wherever this project's stylesheet lives — confirm the filename first) for how other admin forms in this codebase are styled (e.g. the Alert config dialog's form, or the Backup targets add-form) and reuse those existing classes/patterns rather than inventing new ones, UNLESS the existing generic `label`/`input`/`button` styles already look acceptable unstyled (this app's neon theme applies broad base styles to bare form elements — check before adding new CSS rules that might just duplicate what already applies).

- [ ] **Step 5: Write the UI string-assertion test**

```js
// incus-control/test/jarvis-tab-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the Jarvis AI tab button and panel exist in the Operations Center markup', () => {
  assert.match(html, /data-center-tab="jarvis"/);
  assert.match(html, /id="center-jarvis"/);
});

test('the tab button is gated to only show in the operations center', () => {
  assert.match(js, /tab-jarvis['"]\)\.classList\.toggle\('hidden', kind !== 'operations'\)/);
});

test('renderJarvisTab hides the config form for non-admin roles', () => {
  assert.match(js, /async function renderJarvisTab/);
  assert.match(js, /isAdmin = document\.body\.dataset\.role === 'admin'/);
});

test('renderJarvisTab is invoked from renderOperationsCenter', () => {
  const fnBody = js.slice(js.indexOf('async function renderOperationsCenter'), js.indexOf('async function renderOperationsCenter') + 4000);
  assert.match(fnBody, /renderJarvisTab\(\)/);
});
```

- [ ] **Step 6: Run to verify it passes**

Run: `cd incus-control && node --test test/jarvis-tab-ui.test.js`
Expected: PASS (4 tests)

Then: `node --check public/app.js` (syntax check — this codebase has no JS test runner/DOM harness for `app.js`, only string-assertion tests, so a syntax check is the only mechanical guard against a typo breaking the whole file).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/jarvis-tab-ui.test.js
git commit -m "feat(incus-control): Jarvis AI tab in the Operations Center (admin config form + status for all roles)"
```

---

### Task 5: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag (`:v66`, the number after `:v65`), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API:
1. `GET /api/assistant/status` → still `{enabled:false}` (nothing configured yet — no regression from `:v65`'s already-verified inactive-by-default state).
2. `GET /api/assistant/config` (admin) → `{provider:'',baseUrl:'',model:'',hasCredential:false}`.
3. `PUT /api/assistant/config` with a throwaway/fake `provider:'ollama', baseUrl:'http://127.0.0.1:1'` (a value that will fail to connect, but doesn't risk a real credential) → confirm `200` and `GET /api/assistant/status` now reports `{enabled:true}` (ollama only needs a `baseUrl`, no credential, so this alone flips `enabled`) — this is the key regression check for "no restart needed."
4. `POST /api/assistant/config/test` with that same unreachable `baseUrl` → confirm `{ok:false, error:...}` (expect a connection-refused-style message) rather than a 500 — proves the test-connection endpoint's error handling works against a REAL (if unreachable) network call, not just the injected fakes from Task 2's tests.
5. `DELETE /api/assistant/config` → confirm `GET /api/assistant/status` reverts to `{enabled:false}`.
6. Clean up the throwaway admin exactly as in every prior verification (create → use → delete, never the user's own credentials).

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis AI in-app config shipped on `:vNN` — the assistant's provider/credentials are now configured entirely from the Operations Center's "Jarvis AI" tab (admin-only form; status visible to all roles), applied immediately with no redeploy; the prior env-var-only configuration path (`ASSISTANT_PROVIDER` etc., shipped `:v65`) is fully removed. Note this is sub-project 1 of the broader "Jarvis" vision — the chatbot UI (reworking "no chatbot bolted on") is the next, separately-designed sub-project.
