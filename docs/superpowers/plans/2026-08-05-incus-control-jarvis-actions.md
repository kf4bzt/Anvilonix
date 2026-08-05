# Incus Control — Jarvis Actions (Phase 1) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Jarvis Chat read specific live data on demand (list/inspect instances) and propose creating a container/VM — with every write always requiring an explicit human preview + approval, per `PRODUCT_VISION.md`'s AI safety model.

**Architecture:** Jarvis's system prompt gains instructions to emit a fenced ` ```jarvis-action ` JSON block when it wants to read something specific or propose a write. A pure parser extracts and validates this out of the reply. Reads execute immediately (server-side, existing client methods) and loop the result back into a follow-up `chat()` call, capped at 3 round-trips. Writes are validated (reusing the exact same spec-builder the direct Create-instance route uses) then stored server-side in a short-lived ticket (reusing the existing `lib/wsTickets.js` ticket-store abstraction, not a bespoke new store) — the client gets back an id + a server-generated description, and can approve or reject via two new routes. Approval re-checks role AND session ownership, then executes through the same code path the direct API uses.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-05-incus-control-jarvis-actions-design.md` — read it once before starting.
- **Refinements of the spec, decided while grounding this plan (not contradictions — necessary precisions found by reading the actual current code):**
  1. **Reuse `lib/wsTickets.js`'s `createTicketStore({ttlMs}) -> {issue(data)->token, consume(token)->data|null}` for pending actions, instead of writing a new bespoke `lib/pendingActionStore.js`.** This module already exists, is already tested, and is EXACTLY the "short-lived ticket, consume-once" shape the spec asked for (it's what the console/log-follow WebSocket auth already uses) — writing a second implementation of the same idea would be pure duplication. `issue(data)` takes an arbitrary `data` payload (here: `{userId, tool, spec, serverId, description}`) and returns an opaque token used as the action id; `consume(token)` atomically returns-and-deletes, returning `null` on missing/expired (no separate "check ownership" method needed — the caller inspects the returned `data.userId` after consuming).
  2. **Approval role-gating uses ordinary `requireRole('operator')` middleware on the route, exactly like every other operator-gated route in this codebase** (`routes/instances.js`'s create/delete/action routes all do this) — the spec's wording ("the role check happens inside, not at the route-gate level") overcomplicated this; there's no reason to deviate from the established middleware pattern. Session-OWNERSHIP (does `req.session.userId` match the `userId` the action was issued to) is the one check that genuinely must happen inside the handler, after `consume(...)`, since it depends on the ticket's payload.
  3. **The read-tool loop's injected "tool result" message MUST use `role: 'user'`, never a new `'tool'` role.** This is not a stylistic choice — it directly avoids re-introducing the exact bug just fixed in Jarvis Chat's final review (a non-`user`/`assistant` role reaching a provider breaks Anthropic's Messages API and, because the bad entry doesn't get cleaned up, cascades into every subsequent turn). The chat route already filters `messages` to `user`/`assistant` roles only (see `incus-control/routes/assistant.js`'s existing `messages.filter(...)` — verified present) — the injected tool-result message must be constructed as `{role:'user', content: '[Tool result] ...'}` so it passes that same filter naturally, not bypass it.
  4. **The read-tool loop's intermediate messages (the directive-bearing assistant turn, the injected tool-result turn) are pure server-side scratch state for that one request — they are NEVER returned to the client and NEVER stored in the client's own `jarvisMessages` array.** The client's conversation history stays exactly as it is today: one user turn, one final assistant turn per exchange. Only the LAST reply (after the loop resolves or hits its cap) is returned as `{reply, trimmed, pendingAction}`.
  5. **A pending write action's `pendingAction.description` is a SERVER-GENERATED string built from the validated spec by a small pure function — never sourced from the LLM's own prose.** This is a deliberate safety property: what the approval card factually claims Jarvis wants to do is deterministic and trustworthy regardless of what the model wrote (or didn't write) alongside the directive block. If Jarvis's reply has no visible prose at all (pure directive, no surrounding text), `reply` is simply an empty string and the UI falls back to showing only the action card.
- **Current exact state of `incus-control/routes/assistant.js`** (verified by direct read, post-`:v67` + today's system-role-filter fix): `MAX_TEXT_LENGTH=12000`, `MAX_CONVERSATION_LENGTH=16000`, `JARVIS_PERSONA` (a module-level string), `boundMessages(messages)` (oldest-first trim), `assistantRoutes({resolveAssistant, buildSnapshot})` with three routes (`GET /api/assistant/status`, `POST /api/assistant/explain`, `POST /api/assistant/chat`). The chat route already filters `messages` to `role==='user'||role==='assistant'` before anything else. This plan extends `JARVIS_PERSONA`, adds directive-handling logic to the chat route, and adds two new routes in this same file.
- **Current exact state of `incus-control/routes/instances.js`** (verified by direct read): `buildCreateSpec(body)` is a MODULE-PRIVATE function (not exported) that builds an Incus create spec from `{name, type, image|imageFingerprint, imageServer, protocol, profiles, cpu, memory, disk, pool, ports}` — handles OCI vs simplestreams source, VM `agent:config` device auto-add, and calls `proxyDevicesFromPorts(body.ports)` (which safely returns `{}` for `undefined`/non-array `ports` — verified, no need to always supply `ports`). The direct create route (`POST /api/servers/:serverId/instances`, operator-gated) additionally validates `isValidInstanceName`, requires `image`||`imageFingerprint`, optionally attaches a network (`body.network`, async client lookup) and a cluster target member — Phase 1's Jarvis `create_instance` tool deliberately OMITS network/target/start-after-create from its schema (explicitly deferred, keeping this phase's write path to bare creation only, avoiding the async network-lookup branch entirely).
- **Current exact state of `incus-control/auth/auth.js`**: `requireRole(minRole)` returns Express middleware reading `req.session?.role` against a rank table, responding `403 {error:'forbidden'}` on failure — this exact middleware, unmodified, is reused for the approve route. `req.session.userId` (verified via `routes/auth.js`'s `/login` handler, which sets `req.session = {userId, username, role}`) is what the approval handler compares against a consumed ticket's `userId`.
- **Current exact state of `incus-control/lib/instanceView.js`**: `projectInstance(inst, serverName)` — the same compact projection already used by `GET /api/servers/:serverId/instances` and by `lib/assistantSnapshot.js` — reused unchanged for both read tools' results (never the raw Incus object).
- **Current exact state of `incus-control/lib/validate.js`**: exports `isValidInstanceName(name)` — reused unchanged for validating a proposed `create_instance` directive's `name` field before it's ever shown as a pending action.
- **`server.js`'s current assistant-related wiring** (verified by direct read, line numbers as of this plan's writing — re-verify at implementation time since line numbers drift): imports at lines 52-56 (`assistantRoutes`, `createAssistant`, `buildSnapshot as buildFleetSnapshot`, `createAssistantConfigStore`, `assistantConfigRoutes`); `getServerStore`/`resolvedClientFactory` locals exist well before the assistant section; `doResolveAssistant`/`doBuildSnapshot` closures around lines 107-111; registration lines 252-253 (`assistantRoutes(...)`, `assistantConfigRoutes(...)`). `instanceRoutes(...)` is registered at line 238, already receiving `getServerStore`/`clientFactory: resolvedClientFactory` — the new action routes reuse these exact same accessors, not new ones.
- **A pre-existing, unrelated bug was found and fixed separately before this plan started** (commit `721bcbe`): the Jarvis AI config tab and the Jarvis chat panel both used `id="jarvis-form"`, a DOM collision. Already fixed — not something any task in this plan needs to touch, but noted so no task "rediscovers" and re-fixes it.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: `lib/assistantDirective.js` — parse the fenced action block

**Files:**
- Create: `incus-control/lib/assistantDirective.js`
- Test: `incus-control/test/assistant-directive.test.js`

**Interfaces:**
- Produces: `parseDirective(replyText) -> { directive: object|null, visibleText: string }`.
  - Looks for a fenced code block tagged ` ```jarvis-action ` (case-sensitive tag) anywhere in `replyText`. If none is found, returns `{ directive: null, visibleText: replyText }` (unchanged, verbatim).
  - If found, attempts `JSON.parse` on the block's contents. On a JSON parse failure, OR if the parsed object doesn't match one of the three known shapes below, treats it as if no directive were found — BUT still strips the (invalid) fence out of `visibleText` (a malformed block is never shown raw to the user).
  - Known valid shapes (strict validation — every field checked, wrong/missing type ⇒ invalid):
    - `{type:'read', tool:'list_instances', server: string}`
    - `{type:'read', tool:'get_instance', server: string, instance: string}`
    - `{type:'write', tool:'create_instance', server: string, spec: {name: string, type: 'container'|'virtual-machine', image?: string, imageFingerprint?: string, profiles?: string[], cpu?: string, memory?: string}}` (at least one of `image`/`imageFingerprint` must be present as a non-empty string; `profiles`, if present, must be an array of strings; `cpu`/`memory`, if present, must be strings).
  - On a valid directive, `visibleText` is `replyText` with the fenced block (including its fence markers) removed, then trimmed.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/assistant-directive.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDirective } from '../lib/assistantDirective.js';

test('no fenced block at all returns the reply unchanged with a null directive', () => {
  const result = parseDirective('Here is a plain answer with no directive.');
  assert.equal(result.directive, null);
  assert.equal(result.visibleText, 'Here is a plain answer with no directive.');
});

test('a valid list_instances read directive is parsed and stripped from the visible text', () => {
  const reply = 'Let me check that for you.\n```jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_instances', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Let me check that for you.');
});

test('a valid get_instance read directive is parsed', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"get_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'get_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, '');
});

test('a valid create_instance write directive is parsed, with visible prose preserved alongside it', () => {
  const reply = 'I can create that for you — please review the proposal.\n```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12","profiles":["default"]}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'images:debian/12', profiles: ['default'] } });
  assert.equal(result.visibleText, 'I can create that for you — please review the proposal.');
});

test('a create_instance directive missing both image and imageFingerprint is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container"}}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('an unknown tool name is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"delete_everything","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('malformed JSON inside the fence is treated as no directive, and the invalid fence is still stripped from visible text', () => {
  const reply = 'Sure, one moment.\n```jarvis-action\nthis is not valid json {{{\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
  assert.equal(result.visibleText, 'Sure, one moment.');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — `../lib/assistantDirective.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/assistantDirective.js
// Parses the single fenced ```jarvis-action JSON block Jarvis may emit when it
// wants to read specific data or propose a write. Anything malformed or
// unrecognized degrades to "no directive" rather than erroring — this is
// parsed from model output, which is never fully trustworthy input.

const FENCE_RE = /```jarvis-action\s*\n([\s\S]*?)\n```/;

function isNonEmptyString(v) { return typeof v === 'string' && v.length > 0; }
function isStringArray(v) { return Array.isArray(v) && v.every((x) => typeof x === 'string'); }

function validate(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.type === 'read' && parsed.tool === 'list_instances') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_instances', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'get_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'read', tool: 'get_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'create_instance') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!isNonEmptyString(spec.name)) return null;
    if (spec.type !== 'container' && spec.type !== 'virtual-machine') return null;
    if (!isNonEmptyString(spec.image) && !isNonEmptyString(spec.imageFingerprint)) return null;
    if ('profiles' in spec && !isStringArray(spec.profiles)) return null;
    if ('cpu' in spec && typeof spec.cpu !== 'string') return null;
    if ('memory' in spec && typeof spec.memory !== 'string') return null;
    const cleanSpec = { name: spec.name, type: spec.type };
    if (isNonEmptyString(spec.image)) cleanSpec.image = spec.image;
    if (isNonEmptyString(spec.imageFingerprint)) cleanSpec.imageFingerprint = spec.imageFingerprint;
    if (spec.profiles) cleanSpec.profiles = spec.profiles;
    if (spec.cpu) cleanSpec.cpu = spec.cpu;
    if (spec.memory) cleanSpec.memory = spec.memory;
    return { type: 'write', tool: 'create_instance', server: parsed.server, spec: cleanSpec };
  }
  return null;
}

export function parseDirective(replyText) {
  const match = FENCE_RE.exec(replyText);
  if (!match) return { directive: null, visibleText: replyText };
  const visibleText = (replyText.slice(0, match.index) + replyText.slice(match.index + match[0].length)).trim();
  let parsed;
  try { parsed = JSON.parse(match[1]); }
  catch { return { directive: null, visibleText }; }
  return { directive: validate(parsed), visibleText };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS (7 tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/assistantDirective.js incus-control/test/assistant-directive.test.js
git commit -m "feat(incus-control): parse Jarvis's fenced action directive out of a chat reply"
```

---

### Task 2: Extract `buildCreateSpec` into `lib/createInstanceSpec.js`

**Files:**
- Create: `incus-control/lib/createInstanceSpec.js`
- Modify: `incus-control/routes/instances.js`

**Interfaces:**
- Produces: `buildCreateSpec(body)` — MOVED VERBATIM (byte-for-byte identical logic) from its current module-private location in `routes/instances.js` into this new file, exported.
- Consumes (Task 4 will use this): `import { buildCreateSpec } from '../lib/createInstanceSpec.js';`

This is a pure mechanical extraction — no behavior change anywhere. `routes/instances.js`'s existing tests (already covering the create route's behavior, including `buildCreateSpec`'s OCI/simplestreams/VM-agent-config/ports logic indirectly through the route) must continue to pass completely unchanged, proving the extraction didn't alter anything.

- [ ] **Step 1: Extract the function**

Read the CURRENT `incus-control/routes/instances.js` in full first (it's not overly long) to copy `buildCreateSpec` and its imports (`proxyDevicesFromPorts`) exactly. Create:

```js
// incus-control/lib/createInstanceSpec.js
// Build the create-instance spec sent to Incus from a small request body.
// Extracted verbatim from routes/instances.js so both the direct Create
// dialog's route and Jarvis's create_instance write tool build a spec
// through the exact same validated path — Jarvis cannot propose a shape
// the normal UI wouldn't also accept.
import { proxyDevicesFromPorts } from './ports.js';

export function buildCreateSpec(body) {
  const isOci = body.protocol === 'oci';
  const spec = {
    name: body.name,
    type: isOci ? 'container' : (body.type === 'virtual-machine' ? 'virtual-machine' : 'container'),
  };
  if (body.imageFingerprint) {
    spec.source = { type: 'image', fingerprint: body.imageFingerprint };
  } else if (isOci) {
    spec.source = { type: 'image', alias: body.image, server: body.imageServer || 'https://docker.io', protocol: 'oci' };
  } else {
    spec.source = {
      type: 'image',
      alias: body.image,
      server: body.imageServer || 'https://images.linuxcontainers.org',
      protocol: 'simplestreams',
    };
  }
  if (Array.isArray(body.profiles) && body.profiles.length) spec.profiles = body.profiles;
  const config = {};
  if (body.cpu) config['limits.cpu'] = String(body.cpu);
  if (body.memory) config['limits.memory'] = String(body.memory);
  if (Object.keys(config).length) spec.config = config;
  const devices = {};
  if (body.disk) devices.root = { type: 'disk', pool: body.pool || 'default', path: '/', size: String(body.disk) };
  Object.assign(devices, proxyDevicesFromPorts(body.ports));
  // VMs require the agent config drive or they refuse to start ("requires an
  // agent:config disk be added"). The incus CLI adds this automatically; the API
  // does not, so add it ourselves for VMs unless the caller already defined one.
  if (spec.type === 'virtual-machine' && !devices.config) devices.config = { source: 'agent:config', type: 'disk' };
  if (Object.keys(devices).length) spec.devices = devices;
  return spec;
}
```

In `routes/instances.js`: delete the local `buildCreateSpec` function definition entirely, and add `import { buildCreateSpec } from '../lib/createInstanceSpec.js';` near its other local imports. Do not change anything else in this file — the call site (`spec = buildCreateSpec(body);` inside the create route) stays exactly as-is, now resolving to the imported function.

- [ ] **Step 2: Run the full suite to confirm zero behavior change**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail — every existing `routes/instances.js`/create-related test must pass completely unchanged, since this is a pure extraction with identical logic.

- [ ] **Step 3: Commit**

```bash
git add incus-control/lib/createInstanceSpec.js incus-control/routes/instances.js
git commit -m "refactor(incus-control): extract buildCreateSpec into lib/createInstanceSpec.js for reuse by Jarvis's write tool"
```

---

### Task 3: Read-tool execution loop in `POST /api/assistant/chat`

**Files:**
- Modify: `incus-control/routes/assistant.js`
- Modify: `incus-control/server.js`
- Modify: `incus-control/test/_agent.js`
- Modify: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: `parseDirective` (Task 1), `projectInstance` from `../lib/instanceView.js` (unchanged, already shipped).
- Produces: `assistantRoutes({resolveAssistant, buildSnapshot, getServerStore, clientFactory})` — TWO new parameters added to the existing function signature (`getServerStore`, `clientFactory` — the SAME accessors `instanceRoutes(...)` already receives in `server.js`, not new ones). The chat route's behavior for a plain-text reply (no directive) is COMPLETELY UNCHANGED. When a `type:'read'` directive is found, the route:
  1. Resolves the named server via `(await getServerStore().list()).find(s => s.name === directive.server)` — if not found, the "tool result" injected back is a clearly-labeled error string (`[Tool result] error: unknown server "X"`), not a route-level failure.
  2. Executes the read: `list_instances` → `await clientFactory(server).listInstances()` mapped through `projectInstance(i, server.name)`; `get_instance` → `await clientFactory(server).getInstance(directive.instance)` mapped through `projectInstance(inst, server.name)` (a lookup failure, e.g. unknown instance name or unreachable server, is caught and becomes an error-labeled tool result exactly like the unknown-server case — never an uncaught rejection).
  3. Appends TWO messages to a LOCAL, request-scoped copy of the message array (never the array returned to the client — see Global Constraints refinement 4): the assistant's directive-bearing reply is NOT appended (only `visibleText` from `parseDirective` matters, and even that is discarded mid-loop, since it's not the final answer); instead append `{role:'assistant', content: <the ORIGINAL full reply text with the fence intact, so the model can see what it "said">}` then `{role:'user', content: '[Tool result] ' + JSON.stringify(toolResultOrError)}`.
  4. Calls `chat({messages: <the extended local array>, system})` again. Repeats from step 1 if the NEW reply also contains a (valid) read directive, up to **3 total read-tool round-trips** for one incoming user turn. If the cap is hit while a reply STILL contains a directive, stop looping, use that reply's `visibleText` as the final answer, and append a fixed note: `' (Note: I stopped checking more details to keep this response fast — ask again if you need more.)'`.
  5. A `type:'write'` directive found at ANY point during this loop is NOT executed here — Task 4 adds that handling; for THIS task, treat a write directive exactly like "no directive" (use its `visibleText` as the final answer) — Task 4 will change this specific branch.
  6. The FINAL reply's `visibleText` (from whichever iteration ended the loop) is what's returned as `{reply, trimmed}` — unchanged response shape for this task (Task 4 adds the `pendingAction` field).
- `server.js`: `assistantRoutes(...)`'s registration (currently `app.use(assistantRoutes({ resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot }));`) gains the two new arguments: `app.use(assistantRoutes({ resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot, getServerStore, clientFactory: resolvedClientFactory }));` — both `getServerStore`/`resolvedClientFactory` already exist as locals in this file (verified — used identically by `instanceRoutes(...)`'s own registration), no new construction needed.
- `test/_agent.js`: NO changes needed for this task — `makeApp` already accepts `clientFactory` (verified, one of the oldest options in this file) and `createApp` already builds `getServerStore` internally from `serversPath`. **`makeApp` has NO `servers` option** (verified by direct read — it only exposes `serversPath` and pre-seeds a `admin`/`pw` user; it does NOT pre-populate the server registry). The established, verified pattern this codebase's own tests already use (`test/instances-api.test.js`, `test/overview-api.test.js`) is: get a logged-in admin agent, then `await admin.post('/api/servers').send({ name, apiUrl, fingerprint })` to register a server through the real route before exercising anything that needs one. Every test below that needs a server uses this exact pattern, not a `servers:` option.
- `test/assistant-api.test.js`: ADD new tests only, exactly as the read-tool interface above describes.

- [ ] **Step 1: Add the read-tool tests first**

Read `incus-control/test/assistant-api.test.js`'s current imports/helpers AND `incus-control/test/instances-api.test.js`'s pattern for registering a fake server + injecting a fake `clientFactory` into `makeApp(...)` (to match established conventions exactly) before writing these. Append:

```js
test('POST /api/assistant/chat executes a list_instances read directive and loops the result back into a follow-up chat() call', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```';
      return 'You have 1 running instance: myapp.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'myapp', status: 'Running', type: 'container' }] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what is running on tardis-lab?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'You have 1 running instance: myapp.');
  assert.equal(chatCalls.length, 2);
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]') && m.content.includes('myapp')), true);
});

test('POST /api/assistant/chat never returns the intermediate tool-loop messages to the client — only the final reply', async () => {
  let calls = 0;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => {
      calls += 1;
      return calls === 1
        ? '```jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```'
        : 'Final answer.';
    },
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ listInstances: async () => [] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'q' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Final answer.');
  assert.equal('messages' in res.body, false);
});

test('POST /api/assistant/chat treats a directive naming an unknown server as a tool error, not a route failure', async () => {
  let secondCallMessages = null;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      if (!secondCallMessages) { secondCallMessages = 'pending'; return '```jarvis-action\n{"type":"read","tool":"list_instances","server":"does-not-exist"}\n```'; }
      secondCallMessages = args.messages;
      return 'I could not find that server.';
    },
  });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'q' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I could not find that server.');
  assert.equal(secondCallMessages.some((m) => m.content.includes('unknown server')), true);
});

test('POST /api/assistant/chat caps read-tool round-trips at 3 and returns the last visible text with a note', async () => {
  let calls = 0;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => { calls += 1; return `still checking\n\`\`\`jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n\`\`\``; },
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ listInstances: async () => [] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'q' }] });
  assert.equal(res.status, 200);
  assert.equal(calls, 3);
  assert.match(res.body.reply, /still checking/);
  assert.match(res.body.reply, /stopped checking more details/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — the read-tool loop doesn't exist yet; a directive-bearing reply is currently returned as-is (raw fence and all).

- [ ] **Step 3: Implement**

In `incus-control/routes/assistant.js`: import `parseDirective` from `../lib/assistantDirective.js` and `projectInstance` from `../lib/instanceView.js`. Extend `JARVIS_PERSONA` with directive-format instructions (append to the existing string, don't replace it — keep the existing read-only/never-claim-actions language intact, since write directives still require this framing):

```js
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; or {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>","profiles":["..."]}} to PROPOSE creating an instance — a write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one.';
```

Change `assistantRoutes({ resolveAssistant, buildSnapshot })` to `assistantRoutes({ resolveAssistant, buildSnapshot, getServerStore, clientFactory })`. Add these helpers inside `assistantRoutes(...)` (module scope is also fine — no per-request state needed):

```js
const MAX_READ_ROUNDTRIPS = 3;

async function executeReadTool(directive, { getServerStore, clientFactory }) {
  const servers = await getServerStore().list();
  const server = servers.find((s) => s.name === directive.server);
  if (!server) return { error: `unknown server "${directive.server}"` };
  try {
    const client = await clientFactory(server);
    if (directive.tool === 'list_instances') {
      const list = await client.listInstances();
      return (Array.isArray(list) ? list : []).map((i) => projectInstance(i, server.name));
    }
    const inst = await client.getInstance(directive.instance);
    return projectInstance(inst, server.name);
  } catch (e) {
    return { error: e.expose ? e.message : 'unable to reach that server' };
  }
}
```

Replace the chat route's body from `const reply = await assistant.chat({ messages: bounded, system });\n    res.json({ reply, trimmed });` to:

```js
    let loopMessages = bounded;
    let finalVisibleText = '';
    for (let i = 0; i < MAX_READ_ROUNDTRIPS; i += 1) {
      const rawReply = await assistant.chat({ messages: loopMessages, system });
      const { directive, visibleText } = parseDirective(rawReply);
      if (!directive || directive.type !== 'read') {
        finalVisibleText = visibleText;
        break;
      }
      const toolResult = await executeReadTool(directive, { getServerStore, clientFactory });
      loopMessages = [
        ...loopMessages,
        { role: 'assistant', content: rawReply },
        { role: 'user', content: `[Tool result] ${JSON.stringify(toolResult)}` },
      ];
      if (i === MAX_READ_ROUNDTRIPS - 1) {
        finalVisibleText = `${visibleText} (Note: I stopped checking more details to keep this response fast — ask again if you need more.)`.trim();
      }
    }
    res.json({ reply: finalVisibleText, trimmed });
```

(This last-iteration branch means: on the 3rd call, if it STILL returns a directive, we don't loop a 4th time — we use ITS `visibleText` plus the note. If any iteration returns a non-read reply — including `null` or a `write` directive, per this task's scope — the loop breaks immediately with that reply's `visibleText`, which is the desired "treat write like plain text for now" behavior Task 4 will change.)

In `incus-control/server.js`: update the `assistantRoutes(...)` registration line to add `getServerStore, clientFactory: resolvedClientFactory` (both already exist as locals — verify their exact names by re-reading the file, do not assume line numbers).

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS (all tests, including the 4 new ones).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/assistant.js incus-control/server.js incus-control/test/assistant-api.test.js
git commit -m "feat(incus-control): Jarvis read-tool loop (list_instances, get_instance) with a 3-round-trip cap"
```

---

### Task 4: Write-tool proposal + pending-action approval/rejection

**Files:**
- Modify: `incus-control/routes/assistant.js`
- Modify: `incus-control/server.js`
- Modify: `incus-control/test/_agent.js`
- Modify: `incus-control/test/assistant-api.test.js`
- Modify: `incus-control/lib/auditLog.js`
- Modify: `incus-control/test/auditLog.test.js` (or wherever this file's own existing unit tests live — check the actual filename first, this codebase has an existing test suite for `classifyAudit`/`isAuditable` per the memory of this app's own audit-history feature)

**Interfaces:**
- Consumes: `buildCreateSpec` (Task 2), `createTicketStore` from `../lib/wsTickets.js` (unchanged, already shipped), `isValidInstanceName` from `../lib/validate.js` (unchanged, already shipped), `requireRole` from `../auth/auth.js` (unchanged, already shipped).
- **Audit classification gap, found while grounding this plan (verified by reading `lib/auditLog.js` directly): `classifyAudit(method, path)` is a pure PATH-PATTERN matcher — it has no access to the request body, so it cannot know a Jarvis-approved action's `serverId`/instance name from the URL alone (`POST /api/assistant/actions/:id/approve` carries only an opaque ticket id). Without a new rule, this route falls through to the generic `{type:'api', action:'POST /api/assistant/actions/<id>/approve'}` fallback — still recorded (auditable, since `isAuditable` matches any mutating `/api/*` path), but not semantically classified as an instance-creation event the way a direct create is (`type:'instance', action:'instance.create', serverId`).** Since "action audit trail" is explicitly named in `PRODUCT_VISION.md`'s Milestone 6 scope, this task adds ONE new rule to `lib/auditLog.js`'s `RULES` array (approve only — reject doesn't create anything, the generic `type:'api'` fallback is adequate for it): `{ re: /^\/api\/assistant\/actions\/([^/]+)\/approve$/, type: 'instance', action: () => 'instance.create.viaJarvis', resource: (x) => x[1] }` — `resource` is the ticket id (not a server id, since that's genuinely unavailable to a pure path classifier); this is enough to distinguish "an instance was created via an approved Jarvis proposal" from an ordinary API-fallback entry in the Audit center, which is the property that matters for this phase.
- Produces:
  - A new pure function `describeCreateAction(spec)` (small helper in `routes/assistant.js` or a tiny new `lib/assistantActionDescription.js` — implementer's choice, keep it pure/testable either way) → e.g. `Create ${spec.type === 'virtual-machine' ? 'virtual machine' : 'container'} "${spec.name}" on ${serverName} using ${spec.image || spec.imageFingerprint}${spec.profiles ? ` with profile(s) ${spec.profiles.join(', ')}` : ''}` — the SERVER-GENERATED description shown on the approval card (see Global Constraints refinement 5).
  - `assistantRoutes({..., getPendingActionTickets})` — ONE more new parameter: an accessor returning the ticket store instance (`() => pendingActionTickets`, mirroring `getServerStore`/every other accessor in this file).
  - Inside the chat route's loop (Task 3's code): the branch that currently treats a non-read directive as "final answer" is refined — when `directive.type === 'write'` (and `directive.tool === 'create_instance'`, the only write tool in Phase 1): resolve the named server (404-equivalent same as the read path — unknown server ⇒ a synthetic error result fed back for one more loop iteration, reusing the SAME loop mechanics, not a separate code path) → validate `directive.spec.name` via `isValidInstanceName` (invalid ⇒ same synthetic-error-and-continue pattern) → build the real spec via `buildCreateSpec({name: spec.name, type: spec.type, image: spec.image, imageFingerprint: spec.imageFingerprint, profiles: spec.profiles, cpu: spec.cpu, memory: spec.memory})` → issue a ticket `getPendingActionTickets().issue({userId: req.session.userId, serverId: server.id, spec: incusSpec, description: describeCreateAction({...directive.spec, serverName: server.name})})` (TTL 5 minutes, per the spec) → the chat route's JSON response becomes `{reply: visibleText, trimmed, pendingAction: {id, description}}` (no other loop iteration — a write directive always ends the loop immediately, valid or invalid, since proposing something is inherently a terminal step for this turn, unlike a read which naturally continues the conversation).
  - New route `POST /api/assistant/actions/:id/approve`, gated by `requireRole('operator')` middleware (same as the direct create route): `consume(id)` → `404 {error:'this proposal has expired or was already resolved'}` if `null` → `403 {error:'forbidden'}` (constructed the same way `requireRole`'s own middleware would, for consistency — a plain `res.status(403).json({error:'forbidden'})`) if `data.userId !== req.session.userId` → resolve the server by `data.serverId` via `getServerStore().get(...)` (404 if somehow gone) → `await clientFactory(server).createInstance(data.spec)` → `res.status(201).json({ok:true, name:data.spec.name})`. Any failure from `createInstance` itself propagates as a normal thrown error (existing `asyncHandler`/error-middleware convention — no special handling needed, matches how the direct create route already behaves).
  - New route `POST /api/assistant/actions/:id/reject`, any authenticated role (no `requireRole` middleware — matching the spec's "rejecting doesn't need operator privileges"): `consume(id)` → `404` if `null` → `403` if `data.userId !== req.session.userId` (session ownership still applies — you can't reject someone else's proposal either) → `res.json({ok:true})`.
- `server.js`: construct `const pendingActionTickets = createTicketStore({ ttlMs: 5 * 60 * 1000 });` (import `createTicketStore` from `./lib/wsTickets.js` — check whether it's already imported for the console/log-follow tickets; if so, this is a SECOND, separate instance, not a shared one — pending actions and WS tickets are different data with different lifetimes, do not reuse the same Map). Add `getPendingActionTickets: () => pendingActionTickets` to the `assistantRoutes(...)` registration.

- [ ] **Step 1: Add the write-tool and approval/rejection tests first**

Read `routes/instances.js`'s create route once more to confirm the exact `createInstance(spec)` call shape used by the fake `clientFactory` in these tests (no `target` argument needed — Phase 1 omits cluster targeting). Append to `test/assistant-api.test.js`:

```js
test('POST /api/assistant/chat proposes a create_instance write directive as a pendingAction instead of executing it', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can set that up.\n```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a container' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I can set that up.');
  assert.equal(typeof res.body.pendingAction.id, 'string');
  assert.match(res.body.pendingAction.description, /myapp/);
  assert.equal(createCalls.length, 0); // nothing executed yet
});

test('POST /api/assistant/actions/:id/approve requires operator role', async () => {
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i"}}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async () => ({}) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory, users: [{ username: 'viewer1', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const proposeRes = await admin.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create' }] });
  const id = proposeRes.body.pendingAction.id;
  const viewer = await loggedInAgent(app, 'pw', 'viewer1');
  const res = await viewer.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(res.status, 403);
});

test('POST /api/assistant/actions/:id/approve requires the SAME session that proposed it', async () => {
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i"}}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async () => ({}) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory, users: [{ username: 'admin2', role: 'admin' }] });
  const proposer = await loggedInAgent(app);
  await proposer.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const proposeRes = await proposer.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create' }] });
  const id = proposeRes.body.pendingAction.id;
  const otherAdmin = await loggedInAgent(app, 'pw', 'admin2');
  const res = await otherAdmin.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(res.status, 403);
});

test('POST /api/assistant/actions/:id/approve executes the exact spec Jarvis proposed, via the SAME createInstance the direct API uses, then a second approve on the same id 404s', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12"}}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const proposeRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create' }] });
  const id = proposeRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].name, 'myapp');
  assert.equal(createCalls[0].source.alias, 'images:debian/12');
  const secondApprove = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(secondApprove.status, 404);
});

test('POST /api/assistant/actions/:id/reject discards the proposal without executing it, and does not require operator role', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i"}}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory, users: [{ username: 'viewer2', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const viewer = await loggedInAgent(app, 'pw', 'viewer2');
  const proposeRes = await viewer.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create' }] });
  const id = proposeRes.body.pendingAction.id;
  const rejectRes = await viewer.post(`/api/assistant/actions/${id}/reject`);
  assert.equal(rejectRes.status, 200);
  assert.equal(createCalls.length, 0);
  const approveAttempt = await viewer.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveAttempt.status, 404); // already consumed by reject
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — no `pendingAction` in chat responses yet, `/api/assistant/actions/:id/approve|reject` routes don't exist yet.

- [ ] **Step 3: Implement**

In `incus-control/routes/assistant.js`: import `createTicketStore` is NOT needed here (the store instance is injected via `getPendingActionTickets`, constructed once in `server.js`); import `buildCreateSpec` from `../lib/createInstanceSpec.js` and `isValidInstanceName` from `../lib/validate.js`. Add `describeCreateAction(spec, serverName)`:

```js
function describeCreateAction(spec, serverName) {
  const kind = spec.type === 'virtual-machine' ? 'virtual machine' : 'container';
  const image = spec.image || spec.imageFingerprint;
  const profilesNote = spec.profiles && spec.profiles.length ? ` with profile(s) ${spec.profiles.join(', ')}` : '';
  return `Create ${kind} "${spec.name}" on ${serverName} using ${image}${profilesNote}`;
}
```

Change `assistantRoutes({ resolveAssistant, buildSnapshot, getServerStore, clientFactory })` to also accept `getPendingActionTickets`. Update `JARVIS_ACTION_INSTRUCTIONS` (Task 3's string) — it already describes the write directive shape, no change needed there. Inside the chat route's loop, replace the branch `if (!directive || directive.type !== 'read') { finalVisibleText = visibleText; break; }` with:

```js
      if (!directive) { finalVisibleText = visibleText; break; }
      if (directive.type === 'write') {
        const servers = await getServerStore().list();
        const server = servers.find((s) => s.name === directive.server);
        if (!server) {
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: `unknown server "${directive.server}"` })}` }];
          continue;
        }
        if (!isValidInstanceName(directive.spec.name)) {
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: 'invalid instance name' })}` }];
          continue;
        }
        const incusSpec = buildCreateSpec(directive.spec);
        const description = describeCreateAction(directive.spec, server.name);
        const id = getPendingActionTickets().issue({ userId: req.session.userId, serverId: server.id, spec: incusSpec, description });
        return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
      }
      if (directive.type !== 'read') { finalVisibleText = visibleText; break; }
```

(Note the `return` inside the write branch — a proposal always ends the whole handler immediately with the special response shape, bypassing the loop's normal exit path entirely; this is deliberate, per the Interfaces section above.)

Add the two new routes at the end of `assistantRoutes(...)`, before `return router;`:

```js
  router.post('/api/assistant/actions/:id/approve', requireRole('operator'), asyncHandler(async (req, res) => {
    const data = getPendingActionTickets().consume(req.params.id);
    if (!data) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    if (data.userId !== req.session.userId) return res.status(403).json({ error: 'forbidden' });
    const server = await getServerStore().get(data.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    await client.createInstance(data.spec);
    res.status(201).json({ ok: true, name: data.spec.name });
  }));

  router.post('/api/assistant/actions/:id/reject', asyncHandler(async (req, res) => {
    const data = getPendingActionTickets().consume(req.params.id);
    if (!data) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    if (data.userId !== req.session.userId) return res.status(403).json({ error: 'forbidden' });
    res.json({ ok: true });
  }));
```

Add `import { requireRole } from '../auth/auth.js';` to this file's imports if not already present (check first — `routes/instances.js` imports it, `routes/assistant.js` currently does not).

In `incus-control/server.js`: import `createTicketStore` from `./lib/wsTickets.js` (check if already imported under a different local name for the console/WS tickets — if so, import a SECOND time is fine in JS as long as the local binding name differs, e.g. keep the existing import and just use `createTicketStore` again for a new instance) — construct `const pendingActionTickets = createTicketStore({ ttlMs: 5 * 60 * 1000 });` near the other per-feature store constructions, and add `getPendingActionTickets: () => pendingActionTickets` to the `assistantRoutes(...)` registration call.

- [ ] **Step 4: Add the audit classification rule**

First, find this codebase's existing test file for `lib/auditLog.js` (grep the repo for `classifyAudit` in `test/` to find its exact name — the Milestone-3 audit feature shipped with unit tests for this file). Add ONE new test there:

```js
test('classifyAudit recognizes an approved Jarvis action as an instance-create event', () => {
  const result = classifyAudit('POST', '/api/assistant/actions/abc123/approve');
  assert.equal(result.type, 'instance');
  assert.equal(result.action, 'instance.create.viaJarvis');
  assert.equal(result.resource, 'abc123');
});
```

Run it to confirm it fails (`node --test <that file>`), then add the new rule to `lib/auditLog.js`'s `RULES` array (append near the other `instance`-typed rules, before the fallback):

```js
  { re: /^\/api\/assistant\/actions\/([^/]+)\/approve$/, type: 'instance', action: () => 'instance.create.viaJarvis', resource: (x) => x[1] },
```

Re-run to confirm it passes.

- [ ] **Step 5: Run to verify everything passes**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS (all tests, including the 5 new ones).

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
git add incus-control/routes/assistant.js incus-control/server.js incus-control/lib/auditLog.js incus-control/test/assistant-api.test.js
git add -u  # picks up the modified audit test file wherever it actually lives
git commit -m "feat(incus-control): Jarvis create_instance write proposal + approve/reject routes + audit classification"
```

---

### Task 5: Action-card UI (Approve/Reject) in the chat panel

**Files:**
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/jarvis-actions-ui.test.js`

**Interfaces:**
- Consumes: `POST /api/assistant/chat`'s now-possible `pendingAction: {id, description}` field (Task 4); `POST /api/assistant/actions/:id/approve` / `.../reject` (Task 4); the existing `api(method, path, body)` helper, `escapeHtml`, `jarvisMessages` array, `renderJarvisMessages()` (all already in `public/app.js`, verified in the prior Jarvis Chat plan's grounding — re-confirm exact current line numbers before editing, this file has grown since).

- [ ] **Step 1: Extend the message model and renderer**

Read the CURRENT `public/app.js` around `jarvisMessages`/`renderJarvisMessages`/the `#jarvis-form` submit handler in full before editing (it has changed since the Jarvis Chat plan — this task's own prior commit in this same plan run, Task 3/4's backend work, does not touch this file, but re-verify line numbers regardless). A `jarvisMessages` entry gains an OPTIONAL `pendingAction` field alongside `role`/`content` when the assistant's turn included one: `{ role: 'assistant', content: <reply>, pendingAction: { id, description, resolved: null | 'approved' | 'rejected' | 'expired' } }` (the CLIENT adds `resolved: null` when first receiving a `pendingAction` from the server — the server's response itself only ever sends `{id, description}`, resolution state is purely client-side UI bookkeeping updated after an approve/reject call completes).

Update `renderJarvisMessages()` so a message with a `pendingAction` renders an action-card block IN ADDITION TO its normal text bubble (if `content` is non-empty) — the card itself:

```js
function renderJarvisActionCard(m) {
  const pa = m.pendingAction;
  if (!pa) return '';
  if (pa.resolved === 'approved') return `<div class="jarvis-action-card jarvis-action-resolved">✓ ${escapeHtml(pa.description)} — created.</div>`;
  if (pa.resolved === 'rejected') return `<div class="jarvis-action-card jarvis-action-resolved">Declined: ${escapeHtml(pa.description)}</div>`;
  if (pa.resolved === 'expired') return `<div class="jarvis-action-card jarvis-action-resolved">This proposal expired: ${escapeHtml(pa.description)}</div>`;
  if (pa.resolved && pa.resolved.startsWith('error:')) return `<div class="jarvis-action-card jarvis-action-resolved">Failed: ${escapeHtml(pa.description)} (${escapeHtml(pa.resolved.slice(6))})</div>`;
  return `<div class="jarvis-action-card"><p>${escapeHtml(pa.description)}</p><div class="jarvis-action-buttons"><button class="primary" type="button" data-action-approve="${escapeHtml(pa.id)}">Approve</button><button class="ghost" type="button" data-action-reject="${escapeHtml(pa.id)}">Reject</button></div></div>`;
}
```

Update the existing message-rendering `.map(...)` inside `renderJarvisMessages()` so each message renders its text bubble (unchanged, existing logic — skip rendering an EMPTY text bubble when `content` is `''`, since a pure-directive reply has no prose) followed by `renderJarvisActionCard(m)`'s output for that message, if any.

- [ ] **Step 2: Wire Approve/Reject clicks and the `pendingAction` field on receiving a chat response**

In the existing `#jarvis-form` submit handler, where `jarvisMessages.push({ role: 'assistant', content: res.reply })` currently happens, change it to include `pendingAction` when present:

```js
    const assistantMsg = { role: 'assistant', content: res.reply };
    if (res.pendingAction) assistantMsg.pendingAction = { ...res.pendingAction, resolved: null };
    jarvisMessages.push(assistantMsg);
```

Add a delegated click handler for the action buttons (delegated on `#jarvis-messages` since cards are re-rendered on every `renderJarvisMessages()` call, so per-button listeners would leak/duplicate):

```js
$('#jarvis-messages')?.addEventListener('click', async (e) => {
  const approveId = e.target?.dataset?.actionApprove;
  const rejectId = e.target?.dataset?.actionReject;
  const id = approveId || rejectId;
  if (!id) return;
  const msg = jarvisMessages.find((m) => m.pendingAction && m.pendingAction.id === id);
  if (!msg) return;
  try {
    if (approveId) { await api('POST', `/api/assistant/actions/${id}/approve`); msg.pendingAction.resolved = 'approved'; }
    else { await api('POST', `/api/assistant/actions/${id}/reject`); msg.pendingAction.resolved = 'rejected'; }
  } catch (err) {
    msg.pendingAction.resolved = /expired|already resolved/i.test(err.message) ? 'expired' : `error:${err.message}`;
  }
  renderJarvisMessages();
});
```

- [ ] **Step 3: Add minimal CSS for the action card**

Check `incus-control/public/styles.css` for the `.jarvis-msg`/`.jarvis-panel` rules already added by the earlier Jarvis Chat plan (confirm exact current selectors first) and add alongside them, reusing the SAME CSS custom properties already confirmed to exist (`--panel2`, `--edge`, `--primary`, `--muted`) — do not invent new variables:

```css
.jarvis-action-card{background:var(--panel2);border:1px solid var(--edge);border-radius:10px;padding:10px 12px;margin-top:4px;max-width:88%}
.jarvis-action-buttons{display:flex;gap:8px;margin-top:8px}
.jarvis-action-resolved{color:var(--muted);font-size:13px}
```

- [ ] **Step 4: Write the UI string-assertion test**

```js
// incus-control/test/jarvis-actions-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('renderJarvisActionCard renders Approve/Reject buttons with the proposal id in data attributes', () => {
  assert.match(js, /function renderJarvisActionCard/);
  assert.match(js, /data-action-approve="\$\{escapeHtml\(pa\.id\)\}"/);
  assert.match(js, /data-action-reject="\$\{escapeHtml\(pa\.id\)\}"/);
});

test('approve/reject clicks are wired via delegation on #jarvis-messages, not per-button listeners', () => {
  assert.match(js, /jarvis-messages['"]\)\?\.addEventListener\('click'/);
});

test('approving calls POST /api/assistant/actions/:id/approve and rejecting calls the reject route', () => {
  assert.match(js, /api\('POST', `\/api\/assistant\/actions\/\$\{id\}\/approve`\)/);
  assert.match(js, /api\('POST', `\/api\/assistant\/actions\/\$\{id\}\/reject`\)/);
});

test('the action card CSS exists and reuses established custom properties, not invented ones', () => {
  assert.match(css, /\.jarvis-action-card\{/);
  assert.match(css, /var\(--panel2\)/);
});
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd incus-control && node --test test/jarvis-actions-ui.test.js`
Expected: PASS (4 tests)

Then: `node --check public/app.js`.

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/app.js incus-control/public/styles.css incus-control/test/jarvis-actions-ui.test.js
git commit -m "feat(incus-control): action-card UI for Jarvis's create_instance proposals (Approve/Reject)"
```

---

### Task 6: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag (the number after whatever is currently live — `:v67` as of Jarvis Chat), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (create → use → delete, never the user's own credentials), through the real HTTP API — the live deployment already has a real provider configured, so this exercises the real thing end-to-end:
1. `POST /api/assistant/chat` asking "list the instances on <a real registered server name>" → confirm the reply contains real instance names/status (proving the read-tool loop genuinely executed against Incus, not just echoed the snapshot).
2. `POST /api/assistant/chat` asking Jarvis to propose creating a small test container (a real, cheap image) → confirm the response includes a `pendingAction` with a sensible `description`.
3. `POST /api/assistant/actions/:id/approve` with the throwaway admin's own session (admin role satisfies operator) → confirm `201` and that the instance actually exists afterward (`GET /api/servers/:serverId/instances` or the Incus side directly) — then **delete the test instance** immediately after confirming, to avoid leaving throwaway infrastructure behind (this is a REAL create against REAL Incus — clean up exactly as carefully as the throwaway admin user itself).
4. Confirm the Audit center shows an `instance.create.viaJarvis` entry under the throwaway admin's username (Task 4's new classification rule) — proving it flowed through the existing audit middleware, correctly distinguished from an ordinary API call.
5. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis Actions Phase 1 shipped on `:vNN` — Jarvis can now list/inspect instances on demand (read tools, execute automatically, looped back into the conversation) and propose creating a container/VM (write tool, always preview + approve, reusing the exact same spec-validation the direct Create dialog uses). Note the deliberately deferred scope for a future phase: start/stop/restart/delete, snapshots, network/storage/profile management, and any other read tool beyond list/get instance. Note the pending-action tickets are in-memory (`lib/wsTickets.js`'s `createTicketStore`, 5-minute TTL) — a pod restart drops any outstanding un-approved proposal, which is the correct/safe behavior (nothing was executed yet).
