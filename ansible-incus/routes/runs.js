import { Router } from 'express';
import { existsSync } from 'node:fs';
import { asyncHandler } from '../lib/asyncHandler.js';
import { adhocCommand } from '../lib/command.js';
import { playbookRunSpec } from '../lib/playbookRunSpec.js';
import { requireRole } from '../auth/auth.js';

const RUN_ID = /^[0-9a-f-]{36}$/i;

export function runRoutes({ getConfig, runner, store, tickets }) {
  const router = Router();

  router.get('/api/ws-ticket', asyncHandler(async (_req, res) => {
    res.json({ ticket: tickets.issue() });
  }));

  router.post('/api/run/playbook', requireRole('operator'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let spec;
    try {
      spec = playbookRunSpec(cfg, { folderId: req.body?.folderId, name: req.body?.name, check: req.body?.check });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    try {
      const run = await runner.start({ type: 'playbook', ...spec, user: req.session.username });
      res.status(202).json({ runId: run.id });
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  }));

  router.post('/api/run/adhoc', requireRole('operator'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    const pattern = req.body?.pattern;
    if (!pattern) return res.status(400).json({ error: 'pattern required' });
    const module = req.body?.module || 'ping';
    const inventoryPath = cfg.inventoryPath && existsSync(cfg.inventoryPath) ? cfg.inventoryPath : null;
    const { cmd, args } = adhocCommand({
      pattern, module, args: req.body?.args || '', inventoryPath,
      check: !!req.body?.check, vaultPasswordFile: cfg.vaultPasswordFile || null });
    try {
      const run = await runner.start({ type: 'adhoc', target: `adhoc:${pattern}:${module}`, cmd, args, user: req.session.username });
      res.status(202).json({ runId: run.id });
    } catch (err) { res.status(409).json({ error: err.message }); }
  }));

  router.post('/api/run/:id/cancel', requireRole('operator'), asyncHandler(async (req, res) => {
    if (!RUN_ID.test(req.params.id)) return res.status(400).json({ error: 'invalid id' });
    res.json({ cancelled: runner.cancel(req.params.id) });
  }));

  router.get('/api/history', asyncHandler(async (_req, res) => {
    res.json(await store.list());
  }));

  router.get('/api/history/:id/log', asyncHandler(async (req, res) => {
    if (!RUN_ID.test(req.params.id)) return res.status(400).json({ error: 'invalid id' });
    try { res.type('text/plain').send(await store.readLog(req.params.id)); }
    catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
      throw err;
    }
  }));

  return router;
}
