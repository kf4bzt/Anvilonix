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
