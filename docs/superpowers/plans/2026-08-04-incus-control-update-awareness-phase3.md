# Incus Control — Update Awareness, Phase 3 (Guest OS package updates) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Phase 3, the last phase of the Update Awareness epic — pending guest OS package update counts (apt/dnf/apk) for running instances, closing the confidence engine's long-standing `maintenance` factor placeholder, plus a manual "Check now" re-check per instance.

**Architecture:** Extends Phase 1/2's existing daily `updateScanner` tick with a third per-server pass: for each **running** instance, non-interactively exec into the guest to detect its package manager and count pending updates, caching results in the existing `updates.json` store (new `guestUpdates` map). Unlike Phase 1/2's tick-only data, this also needs an **on-demand single-instance re-check** (`POST /api/servers/:serverId/instances/:name/check-updates`), so the store gains a second, non-full-replace write path alongside the tick's full-replace one. The cached per-instance result finally feeds `lib/confidenceEngine.js`'s `maintenance` factor, which has been a static, unconnected stub since this app's early development. Not an alert condition (informational only, matching Phases 1-2's precedent for non-daemon-version signals).

**Tech Stack:** Same as Phases 1-2 — Node 22, Express, `node --test`. No new dependency: uses Incus's existing non-interactive exec API, verified live against this cluster (see Global Constraints).

## Global Constraints — all verified live against this cluster's real, running instances before writing this plan

- **The non-interactive exec API shape is confirmed, not assumed.** `POST /1.0/instances/:name/exec` with body `{ command: [...], "wait-for-websocket": false, "record-output": true, environment: { PATH: "..." } }` returns an async operation. `GET {operation}/wait`'s `metadata.metadata` contains `{ output: { "1": "<full path>", "2": "<full path>" }, return: <exit code> }`, where `output["1"]`/`output["2"]` are **complete, ready-to-fetch API paths** in the exact form `/1.0/instances/{name}/logs/exec-output/exec_{opId}.stdout` (and `.stderr`) — NOT bare filenames. This is important: the existing `getLogFile(name, file)` client method (`lib/incusClient.js`) builds its path as `/1.0/instances/{name}/logs/${encodeURIComponent(file)}`, which would double-encode the `/` inside `exec-output/...` if passed the tail of this path. **Do not reuse `getLogFile` for this** — Task 1 adds a dedicated client method that fetches the operation-provided path directly, unmodified.
- **The transport's plain-text response field is `.raw`, not `.json`.** Exec output is plain text (a number, or "NONE\n"), not JSON — `lib/incusTransport.js`'s `request()` attempts `JSON.parse` on every response and falls back to `{}` on failure, so `.json` would silently be an empty object for this kind of response. Always read `.raw`.
- **A non-zero exec exit code does not mean the probe failed.** Live-verified: `apt-get -s upgrade | grep -c "^Inst "` returned exit code `1` with valid stdout (`"0\n"`) on a real container — likely from `apt-get`'s own quirky exit behavior, unrelated to whether the count is trustworthy. Parsing logic must attempt to parse `stdout` as an integer **regardless of exit code**, and only fall back to "unavailable" when the parse itself fails (not merely when the exit code is non-zero).
- **Package index must be refreshed before counting, or the count is wrong.** Live-verified: `apt-get -s upgrade` against a real container returned `"0"` before running `apt-get update`, and `"29"` (the real, correct count) after. Every per-distro count command in this plan refreshes the index first (`apt-get update` / `apk update`), accepting the added latency (live-verified: ~5s for `apt-get update` + count on a real container; ~1s for `apk update` + count) as the cost of an accurate result.
- **Guest-update checking is independent of Phase 2's image-freshness OCI-skip.** Live-verified: `uptimekuma-lab` (an OCI-sourced container, which Phase 2 correctly skips for image-freshness since it has no `image.os`/`image.release`/`image.serial`) has a completely real `apt-get` inside it (it's a Debian-based OCI image) and genuinely has 29 pending updates. **Phase 3 must NOT reuse Phase 2's OCI-skip logic or `imageMetaFromInstanceConfig`** — guest-update scanning applies to every running instance regardless of how its image was sourced; only package-manager *detection failure* (e.g. a NixOS container, live-verified to have none of apt/dnf/apk) should skip an instance, recorded as `available: false`, not errored.
- **Stopped instances and non-responding VM guest agents must degrade to `available: false`, not error.** The daily tick must never abort on one bad instance.
- **The `dnf` code path is written per standard convention but NOT live-verified** — this cluster has no running `dnf`-based (Fedora/RHEL-family) container to test against. Flag this clearly in the implementation and validate on first real use, matching this project's established practice for integrations that can't be tested against real infrastructure ahead of time.
- **Critical, verified-with-a-real-test constraint on the confidence engine change:** `test/confidenceEngine.test.js`'s `'confidence is deterministic and explains every category'` test asserts an EXACT total score of `96` for a scenario that does not pass any guest-update data. That `96` is only correct because today's `maintenance` factor is a hardcoded `earned: 6` stub. **When `calculateWorkloadConfidence` is called without a `guestUpdate` argument (or with it `null`/`undefined`), the `maintenance` factor's output must remain byte-identical to today's** — same `earned: 6`, same reason text, same recommendation text, `available: false` — or this existing test breaks. Only when a `guestUpdate` argument IS provided does the new scoring logic apply.
- Follow existing patterns exactly: `lib/updateScanner.js`/`lib/updatesStore.js` (Phases 1-2, live) for the scan/store pattern; `routes/instances.js`'s existing `POST .../action` route (operator role) for the new on-demand route's shape; `public/app.js`'s `loadUpdatesCenter()` (Phases 1-2, live) for the Updates-center table pattern; `openInstanceDrawer`/`renderDrawerConfidence` for the drawer integration.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: `lib/incusClient.js` — `execNonInteractive(name, command)`

**Files:**
- Modify: `incus-control/lib/incusClient.js` (add one new method to the object `createIncusClient` returns, alongside `getConsoleLog`/`getLogFile`)
- Test: `incus-control/test/incusClient.test.js` (append, using the existing `fakeTransport` helper already defined in that file)

**Interfaces:**
- Consumes: the existing `request` closure and `enc` (`encodeURIComponent`) already in scope inside `createIncusClient`.
- Produces: `client.execNonInteractive(name, command) -> Promise<{ returnCode: number|null, stdout: string }>`. POSTs the exec request, waits on the returned operation, then fetches `operation.metadata.output["1"]` (the exact path Incus returns — no re-encoding, no path construction) via the SAME `request` closure used elsewhere, reading `.raw` for the response body. If the POST itself returns a sync `type: 'error'` envelope, throw the same way `call()` already does elsewhere in this file (`e.statusCode = json.error_code || statusCode || 500; e.expose = true;`). If there's no `output["1"]` in the completed operation's metadata (e.g. the exec genuinely produced no stdout), return `{ returnCode: <op's return value or null>, stdout: '' }` rather than throwing.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/incusClient.test.js`:

```js
test('execNonInteractive posts a non-interactive exec, waits, and fetches the operation-provided output path directly', async () => {
  const { request, calls } = fakeTransport({
    'POST /1.0/instances/web/exec': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op1' } },
    'GET /1.0/operations/op1/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200, status: 'Success', metadata: { output: { '1': '/1.0/instances/web/logs/exec-output/exec_op1.stdout', '2': '/1.0/instances/web/logs/exec-output/exec_op1.stderr' }, return: 0 } } } },
    'GET /1.0/instances/web/logs/exec-output/exec_op1.stdout': { statusCode: 200, json: {}, raw: '3\n' },
  });
  const client = createIncusClient({ request });
  const result = await client.execNonInteractive('web', ['sh', '-c', 'echo 3']);
  assert.deepEqual(result, { returnCode: 0, stdout: '3\n' });
  // the output path must be fetched EXACTLY as given by the operation, not re-derived/re-encoded
  assert.equal(calls[2].path, '/1.0/instances/web/logs/exec-output/exec_op1.stdout');
});

test('execNonInteractive returns empty stdout (not a throw) when the operation reports no output path', async () => {
  const { request } = fakeTransport({
    'POST /1.0/instances/web/exec': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op2' } },
    'GET /1.0/operations/op2/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200, status: 'Success', metadata: { return: 0 } } } },
  });
  const client = createIncusClient({ request });
  const result = await client.execNonInteractive('web', ['true']);
  assert.deepEqual(result, { returnCode: 0, stdout: '' });
});

test('execNonInteractive surfaces a sync error envelope the same way other client calls do', async () => {
  const { request } = fakeTransport({
    'POST /1.0/instances/web/exec': { statusCode: 404, json: { type: 'error', error: 'not found', error_code: 404 } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.execNonInteractive('web', ['true']), (e) => e.statusCode === 404 && e.expose === true);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: FAIL — `execNonInteractive` doesn't exist yet.

- [ ] **Step 3: Implement**

Add to the object returned by `createIncusClient` in `incus-control/lib/incusClient.js` (near `getConsoleLog`/`getLogFile`):

```js
    execNonInteractive: async (name, command) => {
      const { statusCode, json } = await request({ method: 'POST', path: `/1.0/instances/${enc(name)}/exec`, body: { command, 'wait-for-websocket': false, 'record-output': true, environment: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin' } } });
      if (json.type === 'error') {
        const e = new Error(json.error || `incus error ${statusCode}`);
        e.statusCode = json.error_code || statusCode || 500; e.expose = true; throw e;
      }
      const wait = await request({ method: 'GET', path: `${json.operation}/wait` });
      const op = (wait.json && wait.json.metadata) || {};
      const outputPath = op.metadata && op.metadata.output && op.metadata.output['1'];
      let stdout = '';
      if (outputPath) { const out = await request({ method: 'GET', path: outputPath }); stdout = out.raw || ''; }
      return { returnCode: (op.metadata && op.metadata.return) ?? null, stdout };
    },
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: PASS (all tests, including the 3 new ones)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/test/incusClient.test.js
git commit -m "feat(incus-control): non-interactive exec client method for guest update probes"
```

---

### Task 2: `lib/guestUpdateProbe.js` — pure command-building and output-parsing logic

**Files:**
- Create: `incus-control/lib/guestUpdateProbe.js`
- Test: `incus-control/test/guest-update-probe.test.js`

**Interfaces:**
- Produces:
  - `detectPackageManagerCommand() -> string[]` — the exec command array to run for detection: `['sh', '-c', 'command -v apt-get || command -v dnf || command -v apk || echo NONE']` (live-verified against a NixOS container — correctly prints `NONE` when none of the three exist).
  - `packageManagerFromDetectOutput(stdout) -> 'apt' | 'dnf' | 'apk' | null` — parses the detect command's stdout (a single path like `/sbin/apk\n` or the literal `NONE\n`) into a package-manager identifier, or `null` if undetectable.
  - `updateCountCommand(pm) -> string[] | null` — given a package-manager identifier, returns the exec command array that refreshes the package index and prints a bare count. For `'apt'`: `['sh', '-c', 'apt-get update >/dev/null 2>&1; apt-get -s upgrade 2>/dev/null | grep -c "^Inst "']` (live-verified: correctly returned `29` on a real container with pending updates). For `'apk'`: `['sh', '-c', 'apk update >/dev/null 2>&1; apk list -u 2>/dev/null | wc -l']` (live-verified: correctly returned `0` on an up-to-date real container). For `'dnf'`: `['sh', '-c', 'dnf check-update -q 2>/dev/null | grep -vE "^$|^Last metadata" | wc -l']` (NOT live-verified — no dnf-based container exists in this cluster to test against; this is a best-effort standard-convention command, flag it with a code comment noting it's unverified). Returns `null` for any other/unknown `pm` value.
  - `parseUpdateCount(stdout) -> number | null` — parses a count command's stdout as a non-negative integer, trimming whitespace; returns `null` if the trimmed string doesn't parse to a valid non-negative integer (this must work regardless of the exec's exit code — the exit code is not an input to this function at all, by design, since exit codes from these commands are unreliable per the Global Constraints).
- Consumes: nothing — this file is pure, no I/O, mirroring `lib/updateCheck.js`/`lib/imageFreshness.js`'s established style for this epic.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/guest-update-probe.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPackageManagerCommand, packageManagerFromDetectOutput, updateCountCommand, parseUpdateCount } from '../lib/guestUpdateProbe.js';

test('detectPackageManagerCommand is a shell command that checks apt-get/dnf/apk in order, falling back to NONE', () => {
  const cmd = detectPackageManagerCommand();
  assert.ok(Array.isArray(cmd) && cmd.length === 3 && cmd[0] === 'sh' && cmd[1] === '-c');
  assert.match(cmd[2], /apt-get/);
  assert.match(cmd[2], /dnf/);
  assert.match(cmd[2], /apk/);
  assert.match(cmd[2], /NONE/);
});

test('packageManagerFromDetectOutput identifies apt/dnf/apk from a full path or bare name, and null for NONE', () => {
  assert.equal(packageManagerFromDetectOutput('/usr/bin/apt-get\n'), 'apt');
  assert.equal(packageManagerFromDetectOutput('/usr/bin/dnf\n'), 'dnf');
  assert.equal(packageManagerFromDetectOutput('/sbin/apk\n'), 'apk');
  assert.equal(packageManagerFromDetectOutput('apt-get\n'), 'apt');
  assert.equal(packageManagerFromDetectOutput('NONE\n'), null);
  assert.equal(packageManagerFromDetectOutput(''), null);
});

test('updateCountCommand returns a refresh-then-count command per package manager, or null for unknown', () => {
  assert.match(updateCountCommand('apt')[2], /apt-get update/);
  assert.match(updateCountCommand('apt')[2], /apt-get -s upgrade/);
  assert.match(updateCountCommand('apk')[2], /apk update/);
  assert.match(updateCountCommand('apk')[2], /apk list -u/);
  assert.match(updateCountCommand('dnf')[2], /dnf check-update/);
  assert.equal(updateCountCommand('unknown'), null);
  assert.equal(updateCountCommand(null), null);
});

test('parseUpdateCount parses a bare non-negative integer regardless of surrounding whitespace; unparseable input is null', () => {
  assert.equal(parseUpdateCount('0\n'), 0);
  assert.equal(parseUpdateCount('29\n'), 29);
  assert.equal(parseUpdateCount('  7  '), 7);
  assert.equal(parseUpdateCount(''), null);
  assert.equal(parseUpdateCount('not a number'), null);
  assert.equal(parseUpdateCount('-1'), null); // negative is never valid for a count
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/guest-update-probe.test.js`
Expected: FAIL — `../lib/guestUpdateProbe.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/guestUpdateProbe.js
// Pure command-building and output-parsing for the guest-package-update probe.
// No I/O — lib/updateScanner.js is responsible for actually running these commands
// via client.execNonInteractive and passing the resulting stdout back through
// packageManagerFromDetectOutput / parseUpdateCount.

export function detectPackageManagerCommand() {
  return ['sh', '-c', 'command -v apt-get || command -v dnf || command -v apk || echo NONE'];
}

export function packageManagerFromDetectOutput(stdout) {
  const line = String(stdout || '').trim().split('\n')[0] || '';
  if (!line || line === 'NONE') return null;
  if (line.endsWith('apt-get')) return 'apt';
  if (line.endsWith('dnf')) return 'dnf';
  if (line.endsWith('apk')) return 'apk';
  return null;
}

export function updateCountCommand(pm) {
  if (pm === 'apt') return ['sh', '-c', 'apt-get update >/dev/null 2>&1; apt-get -s upgrade 2>/dev/null | grep -c "^Inst "'];
  if (pm === 'apk') return ['sh', '-c', 'apk update >/dev/null 2>&1; apk list -u 2>/dev/null | wc -l'];
  // NOT live-verified against a real dnf/Fedora/RHEL-family container (none exist in this
  // cluster) — standard-convention command, confirm on first real use against a dnf host.
  if (pm === 'dnf') return ['sh', '-c', 'dnf check-update -q 2>/dev/null | grep -vE "^$|^Last metadata" | wc -l'];
  return null;
}

export function parseUpdateCount(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : null;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/guest-update-probe.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/guestUpdateProbe.js incus-control/test/guest-update-probe.test.js
git commit -m "feat(incus-control): guest-update-probe command-building and output-parsing logic"
```

---

### Task 3: `lib/updatesStore.js` — `guestUpdates` map, tick-scan save, and single-entry upsert

**Files:**
- Modify: `incus-control/lib/updatesStore.js`
- Modify: `incus-control/test/updates-store.test.js` (append)
- Modify: `incus-control/test/updates-api.test.js` (the existing exact-shape `GET /api/updates` test needs the new `guestUpdates: {}` key added — same kind of necessary fixup as Phase 2's Task 3)

**Interfaces:**
- Produces: `snapshot()`'s shape gains a `guestUpdates` key (`Record<serverId, Record<instanceName, {checkedAt, pending, available, os}>>>`), upgrade-safe exactly like Phase 2's `images` key (must read correctly as `{}` from an already-live `updates.json` written before this key existed). Two new methods:
  - `saveGuestUpdateScan(perServerGuestUpdates)` — full-replace of the ENTIRE `guestUpdates` map, same semantics as `saveDaemonScan`/`saveImageScan` — used by the daily tick.
  - `saveGuestUpdateEntry(serverId, instanceName, entry)` — a **targeted single-entry upsert**, NOT a full replace: sets exactly `data.guestUpdates[serverId][instanceName] = entry`, creating `data.guestUpdates[serverId]` as `{}` first if it doesn't exist, and leaving every other server's and every other instance's entry within that server completely untouched. This is a deliberate divergence from every other Phase 1-3 store method (all of which are full-replace-per-tick) — it exists specifically for the on-demand "Check now" re-check (Task 6), which must update ONE instance's cached result without wiping out the rest of that server's tick-scanned data.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/updates-store.test.js`:

```js
test('snapshot includes an empty guestUpdates map by default (and upgrades an old-shape file safely)', async () => {
  const s = await store();
  assert.deepEqual((await s.snapshot()).guestUpdates, {});
});

test('saveGuestUpdateScan replaces the whole guestUpdates map (full replace, tick semantics)', async () => {
  const s = await store();
  await s.saveGuestUpdateScan({ srv1: { web: { checkedAt: 't1', pending: 3, available: true, os: 'debian' } } });
  assert.deepEqual((await s.snapshot()).guestUpdates, { srv1: { web: { checkedAt: 't1', pending: 3, available: true, os: 'debian' } } });
  await s.saveGuestUpdateScan({ srv2: { db: { checkedAt: 't2', pending: 0, available: true, os: 'alpine' } } });
  assert.deepEqual(Object.keys((await s.snapshot()).guestUpdates), ['srv2']); // srv1 gone
});

test('saveGuestUpdateEntry upserts ONE instance without disturbing the rest of that server\'s or other servers\' entries', async () => {
  const s = await store();
  await s.saveGuestUpdateScan({
    srv1: { web: { checkedAt: 't1', pending: 3, available: true, os: 'debian' }, db: { checkedAt: 't1', pending: 0, available: true, os: 'alpine' } },
    srv2: { app: { checkedAt: 't1', pending: 1, available: true, os: 'debian' } },
  });
  await s.saveGuestUpdateEntry('srv1', 'web', { checkedAt: 't2', pending: 0, available: true, os: 'debian' });
  const snap = await s.snapshot();
  assert.deepEqual(snap.guestUpdates.srv1.web, { checkedAt: 't2', pending: 0, available: true, os: 'debian' }); // updated
  assert.deepEqual(snap.guestUpdates.srv1.db, { checkedAt: 't1', pending: 0, available: true, os: 'alpine' }); // untouched
  assert.deepEqual(snap.guestUpdates.srv2.app, { checkedAt: 't1', pending: 1, available: true, os: 'debian' }); // untouched, different server
});

test('saveGuestUpdateEntry creates the server\'s sub-map if this is its first-ever entry', async () => {
  const s = await store();
  await s.saveGuestUpdateEntry('newsrv', 'onlyone', { checkedAt: 't1', pending: 2, available: true, os: 'debian' });
  assert.deepEqual((await s.snapshot()).guestUpdates.newsrv, { onlyone: { checkedAt: 't1', pending: 2, available: true, os: 'debian' } });
});
```

In `incus-control/test/updates-api.test.js`, find the existing exact `deepEqual` assertion on the `GET /api/updates` response body (from Phase 2's Task 3 fixup) and add `guestUpdates: {}` to the expected object, matching the same pattern already used there for `images: {}`.

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/updates-store.test.js test/updates-api.test.js`
Expected: FAIL — `guestUpdates` doesn't exist; `saveGuestUpdateScan`/`saveGuestUpdateEntry` don't exist.

- [ ] **Step 3: Implement**

In `incus-control/lib/updatesStore.js`:

1. Add `guestUpdates: {}` to the ENOENT-default in `read()`.
2. Add `guestUpdates: d.guestUpdates || {}` to `snapshot()`'s normalized return, alongside the existing `images`/`daemon`/`latestIncusVersion` normalization.
3. Add `saveGuestUpdateScan`, mirroring `saveImageScan` exactly:

```js
    async saveGuestUpdateScan(perServerGuestUpdates) { return mutate((data) => { data.guestUpdates = perServerGuestUpdates || {}; }); },
```

4. Add `saveGuestUpdateEntry`:

```js
    async saveGuestUpdateEntry(serverId, instanceName, entry) {
      return mutate((data) => {
        data.guestUpdates ||= {};
        data.guestUpdates[serverId] ||= {};
        data.guestUpdates[serverId][instanceName] = entry;
      });
    },
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/updates-store.test.js test/updates-api.test.js`
Expected: PASS (all tests, including the 4 new ones)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/updatesStore.js incus-control/test/updates-store.test.js incus-control/test/updates-api.test.js
git commit -m "feat(incus-control): guestUpdates map in the updates store, with a targeted single-entry upsert for on-demand re-checks"
```

---

### Task 4: Extend `lib/updateScanner.js`'s daily tick with the guest-update pass

**Files:**
- Modify: `incus-control/lib/updateScanner.js`
- Modify: `incus-control/test/update-scanner.test.js` (append)

**Interfaces:**
- Consumes: `detectPackageManagerCommand`, `packageManagerFromDetectOutput`, `updateCountCommand`, `parseUpdateCount` from `lib/guestUpdateProbe.js` (Task 2); `client.execNonInteractive(name, command)` from `lib/incusClient.js` (Task 1); `updatesStore.saveGuestUpdateScan` (Task 3).
- Produces: `tick()` gains a third per-server pass, alongside the existing daemon-version and image-freshness passes. For each server, for each of that server's instances (from the ALREADY-FETCHED `client.listInstances()` call — reuse the same call `scanServerImages` already makes for that server in the same tick, do not fetch instances a third time), **only if `inst.status === 'Running'`**: run `detectPackageManagerCommand()` via `execNonInteractive`, parse the detected `pm`; if `pm` is `null`, record `{ checkedAt, pending: null, available: false, os: '' }` and move on; otherwise run `updateCountCommand(pm)` via `execNonInteractive`, parse the count via `parseUpdateCount`; if the count parses, record `{ checkedAt, pending: count, available: true, os: pm }`; if it doesn't parse, record `{ checkedAt, pending: null, available: false, os: pm }`. Non-running instances get NO entry at all (not a `available: false` entry — simply absent from that server's `guestUpdates` map, since "not running" isn't the same signal as "checked and couldn't determine"). Any exception anywhere in one instance's probing (exec failure, VM guest agent not responding, network blip) is caught and that instance recorded as `{ checkedAt, pending: null, available: false, os: '' }` rather than aborting the rest of the server's or tick's scan.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/update-scanner.test.js`:

```js
test('tick records guest-update counts for running instances, skips stopped instances entirely, and marks undetectable package managers unavailable', async () => {
  const updatesStore = await store();
  const execResponses = {
    'web': { detect: '/usr/bin/apt-get\n', count: '5\n' },
    'alpine1': { detect: '/sbin/apk\n', count: '0\n' },
    'nixhost': { detect: 'NONE\n', count: null },
  };
  const client = {
    serverInfo: async () => ({ environment: { server_version: '6.5' } }),
    getCluster: async () => ({ enabled: false }),
    listInstances: async () => [
      { name: 'web', type: 'container', status: 'Running', config: {} },
      { name: 'alpine1', type: 'container', status: 'Running', config: {} },
      { name: 'nixhost', type: 'container', status: 'Running', config: {} },
      { name: 'stopped-one', type: 'container', status: 'Stopped', config: {} },
    ],
    execNonInteractive: async (name, command) => {
      const isDetect = command.some((c) => typeof c === 'string' && c.includes('command -v'));
      const r = execResponses[name];
      if (isDetect) return { returnCode: 0, stdout: r.detect };
      return { returnCode: 0, stdout: r.count ?? '' };
    },
  };
  const fetchRemoteImages = async () => [];
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
    fetchRemoteImages,
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.equal(snap.guestUpdates.s1.web.pending, 5);
  assert.equal(snap.guestUpdates.s1.web.available, true);
  assert.equal(snap.guestUpdates.s1.alpine1.pending, 0);
  assert.equal(snap.guestUpdates.s1.nixhost.available, false);
  assert.equal(snap.guestUpdates.s1.nixhost.pending, null);
  assert.equal('stopped-one' in snap.guestUpdates.s1, false); // not running -> no entry at all
});

test('an exec failure for one instance is caught and recorded unavailable, without blocking the rest of the tick', async () => {
  const updatesStore = await store();
  const client = {
    serverInfo: async () => ({ environment: { server_version: '6.5' } }),
    getCluster: async () => ({ enabled: false }),
    listInstances: async () => [
      { name: 'broken', type: 'virtual-machine', status: 'Running', config: {} },
      { name: 'fine', type: 'container', status: 'Running', config: {} },
    ],
    execNonInteractive: async (name) => { if (name === 'broken') throw new Error('guest agent not responding'); return { returnCode: 0, stdout: '/usr/bin/apt-get\n' }; },
  };
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
    fetchRemoteImages: async () => [],
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.equal(snap.guestUpdates.s1.broken.available, false);
  // 'fine''s detect call succeeded but its count call reuses the same always-detect-string mock, so it also
  // resolves through the detect branch here — the important assertion is that 'broken' failing didn't throw
  // out of the tick and didn't prevent 'fine' from getting SOME entry.
  assert.ok('fine' in snap.guestUpdates.s1);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/update-scanner.test.js`
Expected: FAIL — no guest-update scanning exists yet; `snap.guestUpdates.s1` is empty.

- [ ] **Step 3: Implement**

In `incus-control/lib/updateScanner.js`:

1. Add the import:

```js
import { detectPackageManagerCommand, packageManagerFromDetectOutput, updateCountCommand, parseUpdateCount } from './guestUpdateProbe.js';
```

2. Add a new function (sibling to `scanServerImages`) that scans one server's RUNNING instances for guest updates, given an already-fetched instance list (do not call `listInstances()` again — thread it in as a parameter from the caller):

```js
  async function scanServerGuestUpdates(client, instances, nowIso) {
    const result = {};
    for (const inst of instances) {
      if (inst.status !== 'Running') continue;
      try {
        const detect = await client.execNonInteractive(inst.name, detectPackageManagerCommand());
        const pm = packageManagerFromDetectOutput(detect.stdout);
        if (!pm) { result[inst.name] = { checkedAt: nowIso, pending: null, available: false, os: '' }; continue; }
        const countCmd = updateCountCommand(pm);
        const counted = await client.execNonInteractive(inst.name, countCmd);
        const pending = parseUpdateCount(counted.stdout);
        result[inst.name] = pending === null
          ? { checkedAt: nowIso, pending: null, available: false, os: pm }
          : { checkedAt: nowIso, pending, available: true, os: pm };
      } catch {
        result[inst.name] = { checkedAt: nowIso, pending: null, available: false, os: '' };
      }
    }
    return result;
  }
```

3. In `tick()`'s per-server loop, thread the instance list through to avoid a third `listInstances()` call. Find `scanServerImages`'s call site (it currently does its own `client.listInstances()` internally) and refactor MINIMALLY: since `scanServerImages` already fetches instances internally and this task must not restructure that function's already-tested internals beyond what's necessary, fetch instances ONCE in `tick()`'s loop body, pass them into a lightly-modified `scanServerImages(client, instances, nowIso)` (add `instances` as a new middle parameter, removing its own internal `client.listInstances()` call and the try/catch around it — since the caller now owns that fetch and its own failure handling), and also pass the same `instances` into the new `scanServerGuestUpdates(client, instances, nowIso)`. Structure:

```js
      const perServer = {};
      const perServerImages = {};
      const perServerGuestUpdates = {};
      for (const server of await listServers()) {
        perServer[server.id] = await scanOneServer(server, latestVersion, nowIso);
        try {
          const client = await clientFactory(server);
          let instances = [];
          try { instances = await client.listInstances(); instances = Array.isArray(instances) ? instances : []; } catch { instances = []; }
          perServerImages[server.id] = await scanServerImages(client, instances, nowIso);
          perServerGuestUpdates[server.id] = await scanServerGuestUpdates(client, instances, nowIso);
        } catch { perServerImages[server.id] = {}; perServerGuestUpdates[server.id] = {}; }
      }
      await updatesStore.saveDaemonScan(perServer);
      await updatesStore.saveImageScan(perServerImages);
      await updatesStore.saveGuestUpdateScan(perServerGuestUpdates);
```

Update `scanServerImages`'s own signature/body to accept `instances` as a parameter instead of fetching them itself (remove its internal `let instances; try { instances = await client.listInstances(); } catch { return result; }` block, replacing the loop's source with the passed-in `instances` parameter directly). This is a deliberate, necessary refactor of Phase 2's `scanServerImages` — the alternative (fetching instances 3 times per server per tick: once each in `scanServerImages`, once in the new guest-update function, plus daemon scanning's own client calls) is wasteful and this plan explicitly authorizes touching that function for this reason, unlike Phase 2's Task 4 which explicitly did NOT want `scanOneServer` restructured. Run the EXISTING `test/update-scanner.test.js` tests from Phase 2 (the ones covering `scanServerImages`'s behavior) as part of this task's own verification to confirm the refactor didn't change observable behavior — they should still pass unmodified, since they exercise `tick()` as a whole (which still ends up calling `scanServerImages` with a real instance list either way), not `scanServerImages` in isolation.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/update-scanner.test.js`
Expected: PASS — all tests, including Phase 2's pre-existing image-freshness tests (unmodified, still passing after the `scanServerImages` refactor) AND this task's 2 new guest-update tests.

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/updateScanner.js incus-control/test/update-scanner.test.js
git commit -m "feat(incus-control): guest-update pass in the daily update-scanner tick"
```

---

### Task 5: Wire guest-update data into the confidence engine's `maintenance` factor

**Files:**
- Modify: `incus-control/lib/confidenceEngine.js`
- Modify: `incus-control/lib/overview.js`
- Modify: `incus-control/routes/confidence.js`
- Modify: `incus-control/server.js` (thread `getUpdatesStore` into `confidenceRoutes`)
- Test: `incus-control/test/confidenceEngine.test.js` (append — and do NOT modify the existing `'confidence is deterministic...'` test, which must keep passing unchanged, proving the no-`guestUpdate` default path is untouched)

**Interfaces:**
- `calculateWorkloadConfidence({ instance, snapshots, host, guestUpdate, now })` — ONE new optional parameter, `guestUpdate` (shape: `{ pending: number|null, available: boolean, os: string, checkedAt: string } | undefined`). When `guestUpdate` is `undefined`/absent: **byte-identical output to today** — `factor('maintenance', 6, 'Guest maintenance telemetry is not yet connected; partial credit is used.', 'Connect update and maintenance telemetry.', false)`, unchanged. When `guestUpdate.available === false`: `factor('maintenance', 6, 'Guest maintenance data is unavailable for this workload.', 'Guest package manager could not be determined, or the instance is stopped.', false)` — same numeric credit as the current stub (6/10), different reason text since this is now a genuinely-attempted-but-inconclusive check rather than "not connected at all". When `guestUpdate.available === true && guestUpdate.pending === 0`: `factor('maintenance', 10, 'No pending package updates were found.', null)` — full credit. When `guestUpdate.available === true && guestUpdate.pending > 0`: scaled credit in 3 tiers (informed by real observed data — this cluster's own `uptimekuma-lab` had 29 pending): `pending < 5` → `factor('maintenance', 8, ...)`, `pending < 20` → `factor('maintenance', 6, ...)`, `pending >= 20` → `factor('maintenance', 3, ...)`, each with a reason string reporting the exact count (e.g. `` `${pending} pending package updates were found.` ``) and a recommendation to review/apply them.
- `evaluateServerConfidence(client, serverName, guestUpdatesByInstance = {})` (`lib/overview.js`) — one new optional parameter (a plain object, instance name → guest-update entry, for ONE server — already scoped/extracted by the caller, this function does not know about `serverId` or the store). Inside the existing `workloads` map, pass `guestUpdate: guestUpdatesByInstance[instance.name]` into `calculateWorkloadConfidence`. `summarizeServer` (which calls `evaluateServerConfidence` internally) needs NO changes — it automatically benefits since it reads the same `infrastructure`/`host` it already reads, and `calculateInfrastructureConfidence` already aggregates whatever `workloads[].confidence.score` contains.
- `confidenceRoutes({ getServerStore, clientFactory, getUpdatesStore })` (`routes/confidence.js`) — one new constructor param. Inside the route handler, before calling `evaluateServerConfidence`, fetch `const guestUpdatesByInstance = (await getUpdatesStore().snapshot()).guestUpdates[server.id] || {};` and pass it as the 3rd argument.
- `server.js` — the existing `app.use(confidenceRoutes({ getServerStore, clientFactory: resolvedClientFactory }));` call gains `getUpdatesStore: () => updatesStore`.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/confidenceEngine.test.js`:

```js
test('maintenance factor with no guestUpdate argument is byte-identical to the pre-Phase-3 stub (protects the exact-score test above)', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost });
  const maintenance = result.factors.find((f) => f.key === 'maintenance');
  assert.deepEqual(maintenance, { key: 'maintenance', label: 'Maintenance', earned: 6, maximum: 10, reason: 'Guest maintenance telemetry is not yet connected; partial credit is used.', recommendation: 'Connect update and maintenance telemetry.', available: false });
});

test('maintenance factor: unavailable guestUpdate keeps the same 6/10 credit but a different reason', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: false, pending: null, os: '' } });
  const maintenance = result.factors.find((f) => f.key === 'maintenance');
  assert.equal(maintenance.earned, 6);
  assert.equal(maintenance.available, false);
  assert.match(maintenance.reason, /unavailable/i);
});

test('maintenance factor: zero pending updates earns full credit', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: true, pending: 0, os: 'apt' } });
  const maintenance = result.factors.find((f) => f.key === 'maintenance');
  assert.equal(maintenance.earned, 10);
  assert.equal(maintenance.available, true);
});

test('maintenance factor: pending updates scale credit down in tiers', () => {
  const low = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: true, pending: 3, os: 'apt' } });
  const mid = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: true, pending: 12, os: 'apt' } });
  const high = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: true, pending: 29, os: 'apt' } }); // real observed count from this cluster
  assert.equal(low.factors.find((f) => f.key === 'maintenance').earned, 8);
  assert.equal(mid.factors.find((f) => f.key === 'maintenance').earned, 6);
  assert.equal(high.factors.find((f) => f.key === 'maintenance').earned, 3);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/confidenceEngine.test.js`
Expected: the first NEW test PASSES immediately (current behavior already matches, since no code has changed yet) — this is expected and fine, it exists to LOCK IN the current behavior before you touch anything. The other 3 new tests FAIL (no `guestUpdate`-aware logic exists yet).

- [ ] **Step 3: Implement**

In `incus-control/lib/confidenceEngine.js`, change `calculateWorkloadConfidence`'s signature from:

```js
export function calculateWorkloadConfidence({ instance = {}, snapshots = [], host = {}, now = Date.now() } = {}) {
```

to:

```js
export function calculateWorkloadConfidence({ instance = {}, snapshots = [], host = {}, guestUpdate, now = Date.now() } = {}) {
```

Replace the existing hardcoded line:

```js
  const maintenance = factor('maintenance', 6, 'Guest maintenance telemetry is not yet connected; partial credit is used.', 'Connect update and maintenance telemetry.', false);
```

with:

```js
  const maintenance = !guestUpdate
    ? factor('maintenance', 6, 'Guest maintenance telemetry is not yet connected; partial credit is used.', 'Connect update and maintenance telemetry.', false)
    : !guestUpdate.available
      ? factor('maintenance', 6, 'Guest maintenance data is unavailable for this workload.', 'Guest package manager could not be determined, or the instance is stopped.', false)
      : guestUpdate.pending === 0
        ? factor('maintenance', 10, 'No pending package updates were found.')
        : guestUpdate.pending < 5
          ? factor('maintenance', 8, `${guestUpdate.pending} pending package updates were found.`, 'Review and apply pending guest package updates when convenient.')
          : guestUpdate.pending < 20
            ? factor('maintenance', 6, `${guestUpdate.pending} pending package updates were found.`, 'Schedule time to apply pending guest package updates.')
            : factor('maintenance', 3, `${guestUpdate.pending} pending package updates were found.`, 'This workload has a significant backlog of pending guest package updates — plan to apply them.');
```

In `incus-control/lib/overview.js`, change `evaluateServerConfidence`'s signature from:

```js
export async function evaluateServerConfidence(client, serverName) {
```

to:

```js
export async function evaluateServerConfidence(client, serverName, guestUpdatesByInstance = {}) {
```

And inside the `workloads` map, change:

```js
    const confidence = calculateWorkloadConfidence({ instance, snapshots, host });
```

to:

```js
    const confidence = calculateWorkloadConfidence({ instance, snapshots, host, guestUpdate: guestUpdatesByInstance[instance.name] });
```

In `incus-control/routes/confidence.js`, change the constructor signature and route handler:

```js
export function confidenceRoutes({ getServerStore, clientFactory, getUpdatesStore }) {
  const router = Router();
  router.get('/api/servers/:serverId/confidence', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    const guestUpdatesByInstance = (await getUpdatesStore().snapshot()).guestUpdates[server.id] || {};
    const { infrastructure, workloads } = await evaluateServerConfidence(client, server.name, guestUpdatesByInstance);
    res.json({ infrastructure, workloads });
  }));
  return router;
}
```

In `incus-control/server.js`, find `app.use(confidenceRoutes({ getServerStore, clientFactory: resolvedClientFactory }));` and add `getUpdatesStore: () => updatesStore`:

```js
  app.use(confidenceRoutes({ getServerStore, clientFactory: resolvedClientFactory, getUpdatesStore: () => updatesStore }));
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/confidenceEngine.test.js`
Expected: PASS (all tests, including the original exact-`96`-score test — unmodified, still passing — and the 4 new ones)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail — pay particular attention to any test file with "confidence" or "overview" in its name, since this task changes two widely-used functions.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/confidenceEngine.js incus-control/lib/overview.js incus-control/routes/confidence.js incus-control/server.js incus-control/test/confidenceEngine.test.js
git commit -m "feat(incus-control): wire guest-update data into the confidence engine's maintenance factor"
```

---

### Task 6: On-demand single-instance re-check route

**Files:**
- Modify: `incus-control/routes/instances.js` (add the new route, alongside the existing `POST .../action` route)
- Modify: `incus-control/server.js` (thread `updatesStore` into `instanceRoutes`'s construction)
- Test: `incus-control/test/instances-api.test.js` (append)

**Interfaces:**
- `instanceRoutes({ getServerStore, clientFactory, getUpdatesStore })` — one new constructor param.
- `POST /api/servers/:serverId/instances/:name/check-updates` — `operator` role (matching the existing `POST .../action` route's role, per the Global Constraints). Looks up the instance's current status via `client.getInstance(name)` (already an existing client method) — if not `Running`, respond `400 { error: 'instance is not running' }` without executing anything. Otherwise runs the SAME detect-then-count probe as the daily tick (reusing `detectPackageManagerCommand`/`packageManagerFromDetectOutput`/`updateCountCommand`/`parseUpdateCount` from `lib/guestUpdateProbe.js` and `client.execNonInteractive`), builds the same entry shape the tick produces, persists it via `updatesStore.saveGuestUpdateEntry(serverId, name, entry)` (the single-entry upsert from Task 3 — critically NOT `saveGuestUpdateScan`, which would wipe every other cached entry for that server), and responds `200` with the fresh entry.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/instances-api.test.js` (read the file first to match its existing `makeApp`/`loggedInAgent` usage style exactly):

```js
test('POST .../check-updates runs the probe for a running instance and upserts the store', async () => {
  const calls = [];
  const factory = async () => ({
    getInstance: async (n) => ({ name: n, status: 'Running' }),
    execNonInteractive: async (name, command) => {
      calls.push(command);
      if (command.some((c) => typeof c === 'string' && c.includes('command -v'))) return { returnCode: 0, stdout: '/usr/bin/apt-get\n' };
      return { returnCode: 0, stdout: '4\n' };
    },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances/web/check-updates`);
  assert.equal(res.status, 200);
  assert.equal(res.body.pending, 4);
  assert.equal(res.body.available, true);
  assert.equal(calls.length, 2); // detect + count
  const updates = await ad.get('/api/updates');
  assert.equal(updates.body.guestUpdates[srv.body.id].web.pending, 4);
});

test('POST .../check-updates on a stopped instance returns 400 without executing anything', async () => {
  const calls = [];
  const factory = async () => ({ getInstance: async (n) => ({ name: n, status: 'Stopped' }), execNonInteractive: async (...a) => { calls.push(a); return { returnCode: 0, stdout: '' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances/web/check-updates`);
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test('POST .../check-updates is operator-role (viewer forbidden)', async () => {
  const factory = async () => ({ getInstance: async (n) => ({ name: n, status: 'Running' }), execNonInteractive: async () => ({ returnCode: 0, stdout: '' }) });
  const { app } = await makeApp({ clientFactory: factory, users: [{ username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.post(`/api/servers/${srv.body.id}/instances/web/check-updates`);
  assert.equal(res.status, 403);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — the route doesn't exist (404s).

- [ ] **Step 3: Implement**

In `incus-control/routes/instances.js`:

1. Add the import: `import { detectPackageManagerCommand, packageManagerFromDetectOutput, updateCountCommand, parseUpdateCount } from '../lib/guestUpdateProbe.js';`
2. Change the `instanceRoutes` constructor signature to accept `getUpdatesStore`.
3. Add the new route, near the existing `POST .../action` route:

```js
  router.post('/api/servers/:serverId/instances/:name/check-updates', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    if (!inst || inst.status !== 'Running') return res.status(400).json({ error: 'instance is not running' });
    const nowIso = new Date().toISOString();
    const detect = await c.execNonInteractive(req.params.name, detectPackageManagerCommand());
    const pm = packageManagerFromDetectOutput(detect.stdout);
    let entry;
    if (!pm) {
      entry = { checkedAt: nowIso, pending: null, available: false, os: '' };
    } else {
      const counted = await c.execNonInteractive(req.params.name, updateCountCommand(pm));
      const pending = parseUpdateCount(counted.stdout);
      entry = pending === null ? { checkedAt: nowIso, pending: null, available: false, os: pm } : { checkedAt: nowIso, pending, available: true, os: pm };
    }
    await getUpdatesStore().saveGuestUpdateEntry(req.params.serverId, req.params.name, entry);
    res.json(entry);
  }));
```

In `incus-control/server.js`, find `app.use(instanceRoutes({ getServerStore, clientFactory: resolvedClientFactory }));` and add `getUpdatesStore: () => updatesStore`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: PASS (all tests, including the 3 new ones)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/instances.js incus-control/server.js incus-control/test/instances-api.test.js
git commit -m "feat(incus-control): on-demand guest-update re-check route"
```

---

### Task 7: UI — Updates-center guest-update table, drawer pending count + "Check now" button

**Files:**
- Modify: `incus-control/public/app.js` (`loadUpdatesCenter()`, `openInstanceDrawer`/`renderDrawerConfidence` area)
- Modify: `incus-control/public/index.html` (a small "Check now" button near the drawer's confidence factors)
- Test: `incus-control/test/updates-ui.test.js` (append)

**Interfaces:**
- Extends `loadUpdatesCenter()` (already reading `data.images` from Phase 2) to also read `data.guestUpdates` (same nested shape) and render it into the REMAINING placeholder panel, `#center-actions` (the only one left after Phase 2 filled `#center-health`) — replacing its "Guest package update counts will appear here in a later update." text entirely with a real table (Server, Instance, Package manager, Pending, Status columns; only instances with an entry are shown, since non-running instances have none at all per Task 4's design — no separate "not scanned" filtering needed). Add one more `centerMetric(...)` card to the overview grid: `centerMetric('Instances with pending updates', String(count), 'Guest package updates available')`.
- Adds a small "Check now" button near the drawer's Maintenance confidence-factor row (the `#drawer-confidence-factors` list already renders a generic row per factor via `renderDrawerConfidence` — this task adds a SEPARATE small button element near/below that list, not a change to the generic per-factor rendering loop, since singling out one factor row for a button would require restructuring that loop's generic rendering). Clicking it calls `POST /api/servers/:id/instances/:name/check-updates` for the currently-open instance, then re-fetches and re-renders that instance's confidence (`GET /api/servers/:id/confidence` already exists and is presumably already used somewhere to populate `renderDrawerConfidence` — read the current drawer-opening code to confirm exactly how confidence data reaches `renderDrawerConfidence` today, and reuse that same path to refresh after the check, rather than inventing a new one).

- [ ] **Step 1: Write the failing test**

Append to `incus-control/test/updates-ui.test.js`:

```js
test('loadUpdatesCenter renders guest-update data and the epic\'s last placeholder is gone', () => {
  assert.match(js, /pending updates/i);
  assert.doesNotMatch(js, /Guest package update counts will appear here in a later update\./);
});

test('instance drawer has a "Check now" control wired to the on-demand re-check route', () => {
  assert.match(js, /check-updates/);
  assert.match(html, /check.*now/i);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/updates-ui.test.js`
Expected: FAIL — none of this exists yet.

- [ ] **Step 3: Implement**

Read `loadUpdatesCenter()`'s current full body first (now containing both the daemon-version and image-freshness sections from Phases 1-2), and read `openInstanceDrawer`/`renderDrawerConfidence` and whatever code currently calls `GET /api/servers/:id/confidence` to populate the drawer, so this task's additions match the exact existing wiring (which function actually fetches confidence data and when — this may be `renderDrawerConfidence` itself, or a caller of it; confirm before writing the "Check now" handler so it refreshes the RIGHT thing).

Extend `loadUpdatesCenter()`:
1. Read `data.guestUpdates` (default `{}`).
2. Flatten into rows; count entries where `available && pending > 0`.
3. Add the new `centerMetric('Instances with pending updates', ...)` card to the existing overview grid.
4. Replace `#center-actions`'s current placeholder assignment with a new table, following the exact same `center-table-wrap`/escaping/server-name-resolution conventions as the two existing tables in this function. Columns: Server, Instance, Package manager, Pending, Status (`available` false → "unavailable"; `pending === 0` → "current"; `pending > 0` → "outdated"). Empty state: `<tr><td colspan="5" class="center-empty">No instances scanned yet.</td></tr>`.

Add the "Check now" button: in `public/index.html`, add a small button near the confidence factors area in the drawer markup (e.g. `<button type="button" id="drawer-check-updates" class="ghost compact">Check now</button>`) — place it sensibly relative to `#drawer-confidence-factors` based on what you find when reading the current markup.

In `public/app.js`, add a click handler for `#drawer-check-updates` (wire it once, near other drawer-button wiring, not inside `openInstanceDrawer` itself) that:
1. Reads `selectedInstance`/`currentServer` (the drawer's existing state, already used elsewhere in this file for the currently-open instance).
2. `await api('POST', \`/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/check-updates\`)`.
3. On success, re-fetches confidence data and calls `renderDrawerConfidence(selectedInstance)` again (matching whatever the existing fetch-and-render path for that function actually is) so the Maintenance factor row updates immediately without closing/reopening the drawer.
4. On failure (e.g. 400 because the instance isn't running), show a brief inline message near the button rather than a blocking `alert()`, matching this codebase's general preference for inline error text over `alert()` where an existing pattern for that exists nearby — if no such pattern is nearby in this specific area, a plain `alert(e.message)` is acceptable as a fallback (check what `#drawer-primary-action`'s or a similarly-placed button's existing error handling looks like, if any, and match it).

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/updates-ui.test.js`
Expected: valid syntax; PASS (all tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/app.js incus-control/public/index.html incus-control/test/updates-ui.test.js
git commit -m "feat(incus-control): guest-update table in the Updates center + drawer Check-now button"
```

---

### Task 8: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build `incus-control:vNN` (next number after whatever is currently live — `:v59` as of Phase 2), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Open the panel (hard-reload), open the **Updates** center, confirm the guest-update table renders with real data (the daily tick's immediate on-start run should populate it right away, matching Phases 1-2's observed behavior). Open a running instance's drawer, confirm the Maintenance confidence factor now shows a real reason (not "not yet connected"), and confirm the "Check now" button triggers a visible update. This is a good moment to verify against `uptimekuma-lab` specifically, since this plan's research already established it has 29 real pending updates — a strong, concrete signal that the whole pipeline is working end-to-end on live data, not just returning zeros.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Update Awareness epic is now fully COMPLETE across all 3 phases (daemon version, image freshness, guest package updates), shipped on `:vNN`. Note the `dnf` code path is unverified against real infrastructure. Note this closes out Milestone 4's Update Awareness sub-project; remaining Milestone 4 items (per earlier memory) are deployment templates and automation run history.
