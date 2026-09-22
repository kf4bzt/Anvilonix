import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

export function dashboardSnapshotRoutes({ getServerStore, getDashboardSnapshotCache, buildInstancesSnapshot }) {
  const router = Router();

  router.get('/api/servers/:serverId/dashboard-snapshot', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });

    // Instance status does not need every snapshot list. Bypass the full
    // snapshot cache so a fast paint cannot be stored as the complete view.
    if (req.query.scope === 'instances' && buildInstancesSnapshot) {
      const started = Date.now();
      const value = await buildInstancesSnapshot(req.params.serverId);
      res.set('Server-Timing', `dashboard;dur=${Math.max(0, Date.now() - started)}, cache;desc="bypass"`);
      return res.json(value);
    }

    const { value, status, durationMs } = await getDashboardSnapshotCache().get(req.params.serverId, {
      force: req.query.refresh === '1',
    });
    res.set('Server-Timing', `dashboard;dur=${durationMs}, cache;desc="${status}"`);
    res.json(value);
  }));

  return router;
}
