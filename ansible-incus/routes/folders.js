import { Router } from 'express';
import { addFolder, removeFolder } from '../lib/folders.js';
import { saveConfig } from '../lib/config.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

export function folderRoutes(getConfig, configPath) {
  const router = Router();

  router.get('/api/folders', asyncHandler(async (_req, res) => {
    const cfg = await getConfig();
    res.json(cfg.playbookFolders);
  }));

  router.post('/api/folders', requireRole('admin'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    try {
      const entry = addFolder(cfg, { label: req.body?.label, path: req.body?.path });
      await saveConfig(configPath, cfg);
      res.status(201).json(entry);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }));

  router.delete('/api/folders/:id', requireRole('admin'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    try {
      removeFolder(cfg, req.params.id);
      await saveConfig(configPath, cfg);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }));

  return router;
}
