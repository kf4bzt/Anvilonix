# Jarvis Confidence/Updates/Backups Read Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Jarvis chat three new read-only tools — `get_confidence`, `get_updates`, `get_backups` — so it can answer questions its existing tool set cannot (confidence factor breakdowns, update/image-freshness status, backup history/schedule), by reusing exactly the computation the app's existing routes already do. No new routes, no frontend changes.

**Architecture:** `routes/assistant.js`'s `executeReadTool` dispatcher gains three new `if (directive.tool === ...)` branches, each calling an existing, already-tested function (`evaluateServerConfidence` from `lib/overview.js`, `getUpdatesStore().snapshot()`, `client.listBackups`/`normalizeBackup`/`getBackupStore().getSchedule`) — no new business logic is written, only new dispatch and shape-narrowing. Two new dependencies (`getUpdatesStore`, `getBackupStore`) are threaded through `assistantRoutes(...)`'s signature and `server.js`'s call site, mirroring the existing `fetchRemoteImages` threading pattern exactly. The `JARVIS_ACTION_INSTRUCTIONS` prompt string gains three more tool descriptions in the same prose style as its existing entries.

**Tech Stack:** Node.js/Express (ESM, no build step); `node --test` for all automated tests (integration-style, through `POST /api/assistant/chat`, matching the existing read-tool test conventions in `test/assistant-api.test.js`).

## Global Constraints

- No new routes — `POST /api/assistant/explain` and every existing route are unchanged. `POST /api/assistant/chat`'s directive-dispatch mechanism is extended, not altered.
- All three new tools execute immediately (no human approval) — they are read-only, matching every existing Jarvis read tool.
- Reuse existing computation verbatim — `evaluateServerConfidence`, `getUpdatesStore().snapshot()`, `normalizeBackup`, `getBackupStore().getSchedule` are called exactly as their existing route handlers already call them, never reimplemented.
- `get_confidence` and `get_updates` are server-scoped (`{server}` only); `get_backups` is server+instance-scoped (`{server, instance}`), matching `list_snapshots`'s existing shape.
- No new dependencies, no build step.

---

### Task 1: Three new read tools + prompt update

**Files:**
- Modify: `routes/assistant.js` (`executeReadTool`, `assistantRoutes`, `JARVIS_ACTION_INSTRUCTIONS`, imports)
- Modify: `server.js` (the `assistantRoutes(...)` call site)
- Test: `test/assistant-api.test.js`

**Interfaces:**
- Produces: `executeReadTool` now handles `directive.tool` values `'get_confidence'`, `'get_updates'`, `'get_backups'` — no new exported functions, this is purely additive dispatch inside the existing function.
- Consumes: `evaluateServerConfidence(client, serverName, guestUpdatesByInstance)` from `lib/overview.js` (existing, returns `{infrastructure, workloads, host, instances}` — only `infrastructure`/`workloads` are kept, matching `routes/confidence.js`'s own destructure). `normalizeBackup(b)` from `lib/backup.js` (existing). `getUpdatesStore().snapshot()` → `{latestIncusVersion, daemon, images, guestUpdates}` (existing, each keyed by server id). `getBackupStore().getSchedule(serverId, instance)` → schedule object or `null` (existing).

- [ ] **Step 1: Write the three failing tests**

Add to `test/assistant-api.test.js`, near the existing `search_remote_images`/`list_cluster_members` read-directive tests (same file, same style):

```javascript
test('POST /api/assistant/chat executes a get_confidence read directive, returning infrastructure + per-workload confidence', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"get_confidence","server":"tardis-lab"}\n```';
      return 'The workload "web" has a confidence score reflecting its current state.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'web', status: 'Running' }],
    getResources: async () => ({}),
    listStoragePools: async () => [],
    listSnapshots: async () => [],
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'why does web have a low confidence score on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"web"/);
  assert.match(toolResultMessage.content, /infrastructure/);
});

test('POST /api/assistant/chat executes a get_updates read directive, scoped to the requested server only', async () => {
  const { createUpdatesStore } = await import('../lib/updatesStore.js');
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"get_updates","server":"tardis-lab"}\n```';
      return 'tardis-lab is running an outdated Incus version.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({});
  const { app, dir } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const serverId = (await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' })).body.id;
  const otherId = 'some-other-server-id';
  const updatesStore = createUpdatesStore(`${dir}/updates.json`);
  await updatesStore.saveDaemonScan({ [serverId]: { version: '7.0.1', outdated: true, mismatched: false }, [otherId]: { version: '7.3.0', outdated: false, mismatched: false } });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'is tardis-lab up to date?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"outdated":true/);
  assert.doesNotMatch(toolResultMessage.content, /7\.3\.0/);
});

test('POST /api/assistant/chat executes a get_backups read directive, combining backup list and schedule', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"get_backups","server":"tardis-lab","instance":"web"}\n```';
      return 'web has one backup and a daily schedule.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listBackups: async () => [{ name: 'backup-1', created_at: '2026-08-01T00:00:00Z', expires_at: '', instance_only: false, optimized_storage: false }],
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const serverId = (await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' })).body.id;
  const admin = agent;
  await admin.put(`/api/servers/${serverId}/instances/web/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, minute: 0, keepLast: 5 });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what backups exist for web on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /backup-1/);
  assert.match(toolResultMessage.content, /daily/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — the model's `get_confidence`/`get_updates`/`get_backups` directives currently fall through to the default `list_instances`/`get_instance` behavior at the bottom of `executeReadTool` (since no `if` branch matches them yet and `directive.instance` is unset for the server-scoped ones), so the tool-result content won't match the assertions above.

- [ ] **Step 3: Add imports**

In `routes/assistant.js`, add to the existing import block (alongside `import { assembleStoragePools } from '../lib/assembleStoragePools.js';`):

```javascript
import { evaluateServerConfidence } from '../lib/overview.js';
import { normalizeBackup } from '../lib/backup.js';
```

- [ ] **Step 4: Extend `executeReadTool`'s signature and add the three branches**

Change the function signature (search for `async function executeReadTool`):

```javascript
async function executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages, getUpdatesStore, getBackupStore }) {
```

Then, inside the function, immediately after the existing `list_profiles` branch —

```javascript
    if (directive.tool === 'list_profiles') {
      const profs = await client.listProfiles();
      return (Array.isArray(profs) ? profs : []).map(normalizeProfile);
    }
```

— insert three new branches before the trailing comment/`listInstances()` fallthrough:

```javascript
    if (directive.tool === 'get_confidence') {
      const guestUpdatesByInstance = (await getUpdatesStore().snapshot()).guestUpdates[server.id] || {};
      const { infrastructure, workloads } = await evaluateServerConfidence(client, server.name, guestUpdatesByInstance);
      return { infrastructure, workloads };
    }
    if (directive.tool === 'get_updates') {
      const snap = await getUpdatesStore().snapshot();
      return {
        daemon: snap.daemon[server.id] ?? null,
        images: snap.images[server.id] ?? {},
        guestUpdates: snap.guestUpdates[server.id] ?? {},
      };
    }
    if (directive.tool === 'get_backups') {
      const [rawBackups, schedule] = await Promise.all([
        client.listBackups(directive.instance).catch(() => []),
        getBackupStore().getSchedule(server.id, directive.instance),
      ]);
      return { backups: (Array.isArray(rawBackups) ? rawBackups : []).map(normalizeBackup), schedule };
    }
```

- [ ] **Step 5: Extend `assistantRoutes`'s signature and the `executeReadTool` call site**

Change (search for `export function assistantRoutes`):

```javascript
export function assistantRoutes({ resolveAssistant, buildSnapshot, getServerStore, clientFactory, getPendingActionTickets, synthesizeSpeech, fetchRemoteImages }) {
```

to:

```javascript
export function assistantRoutes({ resolveAssistant, buildSnapshot, getServerStore, clientFactory, getPendingActionTickets, synthesizeSpeech, fetchRemoteImages, getUpdatesStore, getBackupStore }) {
```

Change the call site (search for `const toolResult = await executeReadTool`):

```javascript
      const toolResult = await executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages });
```

to:

```javascript
      const toolResult = await executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages, getUpdatesStore, getBackupStore });
```

- [ ] **Step 6: Update `JARVIS_ACTION_INSTRUCTIONS`**

In `routes/assistant.js`, inside the `JARVIS_ACTION_INSTRUCTIONS` string (a single long string literal — search for `list a server\'s profiles;`), the text currently reads:

```
...{"type":"read","tool":"list_profiles","server":"<server name>"} to list a server\'s profiles; {"type":"write","tool":"set_instance_profiles",...
```

Insert three new tool descriptions between `to list a server\'s profiles;` and the `{"type":"write","tool":"set_instance_profiles"` that follows it, so the text reads:

```
...to list a server\'s profiles; {"type":"read","tool":"get_confidence","server":"<server name>"} to see a server\'s operational confidence scores and per-workload factor breakdowns (what\'s driving each workload\'s score, e.g. missing backups, host issues); {"type":"read","tool":"get_updates","server":"<server name>"} to see a server\'s update status — its own Incus daemon version/mismatch flags, per-instance image build freshness, and per-instance pending guest OS package updates; {"type":"read","tool":"get_backups","server":"<server name>","instance":"<instance name>"} to see an instance\'s existing backups and its backup schedule; {"type":"write","tool":"set_instance_profiles",...
```

This is a single-line string edit — make the exact substring replacement described above, byte-for-byte, and do not alter anything else in the string. After editing, diff the new sentence fragment against what's written above to confirm it matches exactly (this project has a history of catching a real transcription slip in this exact string this way).

- [ ] **Step 7: Wire the two new dependencies in `server.js`**

In `server.js`, find the `assistantRoutes(...)` call (search for `app.use(assistantRoutes(`):

```javascript
  app.use(assistantRoutes({ resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot, getServerStore, clientFactory: resolvedClientFactory, getPendingActionTickets: () => pendingActionTickets, synthesizeSpeech, fetchRemoteImages: resolvedFetchRemoteImages }));
```

Add `getUpdatesStore: () => updatesStore, getBackupStore: () => backupStore` to the object:

```javascript
  app.use(assistantRoutes({ resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot, getServerStore, clientFactory: resolvedClientFactory, getPendingActionTickets: () => pendingActionTickets, synthesizeSpeech, fetchRemoteImages: resolvedFetchRemoteImages, getUpdatesStore: () => updatesStore, getBackupStore: () => backupStore }));
```

(Both `updatesStore` and `backupStore` already exist as local variables earlier in this same function — confirm this by reading the surrounding code before editing; do not declare new variables.)

- [ ] **Step 8: Run tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS, all tests in the file green, including the three new ones.

- [ ] **Step 9: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 10: Commit**

```bash
cd incus-control && git add routes/assistant.js server.js test/assistant-api.test.js
git commit -m "feat(incus-control): add Jarvis get_confidence/get_updates/get_backups read tools"
```

---

### Task 2: Deploy and verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`'s image tag, push `main`, ArgoCD hard-refresh (`kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite`), poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (create via `lib/userStore.js` through `kubectl exec`; delete when done), through the real Jarvis chat endpoint (`POST /api/assistant/chat`), against the real "Incus Cluster" server:

1. Ask a question that requires `get_confidence` (e.g. "why does [a real workload name] have the confidence score it does?") — confirm the response reflects genuine per-workload factor data, not a generic or hallucinated answer.
2. Ask a question that requires `get_updates` (e.g. "is Incus Cluster running an outdated version?") — confirm it matches the real daemon-version data already confirmed outdated in prior sessions' verification.
3. Ask a question that requires `get_backups` for a real instance — confirm the response matches (or correctly reports the absence of) real backup data for that instance.
4. Confirm none of the three read tools required human approval (they should execute and answer directly, same as every existing read tool).
5. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis `get_confidence`/`get_updates`/`get_backups` read tools shipped on `:vNN` — closes the verified gap where Jarvis's existing inventory-query coverage (instances/snapshots/images/networks/storage/profiles/cluster membership) didn't extend to confidence breakdowns, update/image-freshness status, or backup history, even though the app already computed all three elsewhere. No new routes; reuses `evaluateServerConfidence`/`getUpdatesStore().snapshot()`/`normalizeBackup`+`getBackupStore().getSchedule` verbatim. Two new threaded dependencies (`getUpdatesStore`, `getBackupStore`) follow the `fetchRemoteImages` precedent. No frontend changes — Jarvis's existing chat UI renders the results like any other read tool. Record what the live verification in Step 3 actually found. This closes out the M5 roadmap's "natural-language inventory queries" item (re-scoped, after investigation, to the genuine gap rather than duplicating what Jarvis chat already covered). Remaining M5 item: suggested remediation plans.
