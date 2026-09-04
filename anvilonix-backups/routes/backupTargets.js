import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';

export function backupTargetRoutes({ getBackupStore, getAnvilonixSecret, makeUploader }) {
  const router = Router();
  const admin = requireRole('admin');
  const needSecret = (res) => {
    if (!getAnvilonixSecret()) { res.status(501).json({ error: 'remote targets disabled: ANVILONIX_SECRET is not set' }); return false; }
    return true;
  };

  router.get('/api/backup-targets', admin, asyncHandler(async (_req, res) => {
    res.json({ targets: await getBackupStore().listTargets() });
  }));

  router.post('/api/backup-targets', admin, asyncHandler(async (req, res) => {
    if (!needSecret(res)) return;
    const { name, type, config, secret } = req.body || {};
    if (!['s3', 'sftp'].includes(type)) return res.status(400).json({ error: 'invalid target type' });
    const secretEnc = encryptSecret(secret || {}, getAnvilonixSecret());
    const target = await getBackupStore().addTarget({ name: String(name || '').slice(0, 80), type, config: config || {}, secretEnc });
    res.json({ ok: true, target });
  }));

  router.put('/api/backup-targets/:id', admin, asyncHandler(async (req, res) => {
    const { name, config, secret } = req.body || {};
    const patch = {};
    if (name != null) patch.name = String(name).slice(0, 80);
    if (config) patch.config = config;
    if (secret && Object.keys(secret).length) { if (!needSecret(res)) return; patch.secretEnc = encryptSecret(secret, getAnvilonixSecret()); }
    const target = await getBackupStore().updateTarget(req.params.id, patch);
    if (!target) return res.status(404).json({ error: 'unknown target' });
    res.json({ ok: true, target });
  }));

  router.delete('/api/backup-targets/:id', admin, asyncHandler(async (req, res) => {
    await getBackupStore().deleteTarget(req.params.id);
    res.json({ ok: true });
  }));

  router.post('/api/backup-targets/:id/test', admin, asyncHandler(async (req, res) => {
    if (!needSecret(res)) return;
    const target = await getBackupStore().getRawTarget(req.params.id);
    if (!target) return res.status(404).json({ error: 'unknown target' });
    const secret = decryptSecret(target.secretEnc, getAnvilonixSecret());
    await makeUploader(target, secret).test();
    res.json({ ok: true });
  }));

  return router;
}
