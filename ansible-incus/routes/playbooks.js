import { Router } from 'express';
import { readdir, readFile, writeFile, unlink, access } from 'node:fs/promises';
import { getFolder, resolveInFolder } from '../lib/folders.js';
import { sanitizeName, isValidYaml } from '../lib/validate.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

export function playbookRoutes(getConfig) {
  const router = Router();

  async function folderFrom(req, res) {
    const cfg = await getConfig();
    const folder = getFolder(cfg, req.query.folderId);
    if (!folder) { res.status(400).json({ error: 'unknown folderId' }); return null; }
    return folder;
  }

  router.get('/api/playbooks', asyncHandler(async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const entries = await readdir(folder.path);
      res.json(entries.filter((n) => /\.ya?ml$/i.test(n)).sort().map((name) => ({ name })));
    } catch { res.json([]); }
  }));

  // Define download BEFORE the generic :name route so "download" is not captured as a name.
  router.get('/api/playbooks/:name/download', asyncHandler(async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const full = resolveInFolder(folder, sanitizeName(req.params.name));
      res.download(full);
    } catch (err) { res.status(400).json({ error: err.message }); }
  }));

  router.get('/api/playbooks/:name', asyncHandler(async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const full = resolveInFolder(folder, sanitizeName(req.params.name));
      const content = await readFile(full, 'utf8');
      res.json({ name: req.params.name, content });
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
      res.status(400).json({ error: err.message });
    }
  }));

  router.post('/api/playbooks', requireRole('operator'), asyncHandler(async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const name = sanitizeName(req.body?.name);
      const content = req.body?.content ?? '';
      const check = isValidYaml(content);
      if (!check.ok) return res.status(400).json({ error: `invalid YAML: ${check.error}` });
      const full = resolveInFolder(folder, name);
      // Atomic create: 'wx' fails with EEXIST if the file already exists (no TOCTOU window).
      try {
        await writeFile(full, content, { encoding: 'utf8', flag: 'wx' });
      } catch (err) {
        if (err.code === 'EEXIST') return res.status(400).json({ error: 'already exists' });
        throw err;
      }
      res.status(201).json({ name });
    } catch (err) { res.status(400).json({ error: err.message }); }
  }));

  router.put('/api/playbooks/:name', requireRole('operator'), asyncHandler(async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const name = sanitizeName(req.params.name);
      const content = req.body?.content ?? '';
      const check = isValidYaml(content);
      if (!check.ok) return res.status(400).json({ error: `invalid YAML: ${check.error}` });
      const full = resolveInFolder(folder, name);
      try { await access(full); } catch { return res.status(404).json({ error: 'not found' }); }
      await writeFile(full, content, 'utf8');
      res.json({ name });
    } catch (err) { res.status(400).json({ error: err.message }); }
  }));

  router.delete('/api/playbooks/:name', requireRole('operator'), asyncHandler(async (req, res) => {
    const folder = await folderFrom(req, res); if (!folder) return;
    try {
      const full = resolveInFolder(folder, sanitizeName(req.params.name));
      await unlink(full);
      res.json({ ok: true });
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
      res.status(400).json({ error: err.message });
    }
  }));

  return router;
}
