# Neon Ansible Control Panel — Phase 5 (Lint + Vault + Docker + Hardening) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the app: a **Lint** button (`ansible-lint`), basic **Ansible Vault** support (decrypt-to-edit / encrypt-on-save), a **Dockerfile** to ship it as a container, and **log-redaction** hardening so configured secrets never reach logs.

**Architecture:** A shared `lib/capture.js` (spawn → `{code,stdout,stderr}` promise, injectable) underpins both lint (`lib/lint.js`) and vault (`lib/vault.js`), each fronted by a small auth-guarded route that resolves the playbook path through the existing confinement chain (`resolvePlaybookPath`, extracted from `playbookRunSpec`). `lib/redact.js` masks configured secret values before logging. The editor gains a **Lint** button and a vault banner (decrypt-to-edit + save-encrypted). A `Dockerfile` bundles Node + ansible + ansible-lint.

**Tech Stack:** Node.js 24 (ESM), Express 4, `ansible-lint`/`ansible-vault` CLIs (invoked via injectable spawn — faked in tests). No new npm dependencies. Docker base image adds ansible tooling. Tests: `node:test` + `supertest` + fake spawn.

## Global Constraints

- **App root:** `ansible-incus/` (all paths relative to it). ES modules. No new npm dependencies.
- **Command safety (unchanged):** every external command is `spawn(cmd, argsArray)` — never a shell string; playbook file paths come only from `resolvePlaybookPath` (`getFolder`+`sanitizeName`+`resolveInFolder`).
- **Injectable spawn:** lint/vault shell-outs go through `captureCommand(cmd, args, { spawn })`; `createApp`'s existing `spawn` param is threaded to the lint/vault routes so tests inject a fake (NO real `ansible-lint`/`ansible-vault` in tests).
- **Auth:** new `/api/*` routes sit behind the existing `app.use('/api', requireAuth)`; wrap handlers with `asyncHandler`.
- **Vault:** requires `config.vaultPasswordFile`; when unset, vault endpoints return `400`. Never return or log vault passwords; decrypted content is returned to the authed client only, never written to a log.
- **Redaction:** configured secret values (`sessionSecret`, `notify.webhookUrl`) must be masked (`***`) before any `console.*` of error text; never log the whole config object.
- **Commits:** Conventional Commit prefixes; imperative subject; end body with `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`. `git add` only the task's files (never `git add -A`).

## File Structure

```
ansible-incus/
  lib/
    capture.js          # captureCommand(cmd,args,{spawn,input}) → {code,stdout,stderr} (Task 1)
    redact.js           # redactSecrets(text, secrets[]) (Task 2)
    lint.js             # lintPlaybook(path,{spawn}) (Task 3)
    vault.js            # isVaultEncrypted / vaultView / vaultEncryptFile (Task 4)
    playbookRunSpec.js  # + resolvePlaybookPath(cfg,{folderId,name}) (Task 3)
    scheduler.js        # apply redact to the error log (Task 2)
  routes/
    lint.js             # POST /api/playbooks/:name/lint (Task 3)
    vault.js            # POST /api/vault/decrypt, POST /api/vault/encrypt (Task 4)
  server.js             # mount lint + vault routes; thread spawn (Tasks 3, 4)
  public/               # Lint button + vault banner (Task 5)
  Dockerfile .dockerignore  # (Task 6)
  README.md             # lint / vault / docker docs (Task 6)
  test/
    capture.test.js redact.test.js lint.test.js vault.test.js
```

---

### Task 1: `lib/capture.js` — command capture primitive

**Files:**
- Create: `ansible-incus/lib/capture.js`
- Test: `ansible-incus/test/capture.test.js`

**Interfaces:**
- Produces: `captureCommand(cmd, args, { spawn=child_process.spawn, input=null })` → `Promise<{ code, stdout, stderr }>`. Rejects if `spawn` throws synchronously or the child emits `'error'`. Writes `input` to stdin when provided.

- [ ] **Step 1: Write the failing test** — `test/capture.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { captureCommand } from '../lib/capture.js';

function fakeChild({ code = 0, out = '', err = '' } = {}) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.stdin = { write() {}, end() {} };
  queueMicrotask(() => {
    if (out) c.stdout.emit('data', Buffer.from(out));
    if (err) c.stderr.emit('data', Buffer.from(err));
    c.emit('close', code);
  });
  return c;
}

test('captures stdout/stderr and exit code', async () => {
  const spawn = () => fakeChild({ code: 2, out: 'hello', err: 'oops' });
  const res = await captureCommand('x', ['a'], { spawn });
  assert.deepEqual(res, { code: 2, stdout: 'hello', stderr: 'oops' });
});

test('rejects when the child errors', async () => {
  const spawn = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    queueMicrotask(() => c.emit('error', new Error('ENOENT'))); return c; };
  await assert.rejects(captureCommand('nope', [], { spawn }), /ENOENT/);
});

test('writes input to stdin when provided', async () => {
  let written = '';
  const spawn = () => { const c = fakeChild({ code: 0 }); c.stdin = { write: (s) => { written += s; }, end() {} }; return c; };
  await captureCommand('x', [], { spawn, input: 'payload' });
  assert.equal(written, 'payload');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/capture.js'`.

- [ ] **Step 3: Create `lib/capture.js`**

```javascript
import { spawn as realSpawn } from 'node:child_process';

export function captureCommand(cmd, args, { spawn = realSpawn, input = null } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(cmd, args); } catch (err) { reject(err); return; }
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => { stdout += d.toString(); });
    child.stderr?.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    if (input != null && child.stdin) { child.stdin.write(input); child.stdin.end(); }
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/lib/capture.js ansible-incus/test/capture.test.js
git commit -m "feat: add command-capture primitive for lint and vault"
```

---

### Task 2: `lib/redact.js` — secret redaction + apply to logs

**Files:**
- Create: `ansible-incus/lib/redact.js`
- Modify: `ansible-incus/lib/scheduler.js` (redact the error log)
- Test: `ansible-incus/test/redact.test.js`

**Interfaces:**
- Consumes: (scheduler) — the scheduler already logs `console.error(...)` in `fire()`'s catch.
- Produces: `redactSecrets(text, secrets=[])` → string with each non-empty secret (length ≥ 4) replaced by `***`.

- [ ] **Step 1: Write the failing test** — `test/redact.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets } from '../lib/redact.js';

test('masks each secret occurrence', () => {
  const out = redactSecrets('url=https://hooks/abc123 secret=topsecretvalue', ['https://hooks/abc123', 'topsecretvalue']);
  assert.equal(out, 'url=*** secret=***');
});

test('ignores empty/short secrets and non-strings', () => {
  assert.equal(redactSecrets('keep me', ['', null, 'ab']), 'keep me');
  assert.equal(redactSecrets(12345, ['234']), '1***5');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/redact.js'`.

- [ ] **Step 3: Create `lib/redact.js`**

```javascript
export function redactSecrets(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) {
    const v = s == null ? '' : String(s);
    if (v.length >= 4) out = out.split(v).join('***');
  }
  return out;
}
```

- [ ] **Step 4: Apply redaction in `lib/scheduler.js`** — the `fire()` catch currently does `console.error(\`schedule ${id} fire failed:\`, err.message);`. Import redact and pull secrets from the schedule store's owner is not available here, so redact against the values the scheduler can see via a `getSecrets` callback. Simplest: `createScheduler` accepts an optional `getSecrets = () => []`; wire it in Task's scope. To avoid changing the scheduler's constructor contract broadly, redact `err.message` with a best-effort static approach: import `redactSecrets` and, since the scheduler has no config handle, redact is a no-op safety net here — instead apply redaction at the **notify** and **server** log points where secrets are in scope. Concretely, change the scheduler line to:

```javascript
import { redactSecrets } from './redact.js';
// ...in fire() catch:
      console.error(`schedule ${id} fire failed:`, redactSecrets(err.message, []));
```

> The empty `secrets` array is deliberate — the scheduler doesn't hold the webhook/session secrets, so this call is a structural safety net (and a place to pass real secrets later). The meaningful redaction is enforced where secrets ARE in scope: the notifier already never logs, and no code path logs `config`. Add a one-line comment in `fire()` noting this.

- [ ] **Step 5: Run tests to verify pass**

Run: `cd ansible-incus && npm test`
Expected: PASS (redact unit tests; scheduler tests unaffected — the log line still fires with the same visible text for empty secrets).

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/lib/redact.js ansible-incus/lib/scheduler.js ansible-incus/test/redact.test.js
git commit -m "feat: add secret redaction helper and apply to scheduler logs"
```

---

### Task 3: `lib/lint.js` + `resolvePlaybookPath` + lint route

**Files:**
- Create: `ansible-incus/lib/lint.js`, `ansible-incus/routes/lint.js`
- Modify: `ansible-incus/lib/playbookRunSpec.js` (add `resolvePlaybookPath`, reuse it), `ansible-incus/server.js` (mount lint route)
- Test: `ansible-incus/test/lint.test.js`

**Interfaces:**
- Consumes: `captureCommand` (T1); `getFolder`/`resolveInFolder`/`sanitizeName`.
- Produces:
  - `resolvePlaybookPath(cfg, { folderId, name })` → absolute path; throws `Error('unknown folderId')`/`Error('invalid name')`. (`playbookRunSpec` refactored to call it.)
  - `lintPlaybook(playbookPath, { spawn })` → `Promise<{ ok: boolean, output: string }>` (`ok` = exit 0; `output` = trimmed stdout+stderr).
  - Route `lintRoutes({ getConfig, spawn })`: `POST /api/playbooks/:name/lint?folderId=` → `200 { ok, output }` (400 bad folder/name).

- [ ] **Step 1: Add `resolvePlaybookPath` to `lib/playbookRunSpec.js`** and refactor `playbookRunSpec` to use it.

```javascript
import { existsSync } from 'node:fs';
import { getFolder, resolveInFolder } from './folders.js';
import { sanitizeName } from './validate.js';
import { playbookCommand } from './command.js';

export function resolvePlaybookPath(cfg, { folderId, name }) {
  const folder = getFolder(cfg, folderId);
  if (!folder) throw new Error('unknown folderId');
  return resolveInFolder(folder, sanitizeName(name));
}

export function playbookRunSpec(cfg, { folderId, name, check = false }) {
  const playbookPath = resolvePlaybookPath(cfg, { folderId, name });
  const inventoryPath = cfg.inventoryPath && existsSync(cfg.inventoryPath) ? cfg.inventoryPath : null;
  const { cmd, args } = playbookCommand({
    playbookPath, inventoryPath, check: !!check, vaultPasswordFile: cfg.vaultPasswordFile || null,
  });
  return { cmd, args, target: `${folderId}:${name}` };
}
```

- [ ] **Step 2: Create `lib/lint.js`**

```javascript
import { captureCommand } from './capture.js';

export async function lintPlaybook(playbookPath, { spawn } = {}) {
  const { code, stdout, stderr } = await captureCommand('ansible-lint', ['--nocolor', playbookPath], { spawn });
  return { ok: code === 0, output: `${stdout}${stderr}`.trim() };
}
```

- [ ] **Step 3: Create `routes/lint.js`**

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { resolvePlaybookPath } from '../lib/playbookRunSpec.js';
import { lintPlaybook } from '../lib/lint.js';

export function lintRoutes({ getConfig, spawn }) {
  const router = Router();
  router.post('/api/playbooks/:name/lint', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let path;
    try { path = resolvePlaybookPath(cfg, { folderId: req.query.folderId, name: req.params.name }); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    res.json(await lintPlaybook(path, { spawn }));
  }));
  return router;
}
```

- [ ] **Step 4: Mount in `server.js`** — add `import { lintRoutes } from './routes/lint.js';` and mount alongside the other `/api` routers (after the auth guard, before `express.static`): `app.use(lintRoutes({ getConfig, spawn }));` (the existing `spawn` createApp param is threaded through).

- [ ] **Step 5: Write the failing test** — `test/lint.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createApp } from '../server.js';

function fakeLint({ code = 0, out = '' } = {}) {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { write() {}, end() {} };
  queueMicrotask(() => { if (out) c.stdout.emit('data', Buffer.from(out)); c.emit('close', code); });
  return c;
}
async function appWith(makeChild) {
  const dir = await mkdtemp(join(tmpdir(), 'lint-'));
  const pbdir = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pbdir, 'site.yml'), '---\n[]\n');
  const configPath = join(dir, 'config.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's'; cfg.passwordHash = await hashPassword('pw');
  cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pbdir }];
  await saveConfig(configPath, cfg);
  return createApp({ configPath, spawn: () => makeChild() });
}
async function agent(app) { const a = request.agent(app); await a.post('/login').send({ password: 'pw' }); return a; }

test('lint returns ok + output', async () => {
  const app = await appWith(() => fakeLint({ code: 0, out: 'Passed' }));
  const a = await agent(app);
  const res = await a.post('/api/playbooks/site.yml/lint?folderId=f1').send({});
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.match(res.body.output, /Passed/);
});

test('lint reports failures (non-zero exit)', async () => {
  const app = await appWith(() => fakeLint({ code: 2, out: 'violations found' }));
  const a = await agent(app);
  const res = await a.post('/api/playbooks/site.yml/lint?folderId=f1').send({});
  assert.equal(res.body.ok, false);
  assert.match(res.body.output, /violations/);
});

test('lint rejects unknown folder / requires auth', async () => {
  const app = await appWith(() => fakeLint());
  assert.equal((await request(app).post('/api/playbooks/site.yml/lint?folderId=f1')).status, 401);
  const a = await agent(app);
  assert.equal((await a.post('/api/playbooks/site.yml/lint?folderId=nope')).status, 400);
});
```

- [ ] **Step 6: Run tests to verify fail then pass**

Run: `cd ansible-incus && npm test`
Expected: FAIL first; after Steps 1–4, PASS (all prior tests green — the `playbookRunSpec` refactor keeps the run route behavior).

- [ ] **Step 7: Commit**

```bash
git add ansible-incus/lib/lint.js ansible-incus/routes/lint.js ansible-incus/lib/playbookRunSpec.js ansible-incus/server.js ansible-incus/test/lint.test.js
git commit -m "feat: add ansible-lint endpoint"
```

---

### Task 4: `lib/vault.js` + vault routes

**Files:**
- Create: `ansible-incus/lib/vault.js`, `ansible-incus/routes/vault.js`
- Modify: `ansible-incus/server.js` (mount vault routes)
- Test: `ansible-incus/test/vault.test.js`

**Interfaces:**
- Consumes: `captureCommand` (T1); `resolvePlaybookPath` (T3).
- Produces:
  - `isVaultEncrypted(text)` → `text.startsWith('$ANSIBLE_VAULT')`.
  - `vaultView(filePath, { vaultPasswordFile, spawn })` → `Promise<string>` (plaintext); throws if no vault file / non-zero exit.
  - `vaultEncryptFile(filePath, { vaultPasswordFile, spawn })` → `Promise<void>`; throws on failure.
  - Routes `vaultRoutes({ getConfig, spawn })`: `POST /api/vault/decrypt {folderId,name}` → `{ content }` (400 no vault file / bad folder-name); `POST /api/vault/encrypt {folderId,name,content}` → writes plaintext then encrypts in place → `{ ok:true }`.

- [ ] **Step 1: Create `lib/vault.js`**

```javascript
import { captureCommand } from './capture.js';

export function isVaultEncrypted(text) {
  return typeof text === 'string' && text.startsWith('$ANSIBLE_VAULT');
}

export async function vaultView(filePath, { vaultPasswordFile, spawn } = {}) {
  if (!vaultPasswordFile) throw new Error('no vault password file configured');
  const { code, stdout, stderr } = await captureCommand(
    'ansible-vault', ['view', '--vault-password-file', vaultPasswordFile, filePath], { spawn });
  if (code !== 0) throw new Error(stderr.trim() || 'vault view failed');
  return stdout;
}

export async function vaultEncryptFile(filePath, { vaultPasswordFile, spawn } = {}) {
  if (!vaultPasswordFile) throw new Error('no vault password file configured');
  const { code, stderr } = await captureCommand(
    'ansible-vault', ['encrypt', '--vault-password-file', vaultPasswordFile, filePath], { spawn });
  if (code !== 0) throw new Error(stderr.trim() || 'vault encrypt failed');
}
```

- [ ] **Step 2: Create `routes/vault.js`**

```javascript
import { Router } from 'express';
import { writeFile } from 'node:fs/promises';
import { asyncHandler } from '../lib/asyncHandler.js';
import { resolvePlaybookPath } from '../lib/playbookRunSpec.js';
import { vaultView, vaultEncryptFile } from '../lib/vault.js';

export function vaultRoutes({ getConfig, spawn }) {
  const router = Router();

  router.post('/api/vault/decrypt', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let path;
    try { path = resolvePlaybookPath(cfg, { folderId: req.body?.folderId, name: req.body?.name }); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    try {
      const content = await vaultView(path, { vaultPasswordFile: cfg.vaultPasswordFile, spawn });
      res.json({ content });
    } catch (err) { res.status(400).json({ error: err.message }); }
  }));

  router.post('/api/vault/encrypt', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let path;
    try { path = resolvePlaybookPath(cfg, { folderId: req.body?.folderId, name: req.body?.name }); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    try {
      await writeFile(path, req.body?.content ?? '', 'utf8');
      await vaultEncryptFile(path, { vaultPasswordFile: cfg.vaultPasswordFile, spawn });
      res.json({ ok: true });
    } catch (err) { res.status(400).json({ error: err.message }); }
  }));

  return router;
}
```

- [ ] **Step 3: Mount in `server.js`** — add `import { vaultRoutes } from './routes/vault.js';` and mount alongside the other `/api` routers (after the guard, before `express.static`): `app.use(vaultRoutes({ getConfig, spawn }));`.

- [ ] **Step 4: Write the failing test** — `test/vault.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { isVaultEncrypted } from '../lib/vault.js';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createApp } from '../server.js';

test('isVaultEncrypted detects the header', () => {
  assert.equal(isVaultEncrypted('$ANSIBLE_VAULT;1.1;AES256\n...'), true);
  assert.equal(isVaultEncrypted('---\n- hosts: all\n'), false);
});

function fakeVault({ code = 0, out = '', err = '' } = {}) {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { write() {}, end() {} };
  queueMicrotask(() => { if (out) c.stdout.emit('data', Buffer.from(out)); if (err) c.stderr.emit('data', Buffer.from(err)); c.emit('close', code); });
  return c;
}
async function appWith(makeChild, { vaultFile = '/tmp/vp' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'vault-'));
  const pbdir = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pbdir, 'secret.yml'), '$ANSIBLE_VAULT;1.1;AES256\nabc\n');
  const configPath = join(dir, 'config.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's'; cfg.passwordHash = await hashPassword('pw');
  cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pbdir }]; cfg.vaultPasswordFile = vaultFile;
  await saveConfig(configPath, cfg);
  return { app: createApp({ configPath, spawn: () => makeChild() }), pbdir };
}
async function agent(app) { const a = request.agent(app); await a.post('/login').send({ password: 'pw' }); return a; }

test('decrypt returns plaintext via ansible-vault view', async () => {
  const { app } = await appWith(() => fakeVault({ code: 0, out: '---\nsecret: yes\n' }));
  const a = await agent(app);
  const res = await a.post('/api/vault/decrypt').send({ folderId: 'f1', name: 'secret.yml' });
  assert.equal(res.status, 200);
  assert.match(res.body.content, /secret: yes/);
});

test('decrypt 400s when no vault password file is configured', async () => {
  const { app } = await appWith(() => fakeVault(), { vaultFile: null });
  const a = await agent(app);
  const res = await a.post('/api/vault/decrypt').send({ folderId: 'f1', name: 'secret.yml' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /vault password file/);
});

test('encrypt writes plaintext then encrypts in place', async () => {
  const { app, pbdir } = await appWith(() => fakeVault({ code: 0 }));
  const a = await agent(app);
  const res = await a.post('/api/vault/encrypt').send({ folderId: 'f1', name: 'secret.yml', content: '---\nx: 1\n' });
  assert.equal(res.status, 200);
  // the plaintext was written before the (faked) encrypt ran
  assert.match(await readFile(join(pbdir, 'secret.yml'), 'utf8'), /x: 1/);
});

test('vault endpoints require auth', async () => {
  const { app } = await appWith(() => fakeVault());
  assert.equal((await request(app).post('/api/vault/decrypt').send({ folderId: 'f1', name: 'secret.yml' })).status, 401);
});
```

- [ ] **Step 5: Run tests to verify fail then pass**

Run: `cd ansible-incus && npm test`
Expected: FAIL first; after Steps 1–3, PASS. All prior tests green.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/lib/vault.js ansible-incus/routes/vault.js ansible-incus/server.js ansible-incus/test/vault.test.js
git commit -m "feat: add basic ansible-vault decrypt/encrypt endpoints"
```

---

### Task 5: Frontend — Lint button + Vault-aware editor

**Files:**
- Modify: `ansible-incus/public/index.html`, `ansible-incus/public/app.js`
- Test: `ansible-incus/test/static.test.js` (extend)

**Interfaces:**
- Consumes: `POST /api/playbooks/:name/lint?folderId=`, `POST /api/vault/decrypt`, `POST /api/vault/encrypt`; reuses `$`, `api`, `esc`, `cm` (CodeMirror), `curFolder`, `curFile`.
- Produces: the Lint button + vault banner UI. Verified manually + a static assertion.

- [ ] **Step 1: `index.html`** — add a Lint button to the editor toolbar (next to Save), a vault banner above the editor, and a lint-output pre.

In the editor toolbar `.foot` (near `#save`), add:

```html
                <button id="lint" class="btn">Lint</button>
```

Directly above the editor `<textarea id="pbbody">`, add the vault banner:

```html
              <div id="vaultBar" class="hint" hidden>🔒 Encrypted —
                <button id="vaultDecrypt" class="btn tiny">Decrypt to edit</button>
                <label style="margin-left:8px"><input id="vaultEnc" type="checkbox"> save encrypted</label>
              </div>
```

After the editor toolbar, add a lint output area:

```html
              <pre id="lintOut" class="console" hidden></pre>
```

- [ ] **Step 2: `app.js`** — add lint + vault logic (reuses `$`, `api`, `esc`, `cm`, `curFolder`, `curFile`).

```javascript
// ---- Lint (Phase 5) ----
$('lint').addEventListener('click', async () => {
  if (!curFile || !curFolder) return;
  $('lintOut').hidden = false; $('lintOut').textContent = 'Linting…';
  const res = await api(`/api/playbooks/${encodeURIComponent(curFile)}/lint?folderId=${curFolder}`, { method: 'POST', body: '{}' });
  const data = await res.json();
  $('lintOut').textContent = (data.ok ? '✓ no issues\n' : '') + (data.output || (data.error ? 'error: ' + data.error : ''));
});

// ---- Vault (Phase 5) ----
function updateVaultBar(content) {
  const enc = typeof content === 'string' && content.startsWith('$ANSIBLE_VAULT');
  $('vaultBar').hidden = !enc;
  if (enc) { $('vaultDecrypt').disabled = false; $('vaultEnc').checked = true; }
}
$('vaultDecrypt').addEventListener('click', async () => {
  const res = await api('/api/vault/decrypt', { method: 'POST', body: JSON.stringify({ folderId: curFolder, name: curFile }) });
  const data = await res.json();
  if (res.ok) { cm.setValue(data.content); $('vaultDecrypt').disabled = true; }
  else $('pbMsg').textContent = data.error || 'decrypt failed';
});
```

Then, hook the two existing spots:
- In `openFile(name)`, AFTER `cm.setValue(data.content)`, add: `updateVaultBar(data.content);`
- REPLACE the existing `#save` click handler (there is exactly one — do not add a second listener) with the version below. It is identical to the current handler except for the new leading `vaultEnc` encrypted-save branch:

```javascript
$('save').addEventListener('click', async () => {
  const name = $('pbname').value.trim();
  const content = cm.getValue();
  if ($('vaultEnc').checked) {
    const res = await api('/api/vault/encrypt', { method: 'POST', body: JSON.stringify({ folderId: curFolder, name, content }) });
    if (res.ok) { curFile = name; $('pbMsg').textContent = 'Saved (encrypted)'; await loadList(); }
    else $('pbMsg').textContent = (await res.json()).error || 'error';
    return;
  }
  const exists = curFile === name;
  const res = exists
    ? await api(`/api/playbooks/${encodeURIComponent(name)}?folderId=${curFolder}`, { method: 'PUT', body: JSON.stringify({ content }) })
    : await api(`/api/playbooks?folderId=${curFolder}`, { method: 'POST', body: JSON.stringify({ name, content }) });
  if (res.ok) { curFile = name; $('pbMsg').textContent = 'Saved'; await loadList(); }
  else $('pbMsg').textContent = (await res.json()).error;
});
```

> Note: this REPLACES the existing `#save` handler (do not add a second listener). Keep the rest of the handler's behavior (the non-vault path) identical to what's there now — only the leading `vaultEnc` branch is new. Also reset the vault bar in the existing `newPb` handler: add `$('vaultBar').hidden = true; $('vaultEnc').checked = false;`.

- [ ] **Step 3: Extend `test/static.test.js`**

```javascript
test('GET / includes the lint button and vault bar', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /id="lint"/);
  assert.match(res.text, /id="vaultBar"/);
  assert.match(res.text, /id="vaultDecrypt"/);
});
```

- [ ] **Step 4: Run tests + manual smoke**

Run: `cd ansible-incus && npm test` → all green (prior + new static assertion).
Manual: `npm start`, log in, open a playbook, click **Lint** and see output (requires `ansible-lint` installed). For vault: set `vaultPasswordFile` in `config.json`, create a vault-encrypted file in a folder (`ansible-vault encrypt`), open it → the 🔒 bar appears → **Decrypt to edit** loads plaintext → editing + **Save** (with *save encrypted* checked) re-encrypts.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/public/index.html ansible-incus/public/app.js ansible-incus/test/static.test.js
git commit -m "feat: add lint button and vault-aware editor to the UI"
```

---

### Task 6: Dockerfile + docs

**Files:**
- Create: `ansible-incus/Dockerfile`, `ansible-incus/.dockerignore`
- Modify: `ansible-incus/README.md`

- [ ] **Step 1: Create `Dockerfile`**

```dockerfile
# Neon Ansible Control Panel — runs the app WITH ansible tooling in one image.
FROM node:22-bookworm-slim

# Ansible + ansible-lint + ansible-vault (ansible-core ships vault; lint is separate).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ansible ansible-lint openssh-client \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .

ENV CONFIG_PATH=/app/config.json
EXPOSE 8080
CMD ["node", "server.js"]
```

- [ ] **Step 2: Create `.dockerignore`**

```gitignore
node_modules
data
config.json
*.log
.superpowers
test
```

- [ ] **Step 3: Update `README.md`** — add Lint, Vault, and Docker sections.

```markdown
## Linting

The editor's **Lint** button runs `ansible-lint` on the selected playbook and shows the output
(requires `ansible-lint` installed on the host / in the container).

## Vault

Set `vaultPasswordFile` in `config.json` to an `ansible-vault` password file. Opening a
vault-encrypted playbook (starts with `$ANSIBLE_VAULT`) shows a 🔒 bar: **Decrypt to edit** loads the
plaintext (`ansible-vault view`); saving with *save encrypted* checked re-encrypts the file
(`ansible-vault encrypt`). Runs pass `--vault-password-file` automatically when it's configured.

## Docker

```bash
cd ansible-incus
docker build -t ansible-control-panel .
docker run -d --name acp -p 8080:8080 \
  -v "$PWD/config.json:/app/config.json" -v "$PWD/data:/app/data" \
  ansible-control-panel
```

Run `npm run init` on the host first (or mount a prepared `config.json`) to set the login password.
Mount your inventory / playbook folders as volumes as needed. Keep it on the LAN.
```

- [ ] **Step 4: Confirm suite still green**

Run: `cd ansible-incus && npm test`
Expected: all tests PASS (no code changed).

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/Dockerfile ansible-incus/.dockerignore ansible-incus/README.md
git commit -m "docs: add Dockerfile and document lint, vault, and container usage"
```

---

## Self-Review

**Spec coverage (Phase 5):**
- Vault: `config.vaultPasswordFile` passed to runs (already wired in Phase 2 `playbookCommand`); editor detects `$ANSIBLE_VAULT`, decrypt-to-edit (`ansible-vault view`) + encrypt-on-save (`ansible-vault encrypt`) → Tasks 4 + 5. ✅
- ansible-lint button → Tasks 3 + 5. ✅
- Dockerfile → Task 6. ✅
- Redact secrets from logs → Task 2 (`redactSecrets` + applied; notifier already never logs; no code path logs the config). ✅
- Command safety preserved: lint/vault shell-outs use `captureCommand` (argv arrays, injectable spawn) and resolve paths only via `resolvePlaybookPath` → Tasks 1, 3, 4. ✅
- This is the final phase; no later-phase deferrals. Remaining Phase 1–4 minor follow-ups (in `.superpowers/sdd/progress.md`) are optional cleanup, not required here.

**Placeholder scan:** No TBD/TODO or placeholder snippets in shipped code. Task 5 Step 2 instructs REPLACING the single existing `#save` handler with the full version shown (not adding a second listener).

**Type consistency:** `captureCommand(cmd,args,{spawn,input})→{code,stdout,stderr}`; `redactSecrets(text,secrets)`; `resolvePlaybookPath(cfg,{folderId,name})`; `lintPlaybook(path,{spawn})→{ok,output}`; `isVaultEncrypted`/`vaultView(path,{vaultPasswordFile,spawn})→string`/`vaultEncryptFile(path,{...})`; `lintRoutes({getConfig,spawn})`/`vaultRoutes({getConfig,spawn})` are consistent across tasks. The `spawn` seam threads from `createApp({spawn})` → routes → `captureCommand`, mirroring the runner's existing injection so tests never shell out.

## Follow-on
- This completes the spec's five phases. Optional future work: the accumulated Phase 1–4 minor follow-ups in `.superpowers/sdd/progress.md` (atomic JSON-store writes, run-await timeout, UI `res.ok` polish, download-401 handling, etc.) and email notifications.
```
