// Auto-generated snapshot name for Jarvis's create_snapshot write tool, used
// when the directive omits spec.name. Mirrors lib/backup.js's backupName()
// exactly — same UTC-timestamp approach, different prefix.
export function snapshotName(nowEpoch = Date.now()) {
  const d = new Date(nowEpoch);
  const p = (n) => String(n).padStart(2, '0');
  return `snapshot-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}
