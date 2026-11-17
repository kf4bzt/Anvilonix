import { normalizeMember } from './clusterView.js';
import { instanceDiskUsage } from './instanceView.js';
import { DRILL_LABEL } from './drillChecks.js';

// ceph is the one storage driver whose capacity is genuinely cluster-wide — every other
// driver (dir, nfs, btrfs, zfs, lvm) is a separate local pool per member, so an untargeted
// resources call on a clustered server only ever sees whichever member happens to answer.
const CLUSTER_SHARED_DRIVER = 'ceph';

// Gather the raw signals the alert rules need from one server's client.
// A throw here means the caller treats the server as unreachable.
// Restore-drill copies are short-lived and isolated; they must not raise alerts.
export async function gatherSignals(client, server, daemonSnapshot) {
  const instances = await client.listInstances();
  // diskUsed/diskTotal reuse the same root-device-only reasoning as the UI's Disk column
  // (instanceView.js) — a quota-less instance (the common case) just gets diskTotal: 0,
  // which the disk-pressure rule below treats as "nothing to compare against, skip it".
  const signals = { serverId: server.id, serverName: server.name, reachable: true, pools: [], members: [], memberPools: [], instances: (Array.isArray(instances) ? instances : []).filter((i) => !i?.config?.[DRILL_LABEL]).map((i) => ({ name: i.name, status: i.status, ...instanceDiskUsage(i) })) };
  const pools = (await client.listStoragePools().catch(() => [])) || [];
  const cluster = await client.getCluster().catch(() => ({ enabled: false }));
  const clustered = !!(cluster && cluster.enabled);

  signals.pools = await Promise.all(pools
    // On a clustered server, per-member-local pools are covered by the memberPools loop
    // below instead — an untargeted resources call here would give a misleading single
    // number for something that's actually per-member.
    .filter((p) => !clustered || p.driver === CLUSTER_SHARED_DRIVER)
    .map(async (p) => { const r = await client.storagePoolResources(p.name).catch(() => ({})); const s = (r && r.space) || {}; return { name: p.name, used: s.used || 0, total: s.total || 0 }; }));

  if (clustered) {
    const raw = await client.listClusterMembers().catch(() => []);
    const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
    // normalizeMember (same normalizer routes/cluster.js and the Jarvis get_confidence-style
    // read tools already use) pulls in per-member cpuThreads/memoryTotal/memoryUsed via its
    // state fetch — reused here so member-level pressure rules have real numbers instead of
    // just a name/status pair.
    signals.members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
      const name = m.server_name || m.name;
      const state = await client.getClusterMemberState(name).catch(() => null);
      return normalizeMember(m, state);
    }));

    const localPools = pools.filter((p) => p.driver !== CLUSTER_SHARED_DRIVER);
    const memberPoolResults = await Promise.all(memberNames.flatMap((member) => localPools.map(async (p) => {
      const r = await client.storagePoolResources(p.name, member).catch(() => null);
      if (!r) return null;
      const s = (r && r.space) || {};
      return { member, name: p.name, used: s.used || 0, total: s.total || 0 };
    })));
    signals.memberPools = memberPoolResults.filter(Boolean);
  }

  if (daemonSnapshot) {
    signals.daemonOutdated = !!daemonSnapshot.outdated;
    signals.daemonMismatched = !!daemonSnapshot.mismatched;
  }
  return signals;
}
