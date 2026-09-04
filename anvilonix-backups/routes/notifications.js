import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';

// Failure notifications, independent of incus-control — Anvilonix must work
// standalone. Same write-only secret pattern backup targets already use.
export function notificationRoutes({ getBackupStore, getAnvilonixSecret, postWebhook }) {
  const router = Router();
  const admin = requireRole('admin');
  const needSecret = (res) => {
    if (!getAnvilonixSecret()) { res.status(501).json({ error: 'notifications disabled: ANVILONIX_SECRET is not set' }); return false; }
    return true;
  };

  router.get('/api/notification-config', asyncHandler(async (_req, res) => {
    const config = await getBackupStore().getWebhookConfig();
    res.json({ configured: !!config, config });
  }));

  router.put('/api/notification-config', admin, asyncHandler(async (req, res) => {
    if (!needSecret(res)) return;
    const { url, flavor, authHeader, secret } = req.body || {};
    if (!url) return res.status(400).json({ error: 'url is required' });
    const secretEnc = secret && Object.keys(secret).length ? encryptSecret(secret, getAnvilonixSecret()) : (await getBackupStore().getRawWebhookConfig())?.secretEnc || null;
    const config = await getBackupStore().setWebhookConfig({
      url: String(url), flavor: ['generic', 'slack', 'discord'].includes(flavor) ? flavor : 'generic', authHeader: String(authHeader || ''), secretEnc,
    });
    res.json({ ok: true, config });
  }));

  router.delete('/api/notification-config', admin, asyncHandler(async (_req, res) => {
    await getBackupStore().setWebhookConfig(null);
    res.json({ ok: true });
  }));

  router.post('/api/notification-config/test', admin, asyncHandler(async (_req, res) => {
    const cfg = await getBackupStore().getRawWebhookConfig();
    if (!cfg) return res.status(400).json({ error: 'no webhook configured' });
    const authValue = cfg.secretEnc && getAnvilonixSecret() ? decryptSecret(cfg.secretEnc, getAnvilonixSecret()).token : undefined;
    await postWebhook({ url: cfg.url, flavor: cfg.flavor, authHeader: cfg.authHeader, authValue }, { status: 'success', sourceId: '', sourceName: 'Anvilonix', instance: 'test', name: 'This is a test notification.', error: '' });
    res.json({ ok: true });
  }));

  return router;
}
