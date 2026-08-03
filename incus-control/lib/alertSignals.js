// Gather the raw signals the alert rules need from one server's client.
// A throw here means the caller treats the server as unreachable.
export async function gatherSignals(client, server, daemonSnapshot) {
  const instances = await client.listInstances();
  const signals = { serverId: server.id, serverName: server.name, reachable: true, pools: [], members: [], instances: (Array.isArray(instances) ? instances : []).map((i) => ({ name: i.name, status: i.status })) };
  const pools = await client.listStoragePools().catch(() => []);
  signals.pools = await Promise.all((Array.isArray(pools) ? pools : []).map(async (p) => { const r = await client.storagePoolResources(p.name).catch(() => ({})); const s = (r && r.space) || {}; return { name: p.name, used: s.used || 0, total: s.total || 0 }; }));
  const cluster = await client.getCluster().catch(() => ({ enabled: false }));
  if (cluster && cluster.enabled) {
    const raw = await client.listClusterMembers().catch(() => []);
    signals.members = (Array.isArray(raw) ? raw : []).map((m) => ({ name: m.server_name || m.name, status: m.status }));
  }
  if (daemonSnapshot) {
    signals.daemonOutdated = !!daemonSnapshot.outdated;
    signals.daemonMismatched = !!daemonSnapshot.mismatched;
  }
  return signals;
}
