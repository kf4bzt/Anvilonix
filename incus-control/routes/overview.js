import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { summarizeServer } from '../lib/overview.js';
import { labelFor } from '../lib/confidenceEngine.js';

export function overviewRoutes({ getServerStore, clientFactory, getUpdatesStore, getConfidenceCache, getAlertStore }) {
  const router = Router();
  router.get('/api/overview', asyncHandler(async (_req, res) => {
    const servers = await getServerStore().list();
    const updatesSnap = await getUpdatesStore().snapshot();
    const summaries = await Promise.all(servers.map(async (s) => {
      try {
        const client = await clientFactory(s);
        const guestUpdatesByInstance = updatesSnap.guestUpdates[s.id] || {};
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
        const daemon = updatesSnap.daemon[s.id];
        if (daemon?.outdated || daemon?.mismatched) acc.outdatedServers += 1;
        if (typeof s.confidence?.score === 'number') {
          acc._confidenceSum += s.confidence.score;
          acc._confidenceCount += 1;
        }
      }
      return acc;
    }, {
      servers: summaries.length, instances: 0, running: 0, clusters: 0, cpuThreads: 0, memoryUsed: 0, memoryTotal: 0, storageUsed: 0, storageTotal: 0,
      outdatedServers: 0, _confidenceSum: 0, _confidenceCount: 0,
    });
    const confidenceScore = totals._confidenceCount ? Math.round(totals._confidenceSum / totals._confidenceCount) : null;
    totals.confidence = confidenceScore === null ? null : { score: confidenceScore, label: labelFor(confidenceScore) };
    delete totals._confidenceSum;
    delete totals._confidenceCount;
    const { active } = await getAlertStore().snapshot();
    totals.alerts = {
      total: active.length,
      critical: active.filter((a) => a.severity === 'critical').length,
      warning: active.filter((a) => a.severity === 'warning').length,
    };
    res.json({ totals, servers: summaries });
  }));
  return router;
}
