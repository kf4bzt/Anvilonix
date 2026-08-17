import { normalizeHostResources, normalizePool } from './health.js';
import { projectInstance } from './instanceView.js';
import { evaluateConfidenceFromInputs } from './overview.js';
import { detectPlacementSkew } from './confidenceEngine.js';
import { normalizeSnapshot } from './snapshot.js';

async function optional(load, fallback) {
  try {
    return await load();
  } catch {
    return fallback;
  }
}

async function mapLimit(items, limit, fn) {
  const values = Array.isArray(items) ? items : [];
  const output = new Array(values.length);
  let next = 0;
  const workerCount = Math.min(Math.max(1, Number(limit) || 1), values.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (next < values.length) {
      const index = next;
      next += 1;
      output[index] = await fn(values[index], index);
    }
  }));
  return output;
}

async function placementRiskFor(client, instances, cluster) {
  if (!cluster || !cluster.enabled) return null;
  const members = await optional(() => client.listClusterMembers(), []);
  const memberNames = (Array.isArray(members) ? members : []).map((member) => member.server_name || member.name);
  return detectPlacementSkew({ instances, memberNames });
}

export async function buildDashboardSnapshot({
  client,
  server,
  guestUpdatesByInstance = {},
  getBackupSchedule = async () => ({}),
  clock = () => Date.now(),
  snapshotConcurrency = 4,
} = {}) {
  const rawInstances = await client.listInstances();
  const [rawResources, rawPools, rawNetworks, rawProfiles, rawImages, cluster] = await Promise.all([
    optional(() => client.getResources(), {}),
    optional(() => client.listStoragePools(), []),
    optional(() => client.listNetworks(), []),
    optional(() => client.listProfiles(), []),
    optional(() => client.listImages(), []),
    optional(() => client.getCluster(), { enabled: false }),
  ]);
  const instances = (Array.isArray(rawInstances) ? rawInstances : []).map((instance) => projectInstance(instance, server?.name));
  const pools = await mapLimit(rawPools, snapshotConcurrency, async (pool) => {
    const resources = await optional(() => client.storagePoolResources(pool.name), {});
    return normalizePool(pool, resources?.space || {});
  });
  const health = { ...normalizeHostResources(rawResources || {}), pools };
  const placementRisk = await placementRiskFor(client, instances, cluster);
  const recoveryEntries = await mapLimit(instances, snapshotConcurrency, async (instance) => {
    const [rawSnapshots, schedule] = await Promise.all([
      optional(() => client.listSnapshots(instance.name), []),
      optional(() => getBackupSchedule(server?.id, instance.name), {}),
    ]);
    return [instance.name, {
      snapshots: (Array.isArray(rawSnapshots) ? rawSnapshots : []).map(normalizeSnapshot),
      schedule: schedule || {},
    }];
  });
  const recovery = Object.fromEntries(recoveryEntries);
  const snapshotsByInstance = Object.fromEntries(recoveryEntries.map(([name, value]) => [name, value.snapshots]));
  const confidence = evaluateConfidenceFromInputs({
    instances,
    host: health,
    snapshotsByInstance,
    placementRisk,
    guestUpdatesByInstance,
  });

  return {
    generatedAt: new Date(clock()).toISOString(),
    instances,
    health,
    resources: {
      networks: Array.isArray(rawNetworks) ? rawNetworks.length : 0,
      pools: pools.length,
      profiles: Array.isArray(rawProfiles) ? rawProfiles.length : 0,
      localImages: Array.isArray(rawImages) ? rawImages.length : 0,
    },
    confidence,
    recovery,
  };
}
