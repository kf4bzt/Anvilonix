import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { evaluateServerConfidence } from '../lib/overview.js';

export function confidenceRoutes({ getServerStore, clientFactory, getUpdatesStore, getConfidenceCache }) {
  const router = Router();
  router.get('/api/servers/:serverId/confidence', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    const guestUpdatesByInstance = (await getUpdatesStore().snapshot()).guestUpdates[server.id] || {};
    const { infrastructure, workloads } = await evaluateServerConfidence(client, server.name, guestUpdatesByInstance);
    getConfidenceCache?.().set(server.id, { score: infrastructure.score, label: infrastructure.label });
    res.json({ infrastructure, workloads });
  }));
  return router;
}
