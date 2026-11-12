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
