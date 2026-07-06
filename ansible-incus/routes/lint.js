import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { resolvePlaybookPath } from '../lib/playbookRunSpec.js';
import { lintPlaybook } from '../lib/lint.js';
import { requireRole } from '../auth/auth.js';

export function lintRoutes({ getConfig, spawn }) {
  const router = Router();
  router.post('/api/playbooks/:name/lint', requireRole('operator'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let path;
    try { path = resolvePlaybookPath(cfg, { folderId: req.query.folderId, name: req.params.name }); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    res.json(await lintPlaybook(path, { spawn }));
  }));
  return router;
}
