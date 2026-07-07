import { Router } from 'express';
import { writeFile, rename, unlink } from 'node:fs/promises';
import { asyncHandler } from '../lib/asyncHandler.js';
import { resolvePlaybookPath } from '../lib/playbookRunSpec.js';
import { vaultView, vaultEncryptFile } from '../lib/vault.js';
import { requireRole } from '../auth/auth.js';

export function vaultRoutes({ getConfig, spawn }) {
  const router = Router();

  router.post('/api/vault/decrypt', requireRole('operator'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    let path;
    try { path = resolvePlaybookPath(cfg, { folderId: req.body?.folderId, name: req.body?.name }); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    try {
      const content = await vaultView(path, { vaultPasswordFile: cfg.vaultPasswordFile, spawn });
      res.json({ content });
    } catch (err) { res.status(400).json({ error: err.message }); }
  }));

  router.post('/api/vault/encrypt', requireRole('operator'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    if (!cfg.vaultPasswordFile) return res.status(400).json({ error: 'no vault password file configured' });
    let path;
    try { path = resolvePlaybookPath(cfg, { folderId: req.body?.folderId, name: req.body?.name }); }
    catch (err) { return res.status(400).json({ error: err.message }); }
    const tmp = path + '.acp-tmp';
    try {
      await writeFile(tmp, req.body?.content ?? '', 'utf8');
      await vaultEncryptFile(tmp, { vaultPasswordFile: cfg.vaultPasswordFile, spawn });
      await rename(tmp, path);
      res.json({ ok: true });
    } catch (err) {
      try { await unlink(tmp); } catch {}
      res.status(400).json({ error: err.message });
    }
  }));

  return router;
}
