import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeSnapshot, scheduleFromConfig, buildScheduleConfig, isValidSnapshotName } from '../lib/snapshot.js';

export function snapshotRoutes({ getServerStore, clientFactory }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/instances/:name/snapshots', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [snaps, inst] = await Promise.all([c.listSnapshots(req.params.name), c.getInstance(req.params.name)]);
    res.json({
      snapshots: (Array.isArray(snaps) ? snaps : []).map(normalizeSnapshot),
      schedule: scheduleFromConfig(inst && inst.config),
    });
  }));

  router.post('/api/servers/:serverId/instances/:name/snapshots', operator, asyncHandler(async (req, res) => {
    const snap = (req.body && req.body.name) || '';
    if (!isValidSnapshotName(snap)) return res.status(400).json({ error: 'invalid snapshot name' });
    const c = await clientFor(req, res); if (!c) return;
    await c.createSnapshot(req.params.name, snap, false);
    res.status(201).json({ ok: true, name: snap });
  }));

  router.delete('/api/servers/:serverId/instances/:name/snapshots/:snap', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.deleteSnapshot(req.params.name, req.params.snap));
  }));

  router.post('/api/servers/:serverId/instances/:name/snapshots/:snap/restore', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.restoreSnapshot(req.params.name, req.params.snap));
  }));

  router.put('/api/servers/:serverId/instances/:name/snapshot-schedule', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    await c.patchInstance(req.params.name, { config: buildScheduleConfig(req.body || {}) });
    res.json({ ok: true });
  }));

  return router;
}
