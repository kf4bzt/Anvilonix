import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { bridgeContext, bridgePreview, createReviewedBridge } from '../lib/bridgeNetworks.js';

// Reviewed managed-bridge creation (Dashboard: Infrastructure → Resources → Create managed
// bridge). Previews never write; creation is bound to the reviewed revision and serialized
// per connection, and an uncertain outcome is reported, never retried or cleaned up.
export function networkBridgeRoutes({ getServerStore, clientFactory, invalidateDashboard = () => {} }) {
  const router = Router();
  const admin = requireRole('admin');
  const creating = new Set();

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/network-bridges/options', admin, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const { clustered, members } = await bridgeContext(c);
    res.set('Cache-Control', 'no-store').json({ clustered, members });
  }));

  router.post('/api/servers/:serverId/network-bridges/preview', admin, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.set('Cache-Control', 'no-store').json(await bridgePreview(c, req.body || {}));
  }));

  router.post('/api/servers/:serverId/network-bridges', admin, asyncHandler(async (req, res) => {
    const key = req.params.serverId;
    if (creating.has(key)) return res.status(409).json({ error: 'A bridge is already being created on this connection; wait for it to finish.' });
    const c = await clientFor(req, res); if (!c) return;
    creating.add(key);
    try {
      const result = await createReviewedBridge(c, req.body || {});
      invalidateDashboard(key);
      res.status(201).json(result);
    } finally { creating.delete(key); }
  }));

  return router;
}
