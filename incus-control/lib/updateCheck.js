// Pure version-compare logic (no I/O), plus the one real network call this
// phase needs. compareVersions/isOutdated/hasVersionMismatch never throw and
// never do I/O — fetchLatestIncusVersion is the sole exception, and it
// swallows its own errors (returns null) so a GitHub outage never breaks a
// scan tick.

function parts(v) {
  return String(v || '').split('.').map((n) => Number(n) || 0);
}

export function compareVersions(a, b) {
  const pa = parts(a), pb = parts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0, db = pb[i] || 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

export function isOutdated(current, latest) {
  if (!current || !latest) return false;
  return compareVersions(current, latest) < 0;
}

export function hasVersionMismatch(memberVersions) {
  const versions = new Set(Object.values(memberVersions || {}).filter(Boolean));
  return versions.size > 1;
}

export async function fetchLatestIncusVersion() {
  try {
    const res = await fetch('https://api.github.com/repos/lxc/incus/releases/latest', {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'incus-control' },
    });
    if (!res.ok) return null;
    const json = await res.json();
    const tag = String(json.tag_name || '').replace(/^v/, '');
    if (!tag) return null;
    return { version: tag, checkedAt: new Date().toISOString() };
  } catch {
    return null;
  }
}
