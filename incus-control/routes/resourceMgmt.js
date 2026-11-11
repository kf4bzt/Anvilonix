import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { POOL_DRIVERS, poolFormSchema, buildPoolConfig, validatePoolForm, validatePoolResize } from '../lib/storagePoolForm.js';
import { NETWORK_TYPES, networkFormSchema, buildNetworkConfig, validateNetworkForm } from '../lib/networkForm.js';
import { createNetworkWithRollback } from '../lib/createNetworkAction.js';
import { createStoragePoolWithRollback } from '../lib/createStoragePoolAction.js';
import { DEVICE_TYPES, deviceTypeSchema, buildDevices, validateProfile } from '../lib/profileForm.js';
import { CURATED_KEYS, PROTECTED_PREFIXES, CLOUD_INIT_KEYS, validateConfigEdit, mergeConfig } from '../lib/instanceConfig.js';
import { validateForwardForm, buildForwardConfig, FORWARD_PROTOCOLS } from '../lib/forwardForm.js';

const TYPES = {
  profiles: { get: (c, n) => c.getProfile(n), create: (c, b) => c.createProfile(b), update: (c, n, b) => c.updateProfile(n, b), del: (c, n) => c.deleteProfile(n) },
  networks: { get: (c, n) => c.getNetwork(n), create: (c, b) => c.createNetwork(b), update: (c, n, b) => c.updateNetwork(n, b), del: (c, n) => c.deleteNetwork(n) },
  // `target` lets the storage-pools GET read one cluster member's own config (size/source
  // can differ per member) instead of the pool's shared/merged view — profiles/networks
  // ignore the extra argument, no per-member config of that kind exists for them.
  'storage-pools': { get: (c, n, target) => c.getStoragePool(n, target), create: (c, b) => c.createStoragePool(b), update: (c, n, b) => c.updateStoragePool(n, b), del: (c, n) => c.deleteStoragePool(n) },
};

export function resourceMgmtRoutes({ getServerStore, clientFactory, invalidateDashboard = () => {} }) {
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
      res.json(await ops.get(c, req.params.name, req.query.target));
    }));
    // Storage pools, networks, and profiles use dedicated form-aware create/update below.
    if (type !== 'storage-pools' && type !== 'networks' && type !== 'profiles') {
      router.post(`/api/servers/:serverId/${type}`, admin, asyncHandler(async (req, res) => {
        const body = req.body || {};
        if (!body.name || typeof body.name !== 'string') return res.status(400).json({ error: 'name required' });
        const c = await clientFor(req, res); if (!c) return;
        await ops.create(c, body);
        invalidateDashboard(req.params.serverId);
        res.status(201).json({ ok: true, name: body.name });
      }));
      router.put(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
        const c = await clientFor(req, res); if (!c) return;
        await ops.update(c, req.params.name, req.body || {});
        invalidateDashboard(req.params.serverId);
        res.json({ ok: true });
      }));
    }
    router.delete(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      const result = await ops.del(c, req.params.name);
      invalidateDashboard(req.params.serverId);
      res.json(result);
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
    await createStoragePoolWithRollback(c, driver, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);
    invalidateDashboard(req.params.serverId);
    res.status(201).json({ ok: true, name });
  }));

  router.put('/api/servers/:serverId/storage-pools/:name', admin, asyncHandler(async (req, res) => {
    // `perMemberSize` (clustered pools only) is separate from `values`: size is a
    // per-member key like source, so it can't go through the single shared-config PUT
    // below — each entry gets its own targeted PUT, after fetching that MEMBER's own
    // current size (not the pool's merged view) to enforce grow-only against the right
    // baseline. `values.size` (standalone servers, no cluster members to target) still
    // goes through the normal path since there's only one node's config to begin with.
    const { driver, description = '', values = {}, perMemberSize = {} } = req.body || {};
    if (!POOL_DRIVERS.includes(driver)) return res.status(400).json({ error: 'unknown driver' });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getStoragePool(req.params.name);
    if (values.size) {
      const check = validatePoolResize(existing.config?.size, values.size);
      if (!check.ok) return res.status(400).json({ error: check.error });
    }
    const body = buildPoolConfig(driver, { description, ...values }, { edit: true, existing });
    // Validate every per-member resize BEFORE applying any of them — otherwise an earlier
    // member in the object could already be resized by the time a later one fails
    // validation, leaving the pool in a half-changed state instead of rejecting the
    // whole request cleanly.
    const memberEntries = Object.entries(perMemberSize).filter(([, size]) => size);
    const memberUpdates = [];
    for (const [member, newSize] of memberEntries) {
      const memberExisting = await c.getStoragePool(req.params.name, member);
      const check = validatePoolResize(memberExisting.config?.size, newSize);
      if (!check.ok) return res.status(400).json({ error: `${member}: ${check.error}` });
      // PUT replaces the whole per-member config — merge onto what's already there
      // (same reasoning as buildPoolConfig's edit path) so this doesn't silently wipe
      // that member's other per-member keys (e.g. source, though a source-backed member
      // should never reach here since the UI hides size editing for it).
      memberUpdates.push([member, {
        description: memberExisting.description || '',
        config: { ...(memberExisting.config || {}), size: newSize },
      }]);
    }
    await c.updateStoragePool(req.params.name, body);
    for (const [member, memberBody] of memberUpdates) await c.updateStoragePool(req.params.name, memberBody, member);
    invalidateDashboard(req.params.serverId);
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
    await createNetworkWithRollback(c, type, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);
    invalidateDashboard(req.params.serverId);
    res.status(201).json({ ok: true, name });
  }));

  router.put('/api/servers/:serverId/networks/:name', admin, asyncHandler(async (req, res) => {
    const { type, description = '', values = {} } = req.body || {};
    if (!NETWORK_TYPES.includes(type)) return res.status(400).json({ error: 'unknown network type' });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getNetwork(req.params.name);
    await c.updateNetwork(req.params.name, buildNetworkConfig(type, { description, ...values }, { edit: true, existing }));
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true });
  }));

  router.get('/api/profile-schema', asyncHandler(async (_req, res) => {
    const deviceSchemas = {};
    for (const t of DEVICE_TYPES) deviceSchemas[t] = deviceTypeSchema(t);
    res.json({ deviceTypes: DEVICE_TYPES, deviceSchemas, config: { curated: [...CURATED_KEYS, ...CLOUD_INIT_KEYS], protectedPrefixes: PROTECTED_PREFIXES } });
  }));

  router.post('/api/servers/:serverId/profiles', admin, asyncHandler(async (req, res) => {
    const { name, description = '', cpu, memory, cloudInitUserData, cloudInitVendorData, cloudInitNetworkConfig, config = {}, devices = [] } = req.body || {};
    const v = validateProfile({ name, devices });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const intent = validateConfigEdit({ description, cpu, memory, cloudInitUserData, cloudInitVendorData, cloudInitNetworkConfig, config }); // throws 400 on bad config
    const c = await clientFor(req, res); if (!c) return;
    await c.createProfile({ name, description: intent.description ?? description ?? '', config: mergeConfig({}, intent), devices: buildDevices(devices) });
    invalidateDashboard(req.params.serverId);
    res.status(201).json({ ok: true, name });
  }));

  router.put('/api/servers/:serverId/profiles/:name', admin, asyncHandler(async (req, res) => {
    const { description = '', cpu, memory, cloudInitUserData, cloudInitVendorData, cloudInitNetworkConfig, config = {}, devices = [] } = req.body || {};
    const v = validateProfile({ devices }, { edit: true });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const intent = validateConfigEdit({ description, cpu, memory, cloudInitUserData, cloudInitVendorData, cloudInitNetworkConfig, config });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getProfile(req.params.name);
    await c.updateProfile(req.params.name, { description: intent.description ?? existing.description ?? '', config: mergeConfig(existing.config || {}, intent), devices: buildDevices(devices) });
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true });
  }));

  // Network Forwards
  router.get('/api/servers/:serverId/networks/:name/forwards', admin, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const forwards = await c.listNetworkForwards(req.params.name);
    res.json((Array.isArray(forwards) ? forwards : []).map(normalizeForward));
  }));

  router.get('/api/servers/:serverId/networks/:name/forward-schema', asyncHandler(async (_req, res) => {
    res.json({ protocols: FORWARD_PROTOCOLS, schema: validateForwardForm({}) });
  }));

  router.post('/api/servers/:serverId/networks/:name/forwards', admin, asyncHandler(async (req, res) => {
    const v = validateForwardForm(req.body || {});
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    await c.createNetworkForward(req.params.name, buildForwardConfig(req.body));
    invalidateDashboard(req.params.serverId);
    res.status(201).json({ ok: true });
  }));

  router.delete('/api/servers/:serverId/networks/:name/forwards/:listenPort/:protocol', admin, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    await c.deleteNetworkForward(req.params.name, req.params.listenPort, req.params.protocol);
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true });
  }));

  function normalizeForward(f) {
    return {
      listenPort: f.listen_port || f.listenPort,
      protocol: f.protocol,
      targetAddress: f.target_address || f.targetAddress,
      targetPort: f.target_port || f.targetPort,
      description: f.description || '',
    };
  }

  // Global list endpoints (for topology dashboard)
  router.get('/api/servers/:serverId/networks', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const networks = await c.listNetworks();
    res.json(Array.isArray(networks) ? networks : []);
  }));

  router.get('/api/servers/:serverId/forwards', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const networks = await c.listNetworks();
    const lists = await Promise.all(networks.filter(n => n.managed).map(async n => {
      try {
        const forwards = await c.listNetworkForwards(n.name);
        return (Array.isArray(forwards) ? forwards : []).flatMap(f => {
          const rules = Array.isArray(f.ports) && f.ports.length ? f.ports : [f];
          return rules.map(rule => ({
            ...normalizeForward(rule), network: n.name,
            listenAddress: f.listen_address || '',
            targetAddress: rule.target_address || f.config?.['target_address'] || rule.targetAddress || '',
          }));
        });
      } catch (error) {
        // Physical and unsupported network types have no forward API.
        if ([400, 404, 501].includes(error.statusCode)) return [];
        throw error;
      }
    }));
    const allForwards = lists.flat();
    res.json(allForwards);
  }));

  return router;
}
