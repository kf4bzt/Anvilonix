import { normalizeHostResources, normalizePool } from './health.js';
import { projectInstance } from './instanceView.js';
import { evaluateConfidenceFromInputs } from './overview.js';
import { detectPlacementSkew } from './confidenceEngine.js';
import { mapLimit } from './mapLimit.js';
import { normalizeSnapshot, scheduleFromConfig } from './snapshot.js';
import { matchSourceForServer } from './anvilonixStatus.js';

async function optional(load, fallback) {
  try {
    return await load();
  } catch {
    return fallback;
  }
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
  getRecoveryMetadata = async () => ({}),
  clock = () => Date.now(),
  snapshotConcurrency = 4,
  // The instance list is the hot path. Recovery reads one snapshot collection
  // per instance, so a status change can paint before that work starts.
  includeRecovery = true,
  // Pre-fetched fetchAnvilonixStatus() result, or null if the integration is
  // unreachable/unconfigured — matched to this server internally (below) since
  // this function already has the `server` object matchSourceForServer needs.
  anvilonixStatus = null,
} = {}) {
  const anvilonixSource = matchSourceForServer(anvilonixStatus?.sources, server);
  const rawInstances = await client.listInstances();
  const [rawResources, rawPools, rawNetworks, rawProfiles, rawImages, cluster, serverInfo] = await Promise.all([
    optional(() => client.getResources(), {}),
    optional(() => client.listStoragePools(), []),
    optional(() => client.listNetworks(), []),
    optional(() => client.listProfiles(), []),
    optional(() => client.listImages(), []),
    optional(() => client.getCluster(), { enabled: false }),
    optional(() => client.serverInfo(), {}),
  ]);
  const instances = (Array.isArray(rawInstances) ? rawInstances : []).map((instance) => projectInstance(instance, server?.name));
  const pools = await mapLimit(rawPools, snapshotConcurrency, async (pool) => {
    const resources = await optional(() => client.storagePoolResources(pool.name), {});
    return normalizePool(pool, resources?.space || {});
  });
  const version = (serverInfo && serverInfo.environment && serverInfo.environment.server_version) || '';
  const health = { ...normalizeHostResources(rawResources || {}), pools, version };
  const placementRisk = await placementRiskFor(client, instances, cluster);
  const recoveryEntries = includeRecovery ? await mapLimit(instances, snapshotConcurrency, async (instance, index) => {
    const [rawSnapshots, metadata] = await Promise.all([
      optional(() => client.listSnapshots(instance.name), []),
      optional(() => getRecoveryMetadata(server?.id, instance.name), {}),
    ]);
    return [instance.name, {
      snapshots: (Array.isArray(rawSnapshots) ? rawSnapshots : []).map(normalizeSnapshot).map((snapshot) => {
        const recoveryMetadata = metadata && metadata[snapshot.name];
        return recoveryMetadata ? { ...snapshot, metadata: recoveryMetadata } : snapshot;
      }),
      schedule: scheduleFromConfig(rawInstances[index]?.config),
    }];
  }) : [];
  const recovery = Object.fromEntries(recoveryEntries);
  const snapshotsByInstance = Object.fromEntries(recoveryEntries.map(([name, value]) => [name, value.snapshots]));
  const confidence = evaluateConfidenceFromInputs({
    instances,
    host: health,
    snapshotsByInstance,
    placementRisk,
    guestUpdatesByInstance,
    anvilonixStatus,
    anvilonixSource,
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
