import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName } from '../lib/validate.js';

const GENERATED_MAC = /^volatile\.[^.]+\.hwaddr$/;

// Renames a STOPPED instance, bound to its UUID. Used to move an original aside before a
// restore reuses its name; nothing is deleted and the instance is never started or stopped here.
export function instanceRenameRoutes({ getServerStore, clientFactory, invalidateDashboard }) {
  const router = Router();
  const admin = requireRole('admin');
  router.post('/api/servers/:serverId/instances/:name/rename', admin, asyncHandler(async (req, res) => {
    const { newName, expectedUuid, releaseMac } = req.body || {};
    if (!isValidInstanceName(req.params.name) || !isValidInstanceName(newName)) return res.status(400).json({ error: 'invalid instance name' });
    if (newName === req.params.name) return res.status(400).json({ error: 'choose a different name' });
    if (typeof expectedUuid !== 'string' || !expectedUuid) return res.status(400).json({ error: 'expectedUuid is required' });
    if (releaseMac !== undefined && typeof releaseMac !== 'boolean') return res.status(400).json({ error: 'releaseMac must be true or false' });
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const c = await clientFactory(server);
    const inst = await c.getInstance(req.params.name);
    if (inst?.config?.['volatile.uuid'] !== expectedUuid) return res.status(409).json({ error: 'instance changed since review' });
    if (inst.status !== 'Stopped') return res.status(409).json({ error: 'stop the instance before renaming it' });
    let taken = true;
    try { await c.getInstance(newName); } catch (e) { if (e.statusCode === 404) taken = false; else throw e; }
    if (taken) return res.status(409).json({ error: 'an instance with that name already exists' });
    // A restored copy comes back with the original's MAC, and Incus won't start either
    // while both hold it. Done before the rename so a failure here changes nothing and
    // a retry is safe; Incus generates a new address when this instance next starts.
    if (releaseMac) {
      const config = Object.fromEntries(Object.entries(inst.config).filter(([k]) => !GENERATED_MAC.test(k)));
      if (Object.keys(config).length !== Object.keys(inst.config).length) {
        await c.putInstance(req.params.name, { architecture: inst.architecture, config, devices: inst.devices, ephemeral: inst.ephemeral, profiles: inst.profiles, stateful: inst.stateful, description: inst.description });
      }
    }
    await c.renameInstance(req.params.name, newName);
    invalidateDashboard?.(req.params.serverId);
    res.json({ ok: true, name: newName });
  }));
  return router;
}
