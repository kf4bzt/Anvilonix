import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { buildTopologySnapshot } from '../lib/topologySnapshot.js';
import { validateTopologyService } from '../lib/topologyDeclarations.js';

export function topologyRoutes({ getServerStore, clientFactory, getLoadBalancerStore, declarations }) {
  const router = Router();
  const admin = requireRole('admin');
  const serverFor = async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) res.status(404).json({ error: 'unknown server' });
    return server;
  };
  router.get('/api/servers/:serverId/topology', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const server = await serverFor(req, res); if (!server) return;
    res.json(await buildTopologySnapshot({ server, clientFactory, declarations,
      loadBalancers: () => getLoadBalancerStore().list() }));
  }));
  const save = asyncHandler(async (req, res) => {
    const server = await serverFor(req, res); if (!server) return;
    const parsed = validateTopologyService(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    if (req.params.id && parsed.value.dependsOn.includes(`service:${req.params.id}`)) return res.status(400).json({ error: 'a service cannot depend on itself' });
    const service = await declarations.save(server.id, parsed.value, req.params.id);
    if (!service) return res.status(404).json({ error: 'unknown service declaration' });
    res.status(req.params.id ? 200 : 201).json(service);
  });
  router.post('/api/servers/:serverId/topology/services', admin, save);
  router.put('/api/servers/:serverId/topology/services/:id', admin, save);
  router.delete('/api/servers/:serverId/topology/services/:id', admin, asyncHandler(async (req, res) => {
    const server = await serverFor(req, res); if (!server) return;
    if (!await declarations.remove(server.id, req.params.id)) return res.status(404).json({ error: 'unknown service declaration' });
    res.json({ ok: true });
  }));
  return router;
}
