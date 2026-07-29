import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeMember } from '../lib/clusterView.js';
import { isValidMemberName } from '../lib/validate.js';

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

  router.post('/api/servers/:serverId/cluster/enable', admin, asyncHandler(async (req, res) => {
    const serverName = ((req.body && req.body.serverName) || '').trim();
    const httpsAddress = ((req.body && req.body.httpsAddress) || '').trim();
    if (!isValidMemberName(serverName)) return res.status(400).json({ error: 'invalid member name' });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getCluster().catch(() => null);
    if (existing && existing.enabled) return res.status(409).json({ error: 'clustering is already enabled' });
    if (httpsAddress) await c.setServerConfig({ 'cluster.https_address': httpsAddress });
    await c.enableCluster(serverName);
    res.json({ ok: true });
  }));

  router.post('/api/servers/:serverId/cluster/members', admin, asyncHandler(async (req, res) => {
    const serverName = ((req.body && req.body.serverName) || '').trim();
    if (!isValidMemberName(serverName)) return res.status(400).json({ error: 'invalid member name' });
    const c = await clientFor(req, res); if (!c) return;
    const result = await c.createClusterMember(serverName);
    // Token field/format varies by Incus version; surface the best-known field, else the raw result.
    const token = (result && (result.join_token || result.token)) || result;
    res.json({ member: serverName, token });
  }));

  router.delete('/api/servers/:serverId/cluster/members/:member', admin, asyncHandler(async (req, res) => {
    const force = req.query.force === '1' || req.query.force === 'true';
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.deleteClusterMember(req.params.member, force));
  }));

  return router;
}
