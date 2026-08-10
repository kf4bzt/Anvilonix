# NFS Storage Pool Option Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add "nfs" as a friendlier, pre-labeled storage pool driver option in the New/Edit Pool form — a UI-only alias for Incus's existing `dir` driver pointed at an already-mounted NFS export (Incus has no native NFS driver). No new routes, no frontend changes — the driver picker, validation, and route-level whitelist already work generically off `POOL_DRIVERS`.

**Architecture:** `lib/storagePoolForm.js` gains an `nfs` entry in `SCHEMAS` (same shape as `dir`, NFS-specific label/help text pointing at the new `checklists/nfs-incus-setup.md` runbook) and `'nfs'` in the exported `POOL_DRIVERS` list. A new internal `driverForApi(driver)` helper translates `'nfs'` → `'dir'` at the one point where the real Incus API request body's `driver` field is set (`buildPoolConfig`, and the per-member calls inside `buildClusterCreate`) — every other consumer (routes, frontend) keeps working unchanged because they only ever see the form-level driver name (`'nfs'`) for display/validation, never construct the API body themselves.

**Tech Stack:** Node.js/Express (ESM, no build step). No frontend changes, no new dependencies, no build step.

## Global Constraints

- No new routes, no `routes/resourceMgmt.js` changes, no `public/app.js` changes — the existing generic driver-picker/validation/whitelist code already handles any driver `POOL_DRIVERS` lists.
- Every Incus-bound API request body for an `nfs`-selected pool must carry `driver: 'dir'`, never the literal string `'nfs'` (Incus would reject an unknown driver).
- Editing an existing pool that was created via the `nfs` option will correctly show `dir` as its driver (Incus's own reported truth) — this is a known, accepted limitation, not something this plan works around.
- No new dependencies, no build step.
- **Explicitly out of scope**: `lib/assistantDirective.js` (Jarvis's `create_storage_pool` write-directive validator) already imports `POOL_DRIVERS` dynamically, so it will accept `driver: 'nfs'` automatically once this plan lands — no change needed there. `routes/assistant.js`'s `JARVIS_ACTION_INSTRUCTIONS` system-prompt text, however, hardcodes the driver enum as a static string (`"driver":"dir"|"btrfs"|"zfs"|"lvm"|"ceph"`) and is NOT updated by this plan — Jarvis chat will not proactively offer or recognize an `nfs` pool request. This is a known, deliberate gap, not an oversight; making Jarvis NFS-aware is a separate future task if wanted.

---

### Task 1: Add the `nfs` schema + driver translation

**Files:**
- Modify: `lib/storagePoolForm.js` (`SCHEMAS`, `POOL_DRIVERS`, `buildPoolConfig`, `buildClusterCreate`)
- Test: `test/storage-pool-form.test.js`

**Interfaces:**
- Produces: `POOL_DRIVERS` now includes `'nfs'`; `poolFormSchema('nfs')` returns a schema shaped like `dir`'s; `buildPoolConfig('nfs', ...)` and `buildClusterCreate('nfs', ...)` both produce request bodies with `driver: 'dir'`, never `'nfs'`.

- [ ] **Step 1: Write the failing tests**

In `test/storage-pool-form.test.js`, replace the first test's `POOL_DRIVERS` assertion and add `nfs` schema coverage:

```javascript
test('schemas exist for all Phase-1 drivers with per-member metadata', () => {
  assert.deepEqual(POOL_DRIVERS, ['dir', 'nfs', 'btrfs', 'zfs', 'lvm', 'ceph']);
  assert.deepEqual(poolFormSchema('btrfs').perMember, ['source', 'size']);
  assert.deepEqual(poolFormSchema('ceph').perMember, []);
  assert.deepEqual(poolFormSchema('nfs').perMember, ['source']);
  assert.equal(poolFormSchema('nope'), null);
});
```

Append two new tests at the end of the file:

```javascript
test('buildPoolConfig translates the nfs form-driver to Incus\'s real dir driver in the API body', () => {
  const b = buildPoolConfig('nfs', { name: 'shared', source: '/mnt/nfs-incus' });
  assert.equal(b.driver, 'dir'); // never the literal 'nfs' — Incus has no such driver
  assert.equal(b.config.source, '/mnt/nfs-incus');
});

test('buildClusterCreate translates nfs to dir in both per-member and final call bodies', () => {
  const calls = buildClusterCreate('nfs', 'shared', {}, [
    { target: 'n1', values: { source: '/mnt/nfs-incus' } },
    { target: 'n2', values: { source: '/mnt/nfs-incus' } },
  ]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].body.driver, 'dir');
  assert.equal(calls[1].body.driver, 'dir');
  assert.equal(calls[2].target, null);
  assert.equal(calls[2].body.driver, 'dir'); // final cluster-wide call, via buildPoolConfig internally
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/storage-pool-form.test.js`
Expected: FAIL — `POOL_DRIVERS` doesn't yet include `'nfs'`, `poolFormSchema('nfs')` is `null`, and the two new tests error trying to read properties of `null`/produce `driver: 'nfs'` instead of `'dir'`.

- [ ] **Step 3: Implement**

Replace `lib/storagePoolForm.js` in full:

```javascript
// Pure storage-pool form logic: schema, config building, validation, cluster plan.
// Incus config values are strings; name/driver/description are top-level, the rest go
// under `config`. driver/source/size are immutable after creation.

const SCHEMAS = {
  dir: { perMember: ['source'], fields: [
    { key: 'source', label: 'Source (host path)', type: 'text', immutable: true, perMember: true, help: 'e.g. an NFS mountpoint; blank = Incus-managed directory' },
  ] },
  nfs: { perMember: ['source'], fields: [
    { key: 'source', label: 'Source (host path)', type: 'text', immutable: true, perMember: true, required: true, help: 'The local path where this host already has the NFS export mounted — mount it on each cluster member BEFORE creating this pool. See checklists/nfs-incus-setup.md.' },
  ] },
  btrfs: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (device/subvol)', type: 'text', immutable: true, perMember: true, help: 'blank = loop file' },
    { key: 'size', label: 'Size (loop)', type: 'text', immutable: true, perMember: true, help: 'e.g. 30GiB (only when no source)' },
    { key: 'btrfs.mount_options', label: 'Mount options', type: 'text' },
  ] },
  zfs: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (zpool/dataset)', type: 'text', immutable: true, perMember: true, help: 'blank = loop file' },
    { key: 'zfs.pool_name', label: 'ZFS pool name', type: 'text', immutable: true },
    { key: 'size', label: 'Size (loop)', type: 'text', immutable: true, perMember: true },
    { key: 'zfs.clone_copy', label: 'Clone copy', type: 'bool' },
  ] },
  lvm: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (VG/device)', type: 'text', immutable: true, perMember: true },
    { key: 'lvm.vg_name', label: 'Volume group name', type: 'text', immutable: true },
    { key: 'lvm.thinpool_name', label: 'Thin pool name', type: 'text', immutable: true },
    { key: 'lvm.use_thinpool', label: 'Use thin pool', type: 'bool', immutable: true, default: true },
    { key: 'size', label: 'Size (loop)', type: 'text', immutable: true, perMember: true },
  ] },
  ceph: { perMember: [], fields: [
    { key: 'ceph.cluster_name', label: 'Ceph cluster name', type: 'text', immutable: true, default: 'ceph' },
    { key: 'ceph.osd.pool_name', label: 'OSD pool name', type: 'text', immutable: true, required: true },
    { key: 'ceph.user.name', label: 'Ceph user', type: 'text', immutable: true, default: 'admin' },
    { key: 'ceph.osd.pg_num', label: 'PG num', type: 'number', immutable: true },
    { key: 'ceph.rbd.clone_copy', label: 'RBD clone copy', type: 'bool' },
  ] },
};

export const POOL_DRIVERS = ['dir', 'nfs', 'btrfs', 'zfs', 'lvm', 'ceph'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

// Incus has no native "nfs" driver — the nfs form option is a friendlier UI alias for a
// dir pool pointed at an already-mounted NFS export (checklists/nfs-incus-setup.md).
// Every real Incus API call must use the actual driver name, never the form-level alias.
const API_DRIVER = { nfs: 'dir' };
function driverForApi(driver) { return API_DRIVER[driver] || driver; }

export function poolFormSchema(driver) {
  const s = SCHEMAS[driver];
  return s ? { driver, perMember: s.perMember, fields: s.fields } : null;
}

function coerce(field, v) {
  if (field.type === 'bool') return v ? 'true' : 'false';
  return String(v);
}

export function buildPoolConfig(driver, values, opts = {}) {
  const { edit = false, existing = null } = opts;
  const schema = poolFormSchema(driver);
  const config = edit && existing ? { ...(existing.config || {}) } : {};
  for (const f of schema.fields) {
    if (edit && f.immutable) continue; // never change immutable keys on edit
    const v = values[f.key];
    if (v === undefined || v === null || v === '') continue; // blank: omit (edit leaves existing)
    config[f.key] = coerce(f, v);
  }
  const body = { config, description: values.description ?? (existing && existing.description) ?? '' };
  if (!edit) { body.name = values.name; body.driver = driverForApi(driver); }
  return body;
}

export function validatePoolForm(driver, values) {
  const schema = poolFormSchema(driver);
  const errors = [];
  if (!schema) return { ok: false, errors: ['unknown driver'] };
  if (!values.name || !NAME_RE.test(values.name)) errors.push('valid name required');
  for (const f of schema.fields) {
    if (f.required && (values[f.key] === undefined || values[f.key] === '')) errors.push(`${f.label} is required`);
  }
  return { ok: errors.length === 0, errors };
}

export function buildClusterCreate(driver, name, sharedValues, perMember = []) {
  const schema = poolFormSchema(driver);
  if (!perMember.length) {
    return [{ target: null, body: buildPoolConfig(driver, { name, ...sharedValues }) }];
  }
  const calls = [];
  for (const m of perMember) {
    const cfg = {};
    for (const k of schema.perMember) {
      const v = m.values && m.values[k];
      if (v !== undefined && v !== null && v !== '') cfg[k] = String(v);
    }
    calls.push({ target: m.target, body: { name, driver: driverForApi(driver), config: cfg } });
  }
  const finalValues = { ...sharedValues };
  for (const k of schema.perMember) delete finalValues[k];
  calls.push({ target: null, body: buildPoolConfig(driver, { name, ...finalValues }) });
  return calls;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/storage-pool-form.test.js`
Expected: PASS, all tests in the file green.

- [ ] **Step 5: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail — in particular confirm no other test asserts a specific `POOL_DRIVERS` length/order elsewhere in the suite that this change might break (search `grep -rn "POOL_DRIVERS" test/` before running, to know what else to check).

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add lib/storagePoolForm.js test/storage-pool-form.test.js
git commit -m "feat(incus-control): add nfs storage pool option (dir driver alias)"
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

Using a throwaway admin (create via `lib/userStore.js` through `kubectl exec`; delete when done), through the real HTTP API, against the real "Incus Cluster" server:

1. `GET /api/storage-pool-schemas` — confirm `drivers` includes `"nfs"` and `schemas.nfs.fields` has the NFS-specific label/help text.
2. Do NOT actually create an NFS pool against the real cluster (no NFS server/mount exists there yet per the runbook — this is prerequisite infrastructure the user hasn't built) — this step is markup/schema verification only, not an end-to-end pool-creation test.
3. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: added an "nfs" storage-pool driver option on `:vNN`, a UI-only alias for Incus's `dir` driver (Incus has no native NFS driver) — prompted by the user's real-world experience that NFS performs better than Ceph on their current lab hardware. New `checklists/nfs-incus-setup.md` runbook (mirrors the existing Ceph one) covers the actual NFS server setup and per-node mounting, which is entirely outside the app's scope (Anvilonix only talks to the Incus API, never runs host mount commands). Known accepted limitation: Incus reports the pool's real driver as `dir` once created, so editing an nfs-created pool later shows `dir`, not `nfs` — inherent to Incus, not a bug. Record what the live verification in Step 3 actually found.
