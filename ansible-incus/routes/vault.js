import { Router } from 'express';
import { writeFile } from 'node:fs/promises';
import { asyncHandler } from '../lib/asyncHandler.js';
import { resolvePlaybookPath } from '../lib/playbookRunSpec.js';
import { vaultView, vaultEncryptFile } from '../lib/vault.js';

export function vaultRoutes({ getConfig, spawn }) {
  const router = Router();

  router.post('/api/vault/decrypt', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let path;
    try { path = resolvePlaybookPath(cfg, { folderId: req.body?.folderId, name: req.body?.name }); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    try {
      const content = await vaultView(path, { vaultPasswordFile: cfg.vaultPasswordFile, spawn });
      res.json({ content });
    } catch (err) { res.status(400).json({ error: err.message }); }
  }));

  router.post('/api/vault/encrypt', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let path;
    try { path = resolvePlaybookPath(cfg, { folderId: req.body?.folderId, name: req.body?.name }); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    try {
      await writeFile(path, req.body?.content ?? '', 'utf8');
      await vaultEncryptFile(path, { vaultPasswordFile: cfg.vaultPasswordFile, spawn });
      res.json({ ok: true });
    } catch (err) { res.status(400).json({ error: err.message }); }
  }));

  return router;
}
