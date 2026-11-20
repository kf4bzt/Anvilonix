import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';
import { FLAVORS, SEVERITIES } from '../lib/alertWebhook.js';
import { DEFAULT_RULES } from '../lib/alertRules.js';
import { covers } from '../lib/maintenance.js';

export function alertRoutes({ getAlertStore, getBackupSecret, postWebhook, getDigestScheduler, getMaintenance }) {
  const router = Router();
  const admin = requireRole('admin');
  const operator = requireRole('operator');

  router.get('/api/alerts', asyncHandler(async (_req, res) => {
    const snap = await getAlertStore().snapshot();
    // Mark active alerts covered by a maintenance window (they are not sent).
    if (getMaintenance && Array.isArray(snap.active)) {
      const windows = await getMaintenance().active();
      if (windows.length) snap.active = snap.active.map((a) => (windows.some((w) => covers(w, a)) ? { ...a, maintenance: true } : a));
    }
    res.json(snap);
  }));

  router.post('/api/alerts/:key/ack', operator, asyncHandler(async (req, res) => {
    const ok = await getAlertStore().ack(req.params.key);
    res.status(ok ? 200 : 404).json({ ok });
  }));

  router.get('/api/alert-config', admin, asyncHandler(async (_req, res) => {
    const cfg = await getAlertStore().getConfig();
    const webhook = cfg.webhook ? { url: cfg.webhook.url, flavor: cfg.webhook.flavor, authHeader: cfg.webhook.authHeader || '', minSeverity: cfg.webhook.minSeverity || 'info' } : null;
    const digestState = await getAlertStore().getDigestState();
    // Rules added in later versions appear with their defaults until they are saved.
    res.json({ config: { rules: { ...DEFAULT_RULES, ...cfg.rules }, webhook, digest: cfg.digest }, webhookConfigured: !!cfg.webhook, digestState });
  }));

  router.put('/api/alert-config', admin, asyncHandler(async (req, res) => {
    const patch = {};
    if (req.body && req.body.rules) patch.rules = req.body.rules;
    if (req.body && req.body.webhook !== undefined) {
      const w = req.body.webhook;
      if (!w) patch.webhook = null;
      else {
        const existing = (await getAlertStore().getConfig()).webhook || {};
        const webhook = { url: String(w.url || ''), flavor: FLAVORS.includes(w.flavor) ? w.flavor : 'generic', minSeverity: SEVERITIES.includes(w.minSeverity) ? w.minSeverity : 'info', authHeader: String(w.authHeader || ''), secretEnc: existing.secretEnc || null };
        if (w.secret && Object.keys(w.secret).length) {
          if (!getBackupSecret()) return res.status(501).json({ error: 'webhook secret requires BACKUP_SECRET' });
          webhook.secretEnc = encryptSecret(w.secret, getBackupSecret());
        }
        patch.webhook = webhook;
      }
    }
    if (req.body && req.body.digest !== undefined) {
      const d = req.body.digest || {};
      patch.digest = { enabled: !!d.enabled, intervalHours: Number(d.intervalHours) > 0 ? Number(d.intervalHours) : 24 };
    }
    await getAlertStore().updateConfig(patch);
    res.json({ ok: true });
  }));

  router.post('/api/alert-config/test', admin, asyncHandler(async (_req, res) => {
    const cfg = await getAlertStore().getConfig();
    if (!cfg.webhook) return res.status(400).json({ error: 'no webhook configured' });
    const authValue = cfg.webhook.secretEnc && getBackupSecret() ? decryptSecret(cfg.webhook.secretEnc, getBackupSecret()).token : undefined;
    await postWebhook({ url: cfg.webhook.url, flavor: cfg.webhook.flavor, authHeader: cfg.webhook.authHeader, authValue }, { severity: 'info', title: 'Test alert', message: 'This is a test from Anvilonix.', serverId: '', state: 'firing' });
    res.json({ ok: true });
  }));

  router.post('/api/alert-config/digest/send-now', admin, asyncHandler(async (_req, res) => {
    try { await getDigestScheduler().sendNow(); }
    catch (e) { return res.status(e.statusCode || 500).json({ error: e.message }); }
    res.json({ ok: true, digestState: await getAlertStore().getDigestState() });
  }));

  return router;
}
