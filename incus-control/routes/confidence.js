import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { evaluateServerConfidence } from '../lib/overview.js';

export function confidenceRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  router.get('/api/servers/:serverId/confidence', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    const { infrastructure, workloads } = await evaluateServerConfidence(client, server.name);
    res.json({ infrastructure, workloads });
  }));
  return router;
}
