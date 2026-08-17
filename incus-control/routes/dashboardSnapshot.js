import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

export function dashboardSnapshotRoutes({ getServerStore, getDashboardSnapshotCache }) {
  const router = Router();

  router.get('/api/servers/:serverId/dashboard-snapshot', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });

    const { value, status, durationMs } = await getDashboardSnapshotCache().get(req.params.serverId, {
      force: req.query.refresh === '1',
    });
    res.set('Server-Timing', `dashboard;dur=${durationMs}, cache;desc="${status}"`);
    res.json(value);
  }));

  return router;
}
