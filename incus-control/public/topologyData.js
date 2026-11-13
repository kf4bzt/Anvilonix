// One versioned snapshot keeps source failures explicit and does not couple the
// map to the general instance-list response contract.
export async function loadTopologyData(api, serverId, { timeoutMs = 25000 } = {}) {
  const snapshot = await api('GET', `/api/servers/${encodeURIComponent(serverId)}/topology`, undefined,
    { signal: AbortSignal.timeout(timeoutMs) });
  if (snapshot?.schemaVersion !== 1 || !['instances', 'networks', 'pools', 'members', 'loadbalancers', 'forwards', 'services'].every(key => Array.isArray(snapshot[key]))) {
    throw new Error('Invalid topology response');
  }
  return snapshot;
}

export async function loadTopologyAlertContext(api, serverId, { timeoutMs = 6000 } = {}) {
  try {
    const context = await api('GET', `/api/servers/${encodeURIComponent(serverId)}/topology/alert-context`, undefined, { signal: AbortSignal.timeout(timeoutMs) });
    if (context?.schemaVersion !== 1 || !Array.isArray(context.items) || !['available','partial','unavailable'].includes(context.status)) throw new Error('Invalid alert context');
    return context;
  } catch { return { schemaVersion: 1, status: 'unavailable', evaluatedAt: null, items: [], message: 'Alert context is unavailable; resource health is unknown.' }; }
}
