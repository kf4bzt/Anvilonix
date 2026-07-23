export function normalizeSnapshot(s) {
  const exp = s.expires_at;
  return {
    name: s.name || '',
    createdAt: s.created_at || '',
    stateful: !!s.stateful,
    expiresAt: !exp || exp.startsWith('0001-01-01') ? null : exp,
  };
}

export function scheduleFromConfig(config) {
  const c = config || {};
  return {
    schedule: c['snapshots.schedule'] || '',
    expiry: c['snapshots.expiry'] || '',
    pattern: c['snapshots.pattern'] || '',
  };
}

export function buildScheduleConfig({ schedule, expiry, pattern } = {}) {
  return {
    'snapshots.schedule': schedule || '',
    'snapshots.expiry': expiry || '',
    'snapshots.pattern': pattern || '',
  };
}

// URL-safe allow-list (start alphanumeric, then alnum / . _ -) — keeps names safe
// in both the browser→app URL path and the app→Incus call.
const SNAPSHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export function isValidSnapshotName(name) {
  return typeof name === 'string' && SNAPSHOT_NAME_RE.test(name);
}
