import { isOutdated, hasVersionMismatch } from './updateCheck.js';
import { imageMetaFromInstanceConfig, findLatestSerial, isImageOutdated } from './imageFreshness.js';

export function createUpdateScanner({ listServers, clientFactory, updatesStore, fetchLatestVersion, fetchRemoteImages, imageServer = 'https://images.linuxcontainers.org', clock = () => Date.now(), intervalMs = 86400000 }) {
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

  async function scanServerImages(client, nowIso) {
    const result = {};
    let instances;
    try { instances = await client.listInstances(); } catch { return result; }
    let catalogByArch = null;
    for (const inst of (Array.isArray(instances) ? instances : [])) {
      const meta = imageMetaFromInstanceConfig(inst.config || {});
      if (!meta) continue; // OCI or otherwise incomplete image metadata -> not comparable, skip
      try {
        catalogByArch ??= {};
        const arch = meta.arch || '';
        catalogByArch[arch] ??= await fetchRemoteImages({ imageServer, arch });
        const latestSerial = findLatestSerial(catalogByArch[arch], { os: meta.os, release: meta.release, arch: meta.arch, variant: meta.variant, isVm: inst.type === 'virtual-machine' });
        if (!latestSerial) continue; // no matching catalog entry -> nothing to compare against, skip
        result[inst.name] = { checkedAt: nowIso, currentSerial: meta.serial, latestSerial, outdated: isImageOutdated(meta.serial, latestSerial) };
      } catch { /* one instance's or one arch's catalog fetch failing must not block the rest */ }
    }
    return result;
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
      const perServerImages = {};
      for (const server of await listServers()) {
        perServer[server.id] = await scanOneServer(server, latestVersion, nowIso);
        try {
          const client = await clientFactory(server);
          perServerImages[server.id] = await scanServerImages(client, nowIso);
        } catch { perServerImages[server.id] = {}; }
      }
      await updatesStore.saveDaemonScan(perServer);
      await updatesStore.saveImageScan(perServerImages);
    } finally { ticking = false; }
  }

  return {
    tick,
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); if (timer.unref) timer.unref(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
