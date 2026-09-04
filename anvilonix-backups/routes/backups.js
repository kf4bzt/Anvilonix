import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeBackup, buildBackupSpec, backupName, backupFileName, isValidBackupName } from '../lib/backup.js';
import { decryptSecret } from '../lib/secretBox.js';

const remoteKey = (sourceId, instance, backup) => `${sourceId}/${instance}/${backup}.tar.gz`;

export function backupRoutes({ getSourceStore, incusClientFactory, openBackupStream, storageTarget, getAnvilonixSecret }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const source = await getSourceStore().get(req.params.sourceId);
    if (!source) { res.status(404).json({ error: 'unknown source' }); return null; }
    const raw = await getSourceStore().getRaw(req.params.sourceId);
    const cred = decryptSecret(raw.credEnc, getAnvilonixSecret());
    // `source` (credential-stripped) is safe to hand to route logic/logging;
    // `sourceWithCred` is only for building a live connection (Incus client,
    // export stream) and must never be sent back in an HTTP response.
    return { source, sourceWithCred: { ...source, ...cred }, client: incusClientFactory({ ...source, ...cred }) };
  }

  router.get('/api/sources/:sourceId/instances/:name/backups', asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    const raw = await ctx.client.listBackups(req.params.name).catch(() => []);
    res.json({ backups: (Array.isArray(raw) ? raw : []).map(normalizeBackup) });
  }));

  router.post('/api/sources/:sourceId/instances/:name/backups', operator, asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    const spec = buildBackupSpec({ name: backupName() });
    await ctx.client.createBackup(req.params.name, spec);
    const stream = await openBackupStream({ source: ctx.sourceWithCred, instance: req.params.name, backup: spec.name });
    await storageTarget.upload(stream, remoteKey(ctx.source.id, req.params.name, spec.name));
    // The copy on the source itself was only needed to produce the export —
    // Anvilonix's durable copy is the one just written to storageTarget.
    await ctx.client.deleteBackup(req.params.name, spec.name).catch(() => {});
    res.json({ ok: true, name: spec.name });
  }));

  router.get('/api/sources/:sourceId/instances/:name/backups/:backup/download', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    const stream = await storageTarget.download(remoteKey(req.params.sourceId, req.params.name, req.params.backup));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${backupFileName(req.params.name, req.params.backup)}"`);
    stream.on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'backup not found' }); else res.destroy(); });
    stream.pipe(res);
  }));

  router.delete('/api/sources/:sourceId/instances/:name/backups/:backup', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    await storageTarget.remove(remoteKey(req.params.sourceId, req.params.name, req.params.backup));
    res.json({ ok: true });
  }));

  return router;
}
