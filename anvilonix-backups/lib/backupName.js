// The inverse of lib/backup.js's backupName() — parses the UTC timestamp back
// out of a "backup-YYYYMMDD-HHMMSS" name. Used for remote retention, where
// there's no filesystem mtime to fall back on the way local storage has.
export function backupCreatedAtFromName(name) {
  const m = /^backup-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(name || '');
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)).toISOString();
}
