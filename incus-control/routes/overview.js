import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { summarizeServer } from '../lib/overview.js';

export function overviewRoutes({ getServerStore, clientFactory, getUpdatesStore, getConfidenceCache }) {
  const router = Router();
  router.get('/api/overview', asyncHandler(async (_req, res) => {
    const servers = await getServerStore().list();
    const summaries = await Promise.all(servers.map(async (s) => {
      try {
        const client = await clientFactory(s);
        const guestUpdatesByInstance = (await getUpdatesStore().snapshot()).guestUpdates[s.id] || {};
        const summary = await summarizeServer(client, s.name, guestUpdatesByInstance);
        getConfidenceCache?.().set(s.id, summary.confidence);
        return { id: s.id, name: s.name, ...summary };
      } catch {
        return { id: s.id, name: s.name, reachable: false };
      }
    }));
    const totals = summaries.reduce((acc, s) => {
      if (s.reachable) {
        acc.instances += s.instances.total;
        acc.running += s.instances.running;
        if (s.cluster?.enabled) acc.clusters += 1;
        const fc = s.fleetCapacity || {};
        acc.cpuThreads += fc.cpuThreads || 0;
        acc.memoryUsed += fc.memoryUsed || 0;
        acc.memoryTotal += fc.memoryTotal || 0;
        acc.storageUsed += fc.storageUsed || 0;
        acc.storageTotal += fc.storageTotal || 0;
      }
      return acc;
    }, { servers: summaries.length, instances: 0, running: 0, clusters: 0, cpuThreads: 0, memoryUsed: 0, memoryTotal: 0, storageUsed: 0, storageTotal: 0 });
    res.json({ totals, servers: summaries });
  }));
  return router;
}
