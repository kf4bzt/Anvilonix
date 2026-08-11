import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { projectInstance } from '../lib/instanceView.js';
import { normalizeHostResources, normalizeNetwork, normalizeProfile, normalizePool } from '../lib/health.js';
import { normalizeLocalImage } from '../lib/imageNormalize.js';
import { calculateInfrastructureConfidence, calculateWorkloadConfidence } from '../lib/confidenceEngine.js';

export function dashboardRoutes({ getServerStore, clientFactory, getUpdatesStore }) {
  const router = Router();

  router.get('/api/servers/:serverId/dashboard', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });

    const client = await clientFactory(server);
    const [rawInstances, rawResources, rawPools, rawNetworks, rawProfiles, rawImages, info, updates] = await Promise.all([
      client.listInstances(),
      client.getResources().catch(() => ({})),
      client.listStoragePools().catch(() => []),
      client.listNetworks().catch(() => []),
      client.listProfiles().catch(() => []),
      client.listImages().catch(() => []),
      client.serverInfo().catch(() => ({})),
      getUpdatesStore().snapshot().catch(() => ({ guestUpdates: {} })),
    ]);

    const pools = await Promise.all((Array.isArray(rawPools) ? rawPools : []).map(async (pool) => {
      const resources = await client.storagePoolResources(pool.name).catch(() => ({}));
      return normalizePool(pool, resources?.space || {});
    }));

    const host = { ...normalizeHostResources(rawResources || {}), pools };
    const instances = (Array.isArray(rawInstances) ? rawInstances : []).map((item) => projectInstance(item, server.name));
    const guestUpdatesByInstance = updates?.guestUpdates?.[server.id] || {};
    const workloads = await Promise.all(instances.map(async (instance) => {
      const snapshots = await client.listSnapshots(instance.name).catch(() => []);
      const confidence = calculateWorkloadConfidence({ instance, snapshots, host, guestUpdate: guestUpdatesByInstance[instance.name] });
      return { name: instance.name, category: instance.category, status: instance.status, confidence };
    }));

    res.json({
      instances,
      health: {
        ...host,
        version: info?.environment?.server_version || '',
      },
      resources: {
        networks: (Array.isArray(rawNetworks) ? rawNetworks : []).map(normalizeNetwork),
        pools,
        profiles: (Array.isArray(rawProfiles) ? rawProfiles : []).map(normalizeProfile),
      },
      localImagesCount: (Array.isArray(rawImages) ? rawImages : []).map(normalizeLocalImage).length,
      confidence: {
        infrastructure: calculateInfrastructureConfidence(workloads),
        workloads,
      },
      refreshedAt: new Date().toISOString(),
    });
  }));

  return router;
}
