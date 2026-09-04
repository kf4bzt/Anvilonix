// Client for Anvilonix Backups' status API (Phase 6 of the Anvilonix Backups
// project). Follows lib/updateCheck.js's fetchLatestIncusVersion conventions
// exactly: no injected fetch implementation (tests stub globalThis.fetch,
// same as test/assistant.test.js already does for the Jarvis provider
// calls), swallows every failure and returns null rather than throwing — an
// unreachable or unconfigured Anvilonix must never break a Jarvis turn or a
// Prometheus scrape.
export async function fetchAnvilonixStatus({ url, token }) {
  if (!url || !token) return null;
  try {
    const res = await fetch(`${url}/api/status`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// Anvilonix sources and incus-control's own registered servers are separate
// registries with independent ids — the same physical Incus server can be
// (and typically is) registered in both, under different ids. Correlate by
// apiUrl+fingerprint, the one pair of non-secret fields both apps already
// expose identically, never by name (which can differ) or id (which always
// does).
export function matchSourceForServer(sources, server) {
  if (!server) return null;
  return (sources || []).find((s) => s.type === 'incus' && s.apiUrl === server.apiUrl && s.fingerprint === server.fingerprint) || null;
}
