// Pure helpers for instance backups. No I/O.

// Incus zero timestamp — treated as "unset".
const ZERO = '0001';

export function backupName(nowEpoch = Date.now()) {
  const d = new Date(nowEpoch);
  const p = (n) => String(n).padStart(2, '0');
  return `backup-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

export function isValidBackupName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name);
}

export function backupFileName(instance, backup) {
  const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
  return `${safe(instance)}-${safe(backup)}.tar.gz`;
}

export function normalizeBackup(b = {}) {
  const clean = (t) => (t && !String(t).startsWith(ZERO) ? t : '');
  return {
    name: b.name || '',
    createdAt: clean(b.created_at),
    expiresAt: clean(b.expires_at),
    instanceOnly: !!b.instance_only,
    optimizedStorage: !!b.optimized_storage,
  };
}

export function buildBackupSpec({ name, expiresAt = '', instanceOnly = false, optimizedStorage = true, rootOnly } = {}) {
  const spec = { name, instance_only: !!instanceOnly, optimized_storage: optimizedStorage !== false, compression_algorithm: 'gzip' };
  if(typeof rootOnly==='boolean')spec.root_only=rootOnly;
  if (expiresAt) spec.expires_at = expiresAt;
  return spec;
}
