import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { normalizeHostResources, normalizeNetwork, normalizeProfile } from '../lib/health.js';
import { assembleStoragePools } from '../lib/assembleStoragePools.js';

export function healthRoutes({ getServerStore, clientFactory }) {
  const router = Router();

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/health', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [resources, pools] = await Promise.all([c.getResources(), assembleStoragePools(c)]);
    let version = '';
    try { const info = await c.serverInfo(); version = (info.environment && info.environment.server_version) || ''; } catch { /* leave blank */ }
    res.json({ ...normalizeHostResources(resources), pools, version });
  }));

  router.get('/api/servers/:serverId/resources', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [nets, pools, profs] = await Promise.all([c.listNetworks(), assembleStoragePools(c), c.listProfiles()]);
    res.json({
      networks: (Array.isArray(nets) ? nets : []).map(normalizeNetwork),
      pools,
      profiles: (Array.isArray(profs) ? profs : []).map(normalizeProfile),
    });
  }));

  return router;
}
