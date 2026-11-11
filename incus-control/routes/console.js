import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

export function consoleRoutes({ getServerStore, tickets }) {
  const router = Router();
  const operator = requireRole('operator');

  router.post('/api/servers/:serverId/instances/:name/console', operator, asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const mode = req.body?.mode;
    if (mode !== undefined && !['auto', 'shell', 'serial'].includes(mode)) {
      return res.status(400).json({ error: 'console mode must be auto, shell or serial' });
    }
    const ticket = tickets.issue({ serverId: req.params.serverId, name: req.params.name,
      ...(mode ? { mode } : {}) });
    res.json({ ticket });
  }));

  router.post('/api/servers/:serverId/instances/:name/logs/follow', operator, asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const ticket = tickets.issue({ serverId: req.params.serverId, name: req.params.name });
    res.json({ ticket });
  }));

  return router;
}
