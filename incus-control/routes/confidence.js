import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { normalizeHostResources, normalizePool } from '../lib/health.js';
import { projectInstance } from '../lib/instanceView.js';
import { calculateInfrastructureConfidence, calculateWorkloadConfidence } from '../lib/confidenceEngine.js';

export function confidenceRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  router.get('/api/servers/:serverId/confidence', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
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
    const instances = (Array.isArray(rawInstances) ? rawInstances : []).map((item) => projectInstance(item, server.name));
    const workloads = await Promise.all(instances.map(async (instance) => {
      const snapshots = await client.listSnapshots(instance.name).catch(() => []);
      const confidence = calculateWorkloadConfidence({ instance, snapshots, host });
      return { name: instance.name, category: instance.category, status: instance.status, confidence };
    }));
    res.json({ infrastructure: calculateInfrastructureConfidence(workloads), workloads });
  }));
  return router;
}
