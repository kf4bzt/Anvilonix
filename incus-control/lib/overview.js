import { normalizeHostResources, normalizePool } from './health.js';
import { projectInstance } from './instanceView.js';
import { calculateInfrastructureConfidence, calculateWorkloadConfidence } from './confidenceEngine.js';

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
  const workloads = await Promise.all(instances.map(async (instance) => {
    const snapshots = await client.listSnapshots(instance.name).catch(() => []);
    const confidence = calculateWorkloadConfidence({ instance, snapshots, host, guestUpdate: guestUpdatesByInstance[instance.name] });
    return { name: instance.name, category: instance.category, status: instance.status, confidence };
  }));
  return { infrastructure: calculateInfrastructureConfidence(workloads), workloads, host, instances };
}

// Compact per-server summary card for the fleet overview.
export async function summarizeServer(client, serverName, guestUpdatesByInstance = {}) {
  const { infrastructure, host, instances } = await evaluateServerConfidence(client, serverName, guestUpdatesByInstance);
  const running = instances.filter((i) => i.status === 'Running').length;
  const poolPcts = (host.pools || []).filter((p) => p.total > 0).map((p) => (p.used / p.total) * 100);
  const worstPoolPct = poolPcts.length ? Math.round(Math.max(...poolPcts)) : null;
  return {
    reachable: true,
    instances: { total: instances.length, running },
    cpuThreads: host.cpuThreads,
    memoryUsed: host.memoryUsed,
    memoryTotal: host.memoryTotal,
    worstPoolPct,
    confidence: { score: infrastructure.score, label: infrastructure.label },
  };
}
