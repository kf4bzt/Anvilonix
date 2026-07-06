import { Router } from 'express';
import nodeCron from 'node-cron';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

export function scheduleRoutes({ store, scheduler, cron = nodeCron }) {
  const router = Router();

  router.get('/api/schedules', asyncHandler(async (_req, res) => {
    res.json(await store.list());
  }));

  router.post('/api/schedules', requireRole('operator'), asyncHandler(async (req, res) => {
    const { folderId, playbook, cron: expr, enabled } = req.body || {};
    if (!folderId || !playbook || !expr) return res.status(400).json({ error: 'folderId, playbook, cron required' });
    if (!cron.validate(expr)) return res.status(400).json({ error: 'invalid cron expression' });
    const entry = await store.add({ folderId, playbook, cron: expr, enabled: enabled !== false, createdBy: req.session.username });
    await scheduler.reload();
    res.status(201).json(entry);
  }));

  router.put('/api/schedules/:id', requireRole('operator'), asyncHandler(async (req, res) => {
    const patch = {};
    for (const k of ['folderId', 'playbook', 'cron', 'enabled']) {
      if (k in (req.body || {})) patch[k] = req.body[k];
    }
    if (patch.cron && !cron.validate(patch.cron)) return res.status(400).json({ error: 'invalid cron expression' });
    const updated = await store.update(req.params.id, patch);
    if (!updated) return res.status(404).json({ error: 'not found' });
    await scheduler.reload();
    res.json(updated);
  }));

  router.delete('/api/schedules/:id', requireRole('operator'), asyncHandler(async (req, res) => {
    const ok = await store.remove(req.params.id);
    if (!ok) return res.status(404).json({ error: 'not found' });
    await scheduler.reload();
    res.json({ ok: true });
  }));

  return router;
}
