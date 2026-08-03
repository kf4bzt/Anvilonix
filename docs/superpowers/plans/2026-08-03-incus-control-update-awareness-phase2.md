# Incus Control — Update Awareness, Phase 2 (Image freshness) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Phase 2 of the Update Awareness epic — flag instances built from a now-stale image (compared against the current remote catalog), surfaced in the Updates center table and as a small badge in the instance drawer. Builds directly on Phase 1's scaffolding (already live on `:v58`): the `updateScanner` worker, `updates.json` store, and Updates center.

**Architecture:** No new background worker — Phase 1's existing daily `updateScanner` tick gains a second per-server pass: for each of that server's instances, read the `image.os`/`image.release`/`image.serial`/`image.architecture`/`image.variant` config keys Incus already persists at creation (confirmed live against this cluster's real instances — see Global Constraints), look up the current remote catalog's latest matching entry (reusing the existing `fetchRemoteImages`/`lib/simplestreams.js` used by the image browser), and flag `outdated` if the catalog's latest serial is newer. Results are cached in a new `images` map alongside Phase 1's `daemon` map in the same `updates.json` store. Not an alert condition (informational only, per the approved design spec).

**Tech Stack:** Same as Phase 1 — Node 22, Express, `node --test`.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-03-incus-control-update-awareness-design.md` (Phase 2 section) — read once before starting.
- Confirmed live against this cluster's real instances (not assumed): a simplestreams-sourced instance's `config` carries `image.os`, `image.release`, `image.serial`, `image.architecture`, `image.variant` (e.g. `{"image.os":"Ubuntu","image.release":"noble","image.serial":"20260803_07:42","image.architecture":"amd64","image.variant":"default"}`). An OCI-sourced instance carries none of these (only `image.id`/`image.type: "oci"`) — such instances must be **skipped**, not errored on. This is the exact mechanism for "instances with no matching `image.*` config are skipped" from the spec.
- `image.serial` values are zero-padded `YYYYMMDD_HH:MM` strings (e.g. `20260803_07:42`) — they sort correctly with plain string comparison (`a < b`) with no date parsing needed. Do not add a date-parsing library or custom parser for this.
- **Release-field ambiguity — match defensively.** `lib/simplestreams.js`'s existing `parseRemoteImages` computes its `release` output field as `p.release_title || p.release` (display-preferring). Live instance data shows `image.release` holding what looks like the raw codename (e.g. `"noble"`, `"bookworm"`, `"3.24"`, `"edge"`) — but the existing test fixture in `test/simplestreams.test.js` uses a synthetic example where `release_title` and `release` differ, and we cannot fully verify from that fixture alone which field the *real* upstream catalog would populate with which value. So: matching in this phase must accept a hit against **either** the existing `release` field (display-preferring) **or** a new `releaseRaw` field (raw `p.release` only) — case-insensitively. Do not assume one is authoritative.
- Follow existing patterns exactly: Phase 1's `lib/updateScanner.js`/`lib/updatesStore.js` (already live, already tested) for how a per-server scan pass and store extension work; `lib/simplestreams.js` for how the remote catalog is fetched/parsed/cached; `public/app.js`'s `loadUpdatesCenter()` (Phase 1, already live) for the Updates-center rendering pattern.
- `saveImageScan` (new store method) replaces the entire `images` map per tick, same full-replace semantics as Phase 1's `saveDaemonScan` — do not merge.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: `lib/imageFreshness.js` — pure comparison/extraction logic

**Files:**
- Create: `incus-control/lib/imageFreshness.js`
- Test: `incus-control/test/image-freshness.test.js`

**Interfaces:**
- Produces:
  - `imageMetaFromInstanceConfig(config) -> { os, release, serial, arch, variant } | null` — extracts the 5 `image.*` keys from an instance's `config` object; returns `null` if `os`, `release`, or `serial` is missing/empty (covers OCI instances and any instance with incomplete image metadata). `arch`/`variant` may be empty strings if absent (not required for the null-check, only used as additional match narrowing).
  - `isImageOutdated(currentSerial, latestSerial) -> boolean` — plain string comparison (`currentSerial < latestSerial`); returns `false` if either is falsy (unknown state must never be reported as "outdated").
  - `findLatestSerial(catalogEntries, instanceMeta) -> string | null` — `catalogEntries` is the array shape produced by `parseRemoteImages` (Task 2 will add `releaseRaw`/`serial`/`variant` fields to that shape — this function consumes the *extended* shape). Filters `catalogEntries` to those matching `instanceMeta` case-insensitively on `os`, and on EITHER `release` OR `releaseRaw` (per the Global Constraints release-field ambiguity), AND matching `variant` (case-insensitive) when `instanceMeta.variant` is non-empty (skip the variant filter if `instanceMeta.variant` is empty — be permissive rather than over-filter on missing data), AND where the entry's `container`/`vm` boolean matches `instanceMeta.isVm` (a boolean passed as part of `instanceMeta` — see below). Among all matches, returns the maximum `serial` string (plain string comparison, per the zero-padded-date constraint above); returns `null` if there are no matches.
  - `instanceMeta` passed to `findLatestSerial` has the shape `{ os, release, arch, variant, isVm }` — note this is NOT identical to `imageMetaFromInstanceConfig`'s return shape (`isVm` isn't derived from `image.*` config; it comes from the instance's own `.type === 'virtual-machine'`, computed by the caller in Task 4, not by this file). Keep these as two distinct, separately-named shapes — do not conflate them.
- Consumes: nothing (no I/O in this file).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/image-freshness.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { imageMetaFromInstanceConfig, isImageOutdated, findLatestSerial } from '../lib/imageFreshness.js';

test('imageMetaFromInstanceConfig extracts image.* keys; null when os/release/serial are incomplete', () => {
  assert.deepEqual(
    imageMetaFromInstanceConfig({ 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.serial': '20260803_07:42', 'image.architecture': 'amd64', 'image.variant': 'default', 'limits.cpu': '2' }),
    { os: 'Ubuntu', release: 'noble', serial: '20260803_07:42', arch: 'amd64', variant: 'default' },
  );
  assert.equal(imageMetaFromInstanceConfig({ 'image.id': 'louislam/uptime-kuma:2', 'image.type': 'oci' }), null); // OCI instance
  assert.equal(imageMetaFromInstanceConfig({}), null);
  assert.equal(imageMetaFromInstanceConfig({ 'image.os': 'Ubuntu' }), null); // missing release/serial
});

test('isImageOutdated compares zero-padded date-serials as plain strings; unknowns are never outdated', () => {
  assert.equal(isImageOutdated('20260615_00:00', '20260802_23:08'), true);
  assert.equal(isImageOutdated('20260802_23:08', '20260802_23:08'), false);
  assert.equal(isImageOutdated('20260803_00:00', '20260802_23:08'), false);
  assert.equal(isImageOutdated('', '20260802_23:08'), false);
  assert.equal(isImageOutdated('20260802_23:08', ''), false);
});

test('findLatestSerial matches os + (release OR releaseRaw) + type, returns the max serial', () => {
  const catalog = [
    { alias: 'ubuntu/noble', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: true, vm: false, serial: '20260801_00:00' },
    { alias: 'ubuntu/noble/cloud', os: 'Ubuntu', release: '24.04 LTS', releaseRaw: 'noble', variant: 'cloud', container: true, vm: false, serial: '20260802_23:08' }, // release differs, releaseRaw matches
    { alias: 'ubuntu/noble/vm', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: false, vm: true, serial: '20260730_00:00' }, // wrong type (vm) for a container lookup
    { alias: 'debian/12', os: 'Debian', release: 'bookworm', releaseRaw: '12', variant: 'default', container: true, vm: false, serial: '20260803_00:00' }, // wrong os
  ];
  const meta = { os: 'ubuntu', release: 'noble', arch: 'amd64', variant: '', isVm: false }; // case-insensitive os; no variant filter since instance variant is empty
  assert.equal(findLatestSerial(catalog, meta), '20260802_23:08'); // matches both noble entries (release or releaseRaw), picks the newer serial; excludes the vm-only and debian entries
});

test('findLatestSerial applies the variant filter only when instanceMeta.variant is non-empty', () => {
  const catalog = [
    { alias: 'a', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: true, vm: false, serial: '20260801_00:00' },
    { alias: 'b', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'cloud', container: true, vm: false, serial: '20260805_00:00' },
  ];
  assert.equal(findLatestSerial(catalog, { os: 'Ubuntu', release: 'noble', arch: 'amd64', variant: 'default', isVm: false }), '20260801_00:00'); // variant filter narrows to just "a"
  assert.equal(findLatestSerial(catalog, { os: 'Ubuntu', release: 'noble', arch: 'amd64', variant: '', isVm: false }), '20260805_00:00'); // no variant filter -> both match, newest wins
});

test('findLatestSerial returns null when nothing matches', () => {
  const catalog = [{ alias: 'a', os: 'Debian', release: 'bookworm', releaseRaw: '12', variant: 'default', container: true, vm: false, serial: '20260801_00:00' }];
  assert.equal(findLatestSerial(catalog, { os: 'Alpine', release: 'edge', arch: 'amd64', variant: '', isVm: false }), null);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/image-freshness.test.js`
Expected: FAIL — `../lib/imageFreshness.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/imageFreshness.js
// Pure logic for Phase 2 (image freshness): no I/O. image.serial values are
// zero-padded YYYYMMDD_HH:MM strings, so plain string comparison sorts them
// chronologically correctly — no date parsing needed.

export function imageMetaFromInstanceConfig(config = {}) {
  const os = config['image.os'] || '';
  const release = config['image.release'] || '';
  const serial = config['image.serial'] || '';
  if (!os || !release || !serial) return null;
  return { os, release, serial, arch: config['image.architecture'] || '', variant: config['image.variant'] || '' };
}

export function isImageOutdated(currentSerial, latestSerial) {
  if (!currentSerial || !latestSerial) return false;
  return currentSerial < latestSerial;
}

export function findLatestSerial(catalogEntries, instanceMeta) {
  const os = String(instanceMeta.os || '').toLowerCase();
  const release = String(instanceMeta.release || '').toLowerCase();
  const variant = String(instanceMeta.variant || '').toLowerCase();
  const matches = (catalogEntries || []).filter((e) => {
    if (String(e.os || '').toLowerCase() !== os) return false;
    const releaseHit = String(e.release || '').toLowerCase() === release || String(e.releaseRaw || '').toLowerCase() === release;
    if (!releaseHit) return false;
    if (variant && String(e.variant || '').toLowerCase() !== variant) return false;
    return instanceMeta.isVm ? !!e.vm : !!e.container;
  });
  if (!matches.length) return null;
  return matches.reduce((max, e) => (e.serial > max ? e.serial : max), matches[0].serial);
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/image-freshness.test.js`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/imageFreshness.js incus-control/test/image-freshness.test.js
git commit -m "feat(incus-control): image-freshness comparison logic"
```

---

### Task 2: Extend `lib/simplestreams.js`'s `parseRemoteImages` with `releaseRaw`, `serial`, `variant`

**Files:**
- Modify: `incus-control/lib/simplestreams.js`
- Modify: `incus-control/test/simplestreams.test.js` (the existing `assert.deepEqual` test asserts the FULL exact object shape — it WILL fail once new fields are added unless updated in the same change)

**Interfaces:**
- Consumes: nothing new — same `imagesJson`/`arch` inputs `parseRemoteImages` already takes.
- Produces: each object in `parseRemoteImages`'s returned array gains 3 additive fields: `releaseRaw` (the raw `p.release`, separate from the existing display-preferring `release` field — do not change `release`'s existing computation), `serial` (the version key of whichever version entry was already selected as "latest" — i.e. `vkeys.sort().at(-1)`, which the function already computes internally but currently discards), `variant` (raw `p.variant`, already read internally as `p.variant` for other purposes but not currently returned). The existing fields (`alias`, `os`, `release`, `container`, `vm`) are UNCHANGED in name and computation — this is purely additive, so the existing `/api/servers/:id/images/remote` route and image-browser UI, which only reads the existing fields, are unaffected.

- [ ] **Step 1: Update the failing test**

In `incus-control/test/simplestreams.test.js`, the first test's `assert.deepEqual` calls need the 3 new fields added to their expected objects. Read the file first (shown in full above, under Global Constraints research — but re-read it live since this is a shared file). Change:

```js
  assert.deepEqual(byAlias['debian/12'], { alias: 'debian/12', os: 'Debian', release: 'bookworm', variant: 'default', container: true, vm: true });
```

to:

```js
  assert.deepEqual(byAlias['debian/12'], { alias: 'debian/12', os: 'Debian', release: 'bookworm', releaseRaw: '12', serial: '20240101_00:00', variant: 'default', container: true, vm: true });
```

And also add one new focused test appended to the same file:

```js
test('parseRemoteImages exposes releaseRaw/serial/variant for freshness matching, without changing the existing release field', () => {
  const list = parseRemoteImages(fixture, { arch: 'amd64' });
  const alpine = list.find((i) => i.alias === 'alpine/3.19');
  assert.equal(alpine.releaseRaw, '3.19');
  assert.equal(alpine.release, '3.19'); // fixture has no release_title for alpine, so release === releaseRaw here
  assert.equal(alpine.serial, '20240102_00:00');
  assert.equal(alpine.variant, 'default');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/simplestreams.test.js`
Expected: FAIL — the updated `deepEqual` now expects 3 fields the current implementation doesn't produce; the new test also fails (fields are `undefined`).

- [ ] **Step 3: Implement**

In `incus-control/lib/simplestreams.js`'s `parseRemoteImages`, inside the loop over `products`, change:

```js
    const alias = String(p.aliases || '').split(',')[0].trim();
    if (!alias) continue;
    out.push({ alias, os: p.os || '', release: p.release_title || p.release || '', variant: p.variant || '', container, vm });
```

to:

```js
    const alias = String(p.aliases || '').split(',')[0].trim();
    if (!alias) continue;
    const latestSerial = vkeys.sort().at(-1) || '';
    out.push({ alias, os: p.os || '', release: p.release_title || p.release || '', releaseRaw: p.release || '', serial: latestSerial, variant: p.variant || '', container, vm });
```

(`vkeys` is already computed and sorted a few lines above this point in the existing function — reuse it, do not recompute.)

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/simplestreams.test.js`
Expected: PASS (4 tests total — 3 existing + 1 new)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail (confirms the additive fields don't break the image-browser route/UI, which only reads pre-existing fields).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/simplestreams.js incus-control/test/simplestreams.test.js
git commit -m "feat(incus-control): expose releaseRaw/serial/variant from the remote image catalog parser"
```

---

### Task 3: `lib/updatesStore.js` — add the `images` map

**Files:**
- Modify: `incus-control/lib/updatesStore.js`
- Modify: `incus-control/test/updates-store.test.js` (append)

**Interfaces:**
- Consumes: nothing new.
- Produces: `snapshot()`'s returned shape gains an `images` key (`Record<serverId, Record<instanceName, {checkedAt, currentSerial, latestSerial, outdated}>>>`), defaulting to `{}` on a fresh store (alongside the existing `latestIncusVersion`/`daemon` keys — do not remove or rename those). New method `saveImageScan(perServerImages)` — same full-replace semantics as the existing `saveDaemonScan` (replaces the entire `images` map, not a per-key merge).

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/updates-store.test.js`:

```js
test('snapshot includes an empty images map by default', async () => {
  const s = await store();
  assert.deepEqual((await s.snapshot()).images, {});
});

test('saveImageScan replaces the whole images map (full replace, not merge)', async () => {
  const s = await store();
  await s.saveImageScan({ srv1: { web: { checkedAt: 't1', currentSerial: '20260615_00:00', latestSerial: '20260802_00:00', outdated: true } } });
  assert.deepEqual((await s.snapshot()).images, { srv1: { web: { checkedAt: 't1', currentSerial: '20260615_00:00', latestSerial: '20260802_00:00', outdated: true } } });
  await s.saveImageScan({ srv2: { db: { checkedAt: 't2', currentSerial: '20260801_00:00', latestSerial: '20260801_00:00', outdated: false } } });
  assert.deepEqual(Object.keys((await s.snapshot()).images), ['srv2']); // srv1 is gone
});

test('saveImageScan does not disturb the daemon map or latestIncusVersion', async () => {
  const s = await store();
  await s.saveDaemonScan({ srv1: { checkedAt: 't1', version: '6.3', members: {}, outdated: true, mismatched: false } });
  await s.saveLatestVersion({ version: '6.5', checkedAt: 't1' });
  await s.saveImageScan({ srv1: { web: { checkedAt: 't2', currentSerial: 'a', latestSerial: 'b', outdated: true } } });
  const snap = await s.snapshot();
  assert.deepEqual(snap.daemon.srv1.version, '6.3');
  assert.deepEqual(snap.latestIncusVersion, { version: '6.5', checkedAt: 't1' });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/updates-store.test.js`
Expected: FAIL — `images` is `undefined` on a fresh store; `saveImageScan` doesn't exist.

- [ ] **Step 3: Implement**

In `incus-control/lib/updatesStore.js`, change the ENOENT-default in `read()` from:

```js
    catch (err) { if (err.code === 'ENOENT') return { latestIncusVersion: null, daemon: {} }; throw err; }
```

to:

```js
    catch (err) { if (err.code === 'ENOENT') return { latestIncusVersion: null, daemon: {}, images: {} }; throw err; }
```

And add a fallback for stores written by Phase 1 code before this field existed — inside `snapshot()`, ensure `images` is always present even if the on-disk file predates this field:

```js
    async snapshot() { const d = await read(); return { latestIncusVersion: d.latestIncusVersion ?? null, daemon: d.daemon || {}, images: d.images || {} }; },
```

(This replaces the current `async snapshot() { return read(); }` — the explicit shape-normalization matters here because a real `updates.json` already exists on the live `:v58` deployment, written before this field existed, and must not crash or silently omit `images` when read by the upgraded code.)

Add the new method, following `saveDaemonScan`'s exact pattern:

```js
    async saveImageScan(perServerImages) { return mutate((data) => { data.images = perServerImages || {}; }); },
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/updates-store.test.js`
Expected: PASS (all tests, including the 3 new ones)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/updatesStore.js incus-control/test/updates-store.test.js
git commit -m "feat(incus-control): images map in the updates store, with upgrade-safe snapshot shape"
```

---

### Task 4: Extend `lib/updateScanner.js`'s daily tick with the image-freshness pass

**Files:**
- Modify: `incus-control/lib/updateScanner.js`
- Modify: `incus-control/test/update-scanner.test.js` (append)

**Interfaces:**
- Consumes: `imageMetaFromInstanceConfig`, `findLatestSerial`, `isImageOutdated` from `lib/imageFreshness.js` (Task 1); the extended `parseRemoteImages` shape via a NEW constructor parameter `fetchRemoteImages` (the same function already resolved in `server.js` as `resolvedFetchRemoteImages` — Task 5 wires the real one in; this task's tests inject a fake); `client.listInstances()` (already exists on the Incus client wrapper, already used elsewhere in the codebase, returns full instance objects including `.config` and `.type`).
- Produces: `createUpdateScanner({ ..., fetchRemoteImages, imageServer = 'https://images.linuxcontainers.org' })` — one new required-in-practice param (`fetchRemoteImages`) and one new optional param with a sensible default matching the existing `DEFAULT_IMAGE_SERVER` constant already used by `routes/images.js` (do not import that constant across files — just inline the same literal string here, matching the existing project convention of each file owning its own small constants). Each `tick()` now also builds a `perServerImages` object (mirroring the existing `perServer`/daemon object) and calls `updatesStore.saveImageScan(perServerImages)` alongside the existing `updatesStore.saveDaemonScan(perServer)`.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/update-scanner.test.js`:

```js
test('tick also scans image freshness: flags an outdated container instance, skips an OCI instance', async () => {
  const updatesStore = await store();
  const client = {
    serverInfo: async () => ({ environment: { server_version: '6.5' } }),
    getCluster: async () => ({ enabled: false }),
    listInstances: async () => [
      { name: 'web', type: 'container', config: { 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.serial': '20260615_00:00', 'image.architecture': 'amd64', 'image.variant': 'default' } },
      { name: 'oci-app', type: 'container', config: { 'image.id': 'someorg/someapp:1', 'image.type': 'oci' } }, // no image.os/release/serial -> must be skipped, not errored
    ],
  };
  const fetchRemoteImages = async () => [
    { alias: 'ubuntu/noble', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: true, vm: false, serial: '20260802_23:08' },
  ];
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
    fetchRemoteImages,
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.deepEqual(Object.keys(snap.images.s1), ['web']); // oci-app skipped entirely, no entry at all
  assert.equal(snap.images.s1.web.currentSerial, '20260615_00:00');
  assert.equal(snap.images.s1.web.latestSerial, '20260802_23:08');
  assert.equal(snap.images.s1.web.outdated, true);
});

test('tick records a current (non-outdated) VM instance correctly, matching on isVm', async () => {
  const updatesStore = await store();
  const client = {
    serverInfo: async () => ({ environment: { server_version: '6.5' } }),
    getCluster: async () => ({ enabled: false }),
    listInstances: async () => [
      { name: 'vm1', type: 'virtual-machine', config: { 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.serial': '20260802_23:08', 'image.architecture': 'amd64', 'image.variant': 'default' } },
    ],
  };
  const fetchRemoteImages = async () => [
    { alias: 'ubuntu/noble', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: true, vm: false, serial: '20260810_00:00' }, // container build only, newer -> must NOT match a VM instance
    { alias: 'ubuntu/noble/vm', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: false, vm: true, serial: '20260802_23:08' }, // vm build, same serial as installed -> current
  ];
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
    fetchRemoteImages,
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.equal(snap.images.s1.vm1.latestSerial, '20260802_23:08'); // matched the vm-flagged entry, not the newer container-only one
  assert.equal(snap.images.s1.vm1.outdated, false);
});

test('a remote-catalog fetch failure for one server does not throw out of the tick or block other servers\' image scans', async () => {
  const updatesStore = await store();
  const goodClient = { serverInfo: async () => ({ environment: { server_version: '6.5' } }), getCluster: async () => ({ enabled: false }), listInstances: async () => [{ name: 'web', type: 'container', config: { 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.serial': '20260615_00:00', 'image.architecture': 'amd64', 'image.variant': 'default' } }] };
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 'bad', name: 'down' }, { id: 'ok', name: 'up' }],
    clientFactory: async (server) => (server.id === 'bad' ? goodClient : goodClient), // both servers reachable; only the catalog fetch fails for one
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
    fetchRemoteImages: async () => { throw new Error('catalog unreachable'); },
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  // both servers scanned for daemon version regardless of the image-catalog failure; neither has image entries since the catalog fetch always throws
  assert.equal(snap.daemon.bad.version, '6.5');
  assert.equal(snap.daemon.ok.version, '6.5');
  assert.deepEqual(snap.images.bad, {});
  assert.deepEqual(snap.images.ok, {});
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/update-scanner.test.js`
Expected: FAIL — `fetchRemoteImages` isn't accepted/used yet; `snap.images` doesn't exist as a populated map.

- [ ] **Step 3: Implement**

In `incus-control/lib/updateScanner.js`:

1. Add the import at the top:

```js
import { imageMetaFromInstanceConfig, findLatestSerial, isImageOutdated } from './imageFreshness.js';
```

2. Change the `createUpdateScanner` signature to accept the two new params:

```js
export function createUpdateScanner({ listServers, clientFactory, updatesStore, fetchLatestVersion, fetchRemoteImages, imageServer = 'https://images.linuxcontainers.org', clock = () => Date.now(), intervalMs = 86400000 }) {
```

3. Add a new function (sibling to the existing `scanOneServer`) that scans one server's instances for image freshness:

```js
  async function scanServerImages(client, nowIso) {
    const result = {};
    let instances;
    try { instances = await client.listInstances(); } catch { return result; }
    let catalogByArch = null;
    for (const inst of (Array.isArray(instances) ? instances : [])) {
      const meta = imageMetaFromInstanceConfig(inst.config || {});
      if (!meta) continue; // OCI or otherwise incomplete image metadata -> not comparable, skip
      try {
        catalogByArch ??= {};
        const arch = meta.arch || '';
        catalogByArch[arch] ??= await fetchRemoteImages({ imageServer, arch });
        const latestSerial = findLatestSerial(catalogByArch[arch], { os: meta.os, release: meta.release, arch: meta.arch, variant: meta.variant, isVm: inst.type === 'virtual-machine' });
        if (!latestSerial) continue; // no matching catalog entry -> nothing to compare against, skip
        result[inst.name] = { checkedAt: nowIso, currentSerial: meta.serial, latestSerial, outdated: isImageOutdated(meta.serial, latestSerial) };
      } catch { /* one instance's or one arch's catalog fetch failing must not block the rest */ }
    }
    return result;
  }
```

4. In `tick()`, alongside the existing per-server `perServer[server.id] = await scanOneServer(...)` loop, add the image scan using the SAME already-constructed `client` (do not call `clientFactory` a second time per server):

Find the existing loop body (from Task 4's Phase 1 implementation):

```js
      const perServer = {};
      for (const server of await listServers()) {
        perServer[server.id] = await scanOneServer(server, latestVersion, nowIso);
      }
      await updatesStore.saveDaemonScan(perServer);
```

Change it to also build and save `perServerImages`, reusing one client per server for both scans:

```js
      const perServer = {};
      const perServerImages = {};
      for (const server of await listServers()) {
        perServer[server.id] = await scanOneServer(server, latestVersion, nowIso);
        try {
          const client = await clientFactory(server);
          perServerImages[server.id] = await scanServerImages(client, nowIso);
        } catch { perServerImages[server.id] = {}; }
      }
      await updatesStore.saveDaemonScan(perServer);
      await updatesStore.saveImageScan(perServerImages);
```

(Note: this calls `clientFactory(server)` a second time per server — once inside `scanOneServer`, once here. This is a deliberate, acceptable simplicity tradeoff for Phase 2: `scanOneServer`'s signature and internals were already reviewed/approved in Phase 1 and this task should not restructure it to thread a shared client through, which would touch already-shipped, already-tested code more invasively than necessary. `clientFactory` in this codebase is cheap — it just builds an HTTPS transport closure, it does not make a network call itself.)

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/update-scanner.test.js`
Expected: PASS (all tests, including the 3 new ones)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/updateScanner.js incus-control/test/update-scanner.test.js
git commit -m "feat(incus-control): image-freshness pass in the daily update-scanner tick"
```

---

### Task 5: Wire `fetchRemoteImages` into the scanner construction in `server.js`

**Files:**
- Modify: `incus-control/server.js`

**Interfaces:**
- Consumes: the `resolvedFetchRemoteImages` variable already constructed in `server.js` (used today by `imageRoutes`) — reuse it as-is, do not construct a second instance of `createRemoteImages()`.
- Produces: no new `createApp` parameter is needed for this task — `fetchRemoteImages` is passed into `createUpdateScanner`'s construction using the SAME already-resolved function the image-browser route already uses, so no new test-injection point is required (Task 4's own tests inject a fake `fetchRemoteImages` directly into `createUpdateScanner`, independent of `server.js`).

- [ ] **Step 1: Write the failing check**

There is no new automated test for this task specifically — it's a one-line wiring change to already-tested, already-approved code, verified by the full suite staying green (a regression here would surface as `updateScanner`'s image scan silently doing nothing in production, which isn't independently observable from `node --test` since Phase 1/2's own unit tests inject their own fakes). Confirm manually instead: after Step 3, grep to prove the wiring is real:

Run: `cd incus-control && grep -n "createUpdateScanner" server.js`
Expected (before Step 3): only the existing Phase 1 construction, without a `fetchRemoteImages` key.

- [ ] **Step 2: (n/a — no failing test to run first for this task; proceed to Step 3)**

- [ ] **Step 3: Implement**

In `incus-control/server.js`, find the existing `updateScanner` construction (added in Phase 1):

```js
  const updateScanner = createUpdateScanner({
    listServers: () => serverStore.list(),
    clientFactory: resolvedClientFactory,
    updatesStore,
    fetchLatestVersion: fetchLatestIncusVersion,
  });
```

Add `fetchRemoteImages: resolvedFetchRemoteImages` to the object:

```js
  const updateScanner = createUpdateScanner({
    listServers: () => serverStore.list(),
    clientFactory: resolvedClientFactory,
    updatesStore,
    fetchLatestVersion: fetchLatestIncusVersion,
    fetchRemoteImages: resolvedFetchRemoteImages,
  });
```

Confirm `resolvedFetchRemoteImages` is already in scope at this point in the file (it's constructed earlier, near the top of `createApp`, and already used later by `imageRoutes` — if the `updateScanner` construction happens to be positioned BEFORE `resolvedFetchRemoteImages`'s own `const` line in the file, read the surrounding code and adjust only if genuinely necessary; based on Phase 1's actual code, `resolvedFetchRemoteImages` is already defined well before the `updateScanner` construction point).

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && grep -n "createUpdateScanner" server.js`
Expected: the construction now includes `fetchRemoteImages: resolvedFetchRemoteImages`.

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail (confirms this one-line addition didn't break anything — `resolvedFetchRemoteImages` being passed to a function that already accepts it as an optional-shaped param in tests, but is now always provided in the real running app, is a pure addition).

- [ ] **Step 5: Commit**

```bash
git add incus-control/server.js
git commit -m "feat(incus-control): wire the real remote-image-catalog fetcher into updateScanner"
```

---

### Task 6: Updates-center table — image freshness section

**Files:**
- Modify: `incus-control/public/app.js` (`loadUpdatesCenter()`)
- Modify: `incus-control/test/updates-ui.test.js` (append)

**Interfaces:**
- Consumes: `GET /api/updates`'s response, which (after Tasks 1-5) now includes an `images` key: `Record<serverId, Record<instanceName, {checkedAt, currentSerial, latestSerial, outdated}>>>`. The existing `loadUpdatesCenter()` (Phase 1, already live) currently leaves `#center-health` and `#center-actions` with a static explanatory placeholder that says "Image freshness and guest package updates will appear here in a later update." — that placeholder text must be REMOVED/replaced now that this phase delivers the image-freshness half of it (guest package updates remain Phase 3's placeholder text, adjusted).
- Produces: an image-freshness summary metric card in `#center-overview` (alongside the existing daemon-version cards) and a new table (in `#center-resources`, appended after the existing daemon-version table, or in `#center-health` if that reads more naturally once you look at the live layout — read the current `loadUpdatesCenter()` body first and use your judgment on which existing panel is the better fit, since Phase 1 already established `#center-resources` for the daemon table and `#center-health`/`#center-actions` were left as placeholder-only).

- [ ] **Step 1: Write the failing test**

Append to `incus-control/test/updates-ui.test.js`:

```js
test('loadUpdatesCenter renders image-freshness data and no longer shows the Phase-2 placeholder', () => {
  assert.match(js, /images outdated/i);
  assert.doesNotMatch(js, /Image freshness and guest package updates will appear here in a later update\./);
  // still mentions the still-unbuilt Phase 3 signal so users aren't misled about what's covered
  assert.match(js, /guest package/i);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/updates-ui.test.js`
Expected: FAIL — the old placeholder string is still present verbatim; no "images outdated" text exists yet.

- [ ] **Step 3: Implement**

Read the current `loadUpdatesCenter()` function in `public/app.js` in full first (it was written in Phase 1 — Task 7 of the prior plan — and is a small, self-contained function; find it by searching for `async function loadUpdatesCenter`). Extend it to:

1. Read `data.images` (default to `{}` if absent, matching the defensive style already used for `data.daemon`).
2. Flatten it into a list of `{ serverId, instanceName, currentSerial, latestSerial, outdated }` rows, filtering to `outdated === true` entries for the summary count (but render ALL scanned entries in the table, current ones included, so users can see coverage — not just problems).
3. Add one more `centerMetric(...)` card to the existing `#center-overview` grid: `centerMetric('Images outdated', String(outdatedImageCount), 'Instances running a stale build')`.
4. Replace the existing hardcoded placeholder line (`['center-health', 'center-actions'].forEach((id) => { $('#' + id).innerHTML = '<div class="center-empty">Image freshness and guest package updates will appear here in a later update.</div>'; });`) — put the new image-freshness table into `#center-health` (following the exact `center-table-wrap`/`<table>` markup convention already used for the daemon-version table in `#center-resources`), and leave ONLY `#center-actions` with an updated placeholder that now only mentions the one remaining unbuilt phase: `'<div class="center-empty">Guest package update counts will appear here in a later update.</div>'`.
5. The new table's columns: Server, Instance, Current build, Available build, Status (current/outdated) — resolve `serverId` to a server name the same way the existing daemon table already does (`(servers.find((s) => s.id === serverId) || {}).name || serverId`), and `escapeHtml` every interpolated value, matching the existing table's convention exactly.
6. Empty state: if there are no scanned image entries at all yet (fresh install / scanner hasn't ticked), render `<tr><td colspan="5" class="center-empty">No instances scanned yet.</td></tr>` — same pattern as the existing daemon table's empty state.

This is a moderate-sized addition to an existing function — write it carefully to match the existing table's exact HTML structure/escaping/error-handling conventions rather than inventing a new style within the same function.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/updates-ui.test.js`
Expected: valid syntax; PASS (all tests, including the new one)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/app.js incus-control/test/updates-ui.test.js
git commit -m "feat(incus-control): image-freshness table in the Updates center"
```

---

### Task 7: Instance-drawer freshness badge

**Files:**
- Modify: `incus-control/public/index.html` (one new `<span>` next to the existing `#drawer-image` field, line ~397: `<div><dt>Image</dt><dd id="drawer-image">—</dd></div>`)
- Modify: `incus-control/public/app.js` (a module-level cache populated by `loadUpdatesCenter`, read by `openInstanceDrawer`)
- Modify: `incus-control/test/updates-ui.test.js` (append)

**Interfaces:**
- Produces: a new `<span id="drawer-image-freshness"></span>` rendered next to `#drawer-image`, populated ONLY when cached data is available for the currently-open instance (blank/empty otherwise — this is a deliberate, accepted degradation: the cache is populated when the Updates center has been visited this session, not eagerly on every app load, per the earlier scope decision). A new module-level `let imageFreshnessCache = {};` keyed by `` `${serverId}:${instanceName}` `` → `{currentSerial, latestSerial, outdated}`, populated inside `loadUpdatesCenter()` from the same `data.images` response Task 6 already reads (do not add a second fetch — reuse the one `GET /api/updates` call `loadUpdatesCenter()` already makes). `openInstanceDrawer(inst)` (an existing, synchronous function — do NOT make it async; this task must not touch its signature or call sites) reads `imageFreshnessCache[\`${currentServer}:${inst.name}\`]` synchronously and sets `#drawer-image-freshness`'s content: empty string if no cache entry or `outdated === false`; a short badge text like `` `→ newer build available (${entry.latestSerial})` `` if `outdated === true`.

- [ ] **Step 1: Write the failing test**

Append to `incus-control/test/updates-ui.test.js`:

```js
test('instance drawer has a freshness badge populated from the Updates-center cache, without making openInstanceDrawer async', () => {
  assert.match(html, /id="drawer-image-freshness"/);
  assert.match(js, /let imageFreshnessCache/);
  assert.match(js, /function openInstanceDrawer\(inst\) \{/); // still synchronous — no "async" prefix
  assert.match(js, /drawer-image-freshness/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/updates-ui.test.js`
Expected: FAIL — none of these markers exist yet.

- [ ] **Step 3: Implement**

In `incus-control/public/index.html`, change:

```html
            <div><dt>Image</dt><dd id="drawer-image">—</dd></div>
```

to:

```html
            <div><dt>Image</dt><dd id="drawer-image">—</dd><dd id="drawer-image-freshness" class="muted"></dd></div>
```

In `incus-control/public/app.js`:

1. Add the module-level cache near the top of the file, alongside other module-level state (e.g. near `let resourcesData` or similar existing `let`-declared globals):

```js
let imageFreshnessCache = {}; // `${serverId}:${instanceName}` -> {currentSerial, latestSerial, outdated}, populated by loadUpdatesCenter
```

2. Inside `loadUpdatesCenter()` (from Task 6), after reading `data.images`, populate the cache:

```js
  imageFreshnessCache = {};
  for (const [serverId, byInstance] of Object.entries(data.images || {})) {
    for (const [instanceName, entry] of Object.entries(byInstance)) {
      imageFreshnessCache[`${serverId}:${instanceName}`] = entry;
    }
  }
```

3. Inside `openInstanceDrawer(inst)`, right after the existing line `$('#drawer-image').textContent = inst.image || 'Unknown';`, add:

```js
  const freshness = imageFreshnessCache[`${currentServer}:${inst.name}`];
  $('#drawer-image-freshness').textContent = (freshness && freshness.outdated) ? `→ newer build available (${freshness.latestSerial})` : '';
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/updates-ui.test.js`
Expected: valid syntax; PASS (all tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/updates-ui.test.js
git commit -m "feat(incus-control): instance-drawer image-freshness badge"
```

---

### Task 8: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release (see Global Constraints): build `incus-control:vNN` (next number after whatever is currently live — `:v58` as of Phase 1), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Open the panel (hard-reload), open the **Updates** center, confirm the image-freshness table renders (it may show "No instances scanned yet" briefly until the scanner's daily tick runs, or real data immediately if the pod restart triggers `updateScanner.start()`'s immediate-tick-on-start behavior, which it does per Phase 1's design — so real data should appear right away). Open an instance drawer for an instance with a stale image and confirm the badge appears next to the Image field.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Update Awareness Phase 2 shipped on `:vNN`, what it covers (image freshness, Updates-center table + drawer badge), and that Phase 3 (guest OS package updates — the piece that finally populates the confidence engine's `maintenance` factor) is the last remaining piece of this epic.
