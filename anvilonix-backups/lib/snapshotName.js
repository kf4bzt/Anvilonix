// Pure helpers for instance/container snapshots. No I/O. Mirrors backupName's
// naming shape (backup.js's backupName()/isValidBackupName()) but with its
// own prefix so a snapshot can never be mistaken for a backup archive name.

export function snapshotName(nowEpoch = Date.now()) {
  const d = new Date(nowEpoch);
  const p = (n) => String(n).padStart(2, '0');
  return `snap-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

export function isValidSnapshotName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name);
}

// The inverse of snapshotName() — parses the UTC timestamp back out of a
// "snap-YYYYMMDD-HHMMSS" name. Docker snapshots have no on-source createdAt
// the way Incus's own snapshot listing does, so retention pruning falls back
// to this the same way remote backup retention already does (backupName.js's
// backupCreatedAtFromName).
export function snapshotCreatedAtFromName(name) {
  const m = /^snap-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(name || '');
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)).toISOString();
}
