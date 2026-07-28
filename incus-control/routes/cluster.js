import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeMember } from '../lib/clusterView.js';

export function clusterRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  const admin = requireRole('admin');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/cluster', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const cluster = await c.getCluster().catch(() => ({ enabled: false }));
    if (!cluster || !cluster.enabled) return res.json({ enabled: false });
    const raw = await c.listClusterMembers().catch(() => []);
    const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
      const name = m.server_name || m.name;
      const state = await c.getClusterMemberState(name).catch(() => null);
      return normalizeMember(m, state);
    }));
    res.json({ enabled: true, members });
  }));

  for (const action of ['evacuate', 'restore']) {
    router.post(`/api/servers/:serverId/cluster/members/:member/${action}`, admin, asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      res.json(await c.updateClusterMemberState(req.params.member, action));
    }));
  }

  return router;
}
