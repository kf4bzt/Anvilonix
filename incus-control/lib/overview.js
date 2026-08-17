import { normalizeHostResources, normalizePool } from './health.js';
import { projectInstance } from './instanceView.js';
import { calculateInfrastructureConfidence, calculateWorkloadConfidence, detectPlacementSkew } from './confidenceEngine.js';
import { normalizeMember } from './clusterView.js';
import { mapLimit } from './mapLimit.js';

// Compact cluster rollup for the fleet overview card — reuses the same normalizeMember()
// the Cluster view and alert signal gathering already use, rather than a new per-member
// shape. try/catch (not just .catch on the call) because a fake/partial client in tests
// may not implement getCluster at all, which throws synchronously, not as a rejection.
async function summarizeCluster(client) {
  let cluster;
  try { cluster = await client.getCluster(); } catch { cluster = { enabled: false }; }
  if (!cluster || !cluster.enabled) return { enabled: false };
  const raw = await client.listClusterMembers().catch(() => []);
  const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
    const name = m.server_name || m.name;
    const state = await client.getClusterMemberState(name).catch(() => null);
    return normalizeMember(m, state);
  }));
  const memoryPcts = members.filter((m) => m.memoryTotal > 0).map((m) => (m.memoryUsed / m.memoryTotal) * 100);
  return {
    enabled: true,
    memberCount: members.length,
    availableCount: members.filter((m) => m.available).length,
    worstMemberMemoryPct: memoryPcts.length ? Math.round(Math.max(...memoryPcts)) : null,
  };
}

export function evaluateConfidenceFromInputs({ instances, host, snapshotsByInstance, placementRisk = null, guestUpdatesByInstance = {} }) {
  const workloads = instances.map((instance) => ({
    name: instance.name,
    category: instance.category,
    status: instance.status,
    confidence: calculateWorkloadConfidence({
      instance,
      snapshots: snapshotsByInstance[instance.name] || [],
      host,
      guestUpdate: guestUpdatesByInstance[instance.name],
    }),
  }));
  return { infrastructure: calculateInfrastructureConfidence(workloads, placementRisk), workloads };
}

// Full confidence evaluation for one server — the orchestration shared by the confidence
// route and the fleet overview (extracted verbatim from routes/confidence.js).
export async function evaluateServerConfidence(client, serverName, guestUpdatesByInstance = {}) {
  const [rawInstances, rawResources, rawPools] = await Promise.all([
    client.listInstances(),
    client.getResources().catch(() => ({})),
    client.listStoragePools().catch(() => []),
  ]);
  const pools = await Promise.all((Array.isArray(rawPools) ? rawPools : []).map(async (pool) => {
    const resources = await client.storagePoolResources(pool.name).catch(() => ({}));
    return normalizePool(pool, resources?.space || {});
  }));
  const host = { ...normalizeHostResources(rawResources || {}), pools };
  const instances = (Array.isArray(rawInstances) ? rawInstances : []).map((item) => projectInstance(item, serverName));
  const snapshotsByInstance = Object.fromEntries(await mapLimit(instances, 4, async (instance) => {
    const snapshots = await client.listSnapshots(instance.name).catch(() => []);
    return [instance.name, snapshots];
  }));
  // Placement skew only makes sense on a real (2+ member) cluster — just the member NAMES
  // are needed here (unlike summarizeCluster below, no per-member state/memory fetch), so
  // this is one extra call, not the N-per-member cost the fleet rollup pays.
  let placementRisk = null;
  try {
    const cluster = await client.getCluster();
    if (cluster && cluster.enabled) {
      const raw = await client.listClusterMembers().catch(() => []);
      const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
      placementRisk = detectPlacementSkew({ instances, memberNames });
    }
  } catch { /* not clustered, or the client doesn't implement getCluster at all — no risk to report */ }
  return { ...evaluateConfidenceFromInputs({ instances, host, snapshotsByInstance, placementRisk, guestUpdatesByInstance }), host, instances };
}

// Compact per-server summary card for the fleet overview.
export async function summarizeServer(client, serverName, guestUpdatesByInstance = {}) {
  const { infrastructure, host, instances } = await evaluateServerConfidence(client, serverName, guestUpdatesByInstance);
  const running = instances.filter((i) => i.status === 'Running').length;
  const poolPcts = (host.pools || []).filter((p) => p.total > 0).map((p) => (p.used / p.total) * 100);
  const worstPoolPct = poolPcts.length ? Math.round(Math.max(...poolPcts)) : null;
  const cluster = await summarizeCluster(client);
  return {
    reachable: true,
    instances: { total: instances.length, running },
    cpuThreads: host.cpuThreads,
    memoryUsed: host.memoryUsed,
    memoryTotal: host.memoryTotal,
    worstPoolPct,
    confidence: { score: infrastructure.score, label: infrastructure.label },
    cluster,
  };
}
