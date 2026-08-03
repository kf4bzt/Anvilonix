import { isOutdated, hasVersionMismatch } from './updateCheck.js';

export function createUpdateScanner({ listServers, clientFactory, updatesStore, fetchLatestVersion, clock = () => Date.now(), intervalMs = 86400000 }) {
  let timer = null;
  let ticking = false;

  async function scanOneServer(server, latestVersion, nowIso) {
    try {
      const client = await clientFactory(server);
      const info = await client.serverInfo();
      const version = (info && info.environment && info.environment.server_version) || '';
      const members = {};
      const cluster = await client.getCluster().catch(() => ({ enabled: false }));
      if (cluster && cluster.enabled) {
        const raw = await client.listClusterMembers().catch(() => []);
        for (const m of (Array.isArray(raw) ? raw : [])) {
          const name = m.server_name || m.name;
          if (!name) continue;
          const memberInfo = await client.serverInfo(name).catch(() => null);
          members[name] = (memberInfo && memberInfo.environment && memberInfo.environment.server_version) || '';
        }
      }
      return { checkedAt: nowIso, version, members, outdated: isOutdated(version, latestVersion), mismatched: hasVersionMismatch(members) };
    } catch {
      return { checkedAt: nowIso, version: '', members: {}, outdated: false, mismatched: false };
    }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const nowIso = new Date(clock()).toISOString();
      const latestInfo = await fetchLatestVersion();
      await updatesStore.saveLatestVersion(latestInfo);
      const latestVersion = latestInfo ? latestInfo.version : ((await updatesStore.snapshot()).latestIncusVersion || {}).version || '';
      const perServer = {};
      for (const server of await listServers()) {
        perServer[server.id] = await scanOneServer(server, latestVersion, nowIso);
      }
      await updatesStore.saveDaemonScan(perServer);
    } finally { ticking = false; }
  }

  return {
    tick,
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); if (timer.unref) timer.unref(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
