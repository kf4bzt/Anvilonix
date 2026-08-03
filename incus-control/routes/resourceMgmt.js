import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { POOL_DRIVERS, poolFormSchema, buildPoolConfig, validatePoolForm, buildClusterCreate } from '../lib/storagePoolForm.js';
import { NETWORK_TYPES, networkFormSchema, buildNetworkConfig, validateNetworkForm, buildNetworkCluster } from '../lib/networkForm.js';

const TYPES = {
  profiles: { get: (c, n) => c.getProfile(n), create: (c, b) => c.createProfile(b), update: (c, n, b) => c.updateProfile(n, b), del: (c, n) => c.deleteProfile(n) },
  networks: { get: (c, n) => c.getNetwork(n), create: (c, b) => c.createNetwork(b), update: (c, n, b) => c.updateNetwork(n, b), del: (c, n) => c.deleteNetwork(n) },
  'storage-pools': { get: (c, n) => c.getStoragePool(n), create: (c, b) => c.createStoragePool(b), update: (c, n, b) => c.updateStoragePool(n, b), del: (c, n) => c.deleteStoragePool(n) },
};

export function resourceMgmtRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  const admin = requireRole('admin');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  for (const [type, ops] of Object.entries(TYPES)) {
    // admin-only: returns the raw Incus object (config/devices may hold secrets); only admins edit.
    router.get(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      res.json(await ops.get(c, req.params.name));
    }));
    // Storage pools and networks use the dedicated form-aware create/update below; profiles stay generic.
    if (type !== 'storage-pools' && type !== 'networks') {
      router.post(`/api/servers/:serverId/${type}`, admin, asyncHandler(async (req, res) => {
        const body = req.body || {};
        if (!body.name || typeof body.name !== 'string') return res.status(400).json({ error: 'name required' });
        const c = await clientFor(req, res); if (!c) return;
        await ops.create(c, body);
        res.status(201).json({ ok: true, name: body.name });
      }));
      router.put(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
        const c = await clientFor(req, res); if (!c) return;
        await ops.update(c, req.params.name, req.body || {});
        res.json({ ok: true });
      }));
    }
    router.delete(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      res.json(await ops.del(c, req.params.name));
    }));
  }

  // Storage-pool form schema (field metadata; no secrets) — any authenticated user.
  router.get('/api/storage-pool-schemas', asyncHandler(async (_req, res) => {
    const schemas = {};
    for (const d of POOL_DRIVERS) schemas[d] = poolFormSchema(d);
    res.json({ drivers: POOL_DRIVERS, schemas });
  }));

  router.post('/api/servers/:serverId/storage-pools', admin, asyncHandler(async (req, res) => {
    const { driver, name, description = '', values = {}, perMember = [] } = req.body || {};
    if (!POOL_DRIVERS.includes(driver)) return res.status(400).json({ error: 'unknown driver' });
    const v = validatePoolForm(driver, { name, ...values });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    const plan = buildClusterCreate(driver, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);
    try {
      for (const step of plan) await c.createStoragePool(step.body, step.target);
    } catch (err) {
      await c.deleteStoragePool(name).catch(() => {}); // best-effort rollback of the pending pool
      throw err;
    }
    res.status(201).json({ ok: true, name });
  }));

  router.put('/api/servers/:serverId/storage-pools/:name', admin, asyncHandler(async (req, res) => {
    const { driver, description = '', values = {} } = req.body || {};
    if (!POOL_DRIVERS.includes(driver)) return res.status(400).json({ error: 'unknown driver' });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getStoragePool(req.params.name);
    const body = buildPoolConfig(driver, { description, ...values }, { edit: true, existing });
    await c.updateStoragePool(req.params.name, body);
    res.json({ ok: true });
  }));

  router.get('/api/network-schemas', asyncHandler(async (_req, res) => {
    const schemas = {};
    for (const t of NETWORK_TYPES) schemas[t] = networkFormSchema(t);
    res.json({ types: NETWORK_TYPES, schemas });
  }));

  router.post('/api/servers/:serverId/networks', admin, asyncHandler(async (req, res) => {
    const { type, name, description = '', values = {}, perMember = [] } = req.body || {};
    if (!NETWORK_TYPES.includes(type)) return res.status(400).json({ error: 'unknown network type' });
    const v = validateNetworkForm(type, { name, ...values }, Array.isArray(perMember) ? perMember : []);
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    const plan = buildNetworkCluster(type, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);
    try {
      for (const step of plan) await c.createNetwork(step.body, step.target);
    } catch (err) {
      await c.deleteNetwork(name).catch(() => {});
      throw err;
    }
    res.status(201).json({ ok: true, name });
  }));

  router.put('/api/servers/:serverId/networks/:name', admin, asyncHandler(async (req, res) => {
    const { type, description = '', values = {} } = req.body || {};
    if (!NETWORK_TYPES.includes(type)) return res.status(400).json({ error: 'unknown network type' });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getNetwork(req.params.name);
    await c.updateNetwork(req.params.name, buildNetworkConfig(type, { description, ...values }, { edit: true, existing }));
    res.json({ ok: true });
  }));

  return router;
}
