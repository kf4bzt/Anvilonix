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

// Off-site backup info for one instance, for the confidence engine's offsiteBackup
// factor. `status` is a raw fetchAnvilonixStatus() result (or null/unreachable);
// `source` is the already-matched Anvilonix source for this server (matchSourceForServer).
// Reads `schedules` (present even before a schedule has ever run — see Anvilonix's
// routes/status.js) separately from `resources`/lastRun (present only once a run has
// actually happened), because a freshly-configured schedule with zero runs yet is a
// meaningfully different state from "no off-site backup is configured at all" — the
// confidence engine scores each one differently.
export function offsiteBackupInfoForInstance(status, source, instanceName) {
  if (!status || !source) return null;
  const schedule = (status.schedules || []).find((s) => s.sourceId === source.id && s.instance === instanceName)?.schedule || null;
  const resource = (status.resources || []).find((r) => r.sourceId === source.id && r.instance === instanceName) || null;
  return {
    configured: Boolean(schedule && schedule.targetId),
    lastRun: resource?.lastRun || null,
  };
}
