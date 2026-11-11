// Independent requests keep an unavailable optional service from blanking the map.
export async function loadTopologyData(api, serverId, { timeoutMs = 12000 } = {}) {
  const names = ['instances', 'networks', 'loadbalancers', 'forwards'];
  const results = await Promise.allSettled(names.map(async name => {
    const data = await api('GET', `/api/servers/${encodeURIComponent(serverId)}/${name}`, undefined,
      { signal: AbortSignal.timeout(timeoutMs) });
    if (!Array.isArray(data)) throw new Error('Invalid response');
    return data;
  }));
  const data = { errors: [] };
  results.forEach((result, index) => {
    const name = names[index];
    data[name] = result.status === 'fulfilled' ? result.value : [];
    if (result.status === 'rejected') data.errors.push(`${name}: ${result.reason.message}`);
  });
  return data;
}
