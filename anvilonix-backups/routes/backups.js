import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { backupFileName, isValidBackupName } from '../lib/backup.js';
import { performBackup } from '../lib/performBackup.js';
import { parseSchedule, nextDue } from '../lib/backupSchedule.js';
import { decryptSecret } from '../lib/secretBox.js';

const remoteDir = (sourceId, instance) => `${sourceId}/${instance}/`;
const remoteKey = (sourceId, instance, backup) => `${remoteDir(sourceId, instance)}${backup}.tar.gz`;

export function backupRoutes({ getSourceStore, incusClientFactory, openBackupStream, storageTarget, getAnvilonixSecret, getBackupStore }) {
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

  // Reads Anvilonix's own storage, never the source: the on-source copy is
  // deleted right after export (see the create route below), so the source
  // itself has no record of a backup once it exists here. Anvilonix's storage
  // is the sole source of truth for what backups exist.
  router.get('/api/sources/:sourceId/instances/:name/backups', asyncHandler(async (req, res) => {
    const source = await getSourceStore().get(req.params.sourceId);
    if (!source) return res.status(404).json({ error: 'unknown source' });
    const prefix = remoteDir(source.id, req.params.name);
    const keys = await storageTarget.list(prefix);
    const backups = await Promise.all(keys.map(async (key) => {
      const info = await storageTarget.stat(key);
      const name = key.slice(prefix.length).replace(/\.tar\.gz$/, '');
      return { name, file: backupFileName(req.params.name, name), bytes: info.size, createdAt: info.mtime, expiresAt: '', instanceOnly: false, optimizedStorage: true };
    }));
    backups.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)); // newest first
    res.json({ backups });
  }));

  router.post('/api/sources/:sourceId/instances/:name/backups', operator, asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    const result = await performBackup({ source: ctx.sourceWithCred, instance: req.params.name, client: ctx.client, storageTarget, openBackupStream });
    res.json({ ok: true, name: result.name });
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

  router.get('/api/sources/:sourceId/instances/:name/backup-schedule', asyncHandler(async (req, res) => {
    res.json({ schedule: await getBackupStore().getSchedule(req.params.sourceId, req.params.name) });
  }));

  router.put('/api/sources/:sourceId/instances/:name/backup-schedule', operator, asyncHandler(async (req, res) => {
    const parsed = parseSchedule(req.body || {});
    const nextDueAt = parsed.enabled ? nextDue(parsed, Date.now()) : null;
    const saved = await getBackupStore().setSchedule(req.params.sourceId, req.params.name, { ...parsed, nextDueAt });
    res.json({ ok: true, schedule: saved });
  }));

  router.get('/api/backup-runs', asyncHandler(async (req, res) => {
    const runs = await getBackupStore().listRuns({ limit: Number(req.query.limit) || 100, sourceId: req.query.sourceId, instance: req.query.instance });
    // A failed run never produced an archive — nothing to build a filename from.
    res.json({ runs: runs.map((r) => ({ ...r, file: r.name ? backupFileName(r.instance, r.name) : '' })) });
  }));

  return router;
}
