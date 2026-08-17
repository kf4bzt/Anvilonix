// Pure storage-pool form logic: schema, config building, validation, cluster plan.
// Incus config values are strings; name/driver/description are top-level, the rest go
// under `config`. driver/source are immutable after creation. `size` is the one
// exception: Incus supports growing (never shrinking) a LOOP-FILE-backed pool's size
// after creation — https://linuxcontainers.org/incus/docs/main/howto/storage_pools/
// — so it's marked `resizable` instead of `immutable`, and only meaningful when that
// pool has no `source` device (a real device/dataset has no Incus-managed size to grow).

const SCHEMAS = {
  dir: { perMember: ['source'], fields: [
    { key: 'source', label: 'Source (host path)', type: 'text', immutable: true, perMember: true, help: 'e.g. an NFS mountpoint; blank = Incus-managed directory' },
  ] },
  nfs: { perMember: ['source'], fields: [
    { key: 'source', label: 'Source (host path)', type: 'text', immutable: true, perMember: true, required: true, help: 'The local path where this host already has the NFS export mounted — mount it on each cluster member BEFORE creating this pool. See checklists/nfs-incus-setup.md.' },
  ] },
  btrfs: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (device/subvol)', type: 'text', immutable: true, perMember: true, help: 'blank = loop file' },
    { key: 'size', label: 'Size (loop)', type: 'text', resizable: true, perMember: true, help: 'e.g. 30GiB (only when no source) — can be grown later, never shrunk' },
    { key: 'btrfs.mount_options', label: 'Mount options', type: 'text' },
  ] },
  zfs: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (zpool/dataset)', type: 'text', immutable: true, perMember: true, help: 'blank = loop file' },
    { key: 'zfs.pool_name', label: 'ZFS pool name', type: 'text', immutable: true },
    { key: 'size', label: 'Size (loop)', type: 'text', resizable: true, perMember: true, help: 'can be grown later, never shrunk' },
    { key: 'zfs.clone_copy', label: 'Clone copy', type: 'bool' },
  ] },
  lvm: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (VG/device)', type: 'text', immutable: true, perMember: true },
    { key: 'lvm.vg_name', label: 'Volume group name', type: 'text', immutable: true },
    { key: 'lvm.thinpool_name', label: 'Thin pool name', type: 'text', immutable: true },
    { key: 'lvm.use_thinpool', label: 'Use thin pool', type: 'bool', immutable: true, default: true },
    { key: 'size', label: 'Size (loop)', type: 'text', resizable: true, perMember: true, help: 'can be grown later, never shrunk' },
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
// No "%" alternative here, unlike instanceConfig.js's memory-limit regex — a storage
// pool's size is an absolute loop-file size, not a limit expressed relative to a host.
const SIZE_RE = /^\d+(\.\d+)?(B|[KMGTP]i?B)?$/;
const UNIT_MULTIPLIERS = {
  B: 1,
  KB: 1000, MB: 1000 ** 2, GB: 1000 ** 3, TB: 1000 ** 4, PB: 1000 ** 5,
  KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4, PiB: 1024 ** 5,
};

export function isValidPoolSize(str) {
  return typeof str === 'string' && SIZE_RE.test(str.trim());
}

// Parses an Incus size string ("30GiB", "30GB", "30000000000", "30000000000B") into a
// byte count for comparison. Returns null for anything isValidPoolSize() would reject —
// callers should validate first and treat null as "can't compare, don't trust it".
export function parsePoolSizeBytes(str) {
  if (!isValidPoolSize(str)) return null;
  const m = /^(\d+(?:\.\d+)?)(B|[KMGTP]i?B)?$/.exec(str.trim());
  const value = Number(m[1]);
  const unit = m[2] || 'B';
  return Math.round(value * UNIT_MULTIPLIERS[unit]);
}

// Incus can only GROW a loop-backed pool's size, never shrink it — enforced here so a
// typo (or someone not realizing the field only grows) fails fast with a clear reason,
// rather than silently no-op-ing or producing a confusing Incus-side error.
export function validatePoolResize(currentSize, newSize) {
  if (!isValidPoolSize(newSize)) return { ok: false, error: `invalid size "${newSize}" — use a format like 30GiB` };
  const current = parsePoolSizeBytes(currentSize);
  const next = parsePoolSizeBytes(newSize);
  if (current != null && next < current) {
    return { ok: false, error: `size can only be increased, not shrunk (current: ${currentSize})` };
  }
  return { ok: true, error: '' };
}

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
    if (f.resizable && values[f.key] && !isValidPoolSize(values[f.key])) errors.push(`${f.label} must be a size like 30GiB`);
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
