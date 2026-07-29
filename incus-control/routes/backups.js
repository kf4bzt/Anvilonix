import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeBackup, buildBackupSpec, backupName, backupFileName, isValidBackupName } from '../lib/backup.js';

export function backupRoutes({ getServerStore, clientFactory, openBackupStream }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/instances/:name/backups', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const raw = await c.listBackups(req.params.name).catch(() => []);
    res.json({ backups: (Array.isArray(raw) ? raw : []).map(normalizeBackup) });
  }));

  router.post('/api/servers/:serverId/instances/:name/backups', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const spec = buildBackupSpec({
      name: backupName(),
      instanceOnly: !!(req.body && req.body.instanceOnly),
      expiresAt: (req.body && req.body.expiresAt) || '',
    });
    await c.createBackup(req.params.name, spec);
    res.json({ ok: true, name: spec.name });
  }));

  router.delete('/api/servers/:serverId/instances/:name/backups/:backup', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    const c = await clientFor(req, res); if (!c) return;
    await c.deleteBackup(req.params.name, req.params.backup);
    res.json({ ok: true });
  }));

  router.get('/api/servers/:serverId/instances/:name/backups/:backup/export', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const stream = await openBackupStream({ server, instance: req.params.name, backup: req.params.backup });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${backupFileName(req.params.name, req.params.backup)}"`);
    stream.on('error', () => { if (!res.headersSent) res.status(502).json({ error: 'backup export failed' }); else res.destroy(); });
    stream.pipe(res);
  }));

  return router;
}
