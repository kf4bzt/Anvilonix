import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName } from '../lib/validate.js';
import { instanceReadings } from '../lib/instanceReadings.js';
import { guestStorage } from '../lib/guestStorage.js';
import { guestNetwork } from '../lib/guestNetwork.js';
import { readinessCommand, parseReadinessResult } from '../lib/deploymentReadiness.js';
import { guestShutdownOptions } from '../lib/guestShutdown.js';
import { checkpointOptions, checkpointPreview, checkpointActionPreview } from '../lib/checkpoints.js';
import { drillChecks } from '../lib/drillChecks.js';

// Read-only views of a running instance. Guest commands are fixed in the lib modules;
// nothing from the request body reaches one except a validated loopback readiness check.
export function instanceInspectionRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  const admin = requireRole('admin');
  const operator = requireRole('operator');
  const running = new Set();

  async function clientFor(req, res) {
    if (!isValidInstanceName(req.params.name)) { res.status(400).json({ error: 'invalid instance name' }); return null; }
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  // These run commands in the guest one after another, so one at a time per instance.
  function inspection(kind, inspect) {
    return asyncHandler(async (req, res) => {
      const c = await clientFor(req, res); if (!c) return;
      const key = `${kind}/${req.params.serverId}/${req.params.name}`;
      if (running.has(key)) return res.status(409).json({ error: 'This inspection is already running; wait for it to finish.' });
      running.add(key);
      try { res.set('Cache-Control', 'no-store').json(await inspect(c, req.params.name, req)); }
      finally { running.delete(key); }
    });
  }

  router.get('/api/servers/:serverId/instances/:name/resource-readings', admin, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.set('Cache-Control', 'no-store').json(await instanceReadings(c, req.params.name));
  }));
  router.post('/api/servers/:serverId/instances/:name/guest-storage', admin, inspection('storage', guestStorage));
  router.post('/api/servers/:serverId/instances/:name/guest-network', admin, inspection('network', guestNetwork));
  router.post('/api/servers/:serverId/instances/:name/drill-checks', admin, inspection('drill', (c, name, req) => drillChecks(c, name, req.body || {})));

  // Review steps only: these report what an action would do and change nothing.
  router.get('/api/servers/:serverId/instances/:name/guest-shutdown/options', admin, inspection('shutdown', guestShutdownOptions));
  router.get('/api/servers/:serverId/instances/:name/checkpoints/options', admin, inspection('checkpoints', checkpointOptions));
  router.post('/api/servers/:serverId/instances/:name/checkpoints/preview', admin, inspection('checkpoint-preview', (c, name, req) => checkpointPreview(c, name, { snapshotName: req.body?.snapshotName })));
  router.post('/api/servers/:serverId/instances/:name/checkpoints/action-preview', admin, inspection('checkpoint-action', (c, name, req) => checkpointActionPreview(c, name, { action: req.body?.action, snapshotName: req.body?.snapshotName })));

  router.post('/api/servers/:serverId/instances/:name/readiness', operator, asyncHandler(async (req, res) => {
    let command;
    try { command = readinessCommand(req.body?.check); } catch { return res.status(400).json({ error: 'Invalid HTTP readiness check' }); }
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    if (inst?.status !== 'Running') return res.status(409).json({ error: 'Readiness can only be checked on a running instance' });
    let result;
    try { result = parseReadinessResult(await c.execNonInteractive(req.params.name, command)); } catch { return res.status(502).json({ error: 'Guest readiness check unavailable' }); }
    res.set('Cache-Control', 'no-store').json(result);
  }));
  return router;
}
