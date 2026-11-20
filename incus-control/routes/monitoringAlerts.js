import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { monitoringAuth } from './liveMonitoring.js';
import { meetsMinimum } from '../lib/alertWebhook.js';

// Anvilonix Monitoring reports service checks going down and recovering here; Control
// delivers them through the alert webhook configured in the Dashboard (Monitoring →
// Alert rules → Notifications), so one destination covers both. Service-down is critical.
// Control characters other than tab and newline are refused.
const controlChar = (c) => { const n = c.charCodeAt(0); return (n < 32 && n !== 9 && n !== 10) || n === 127; };
const text = (v, max) => (typeof v === 'string' && v.length <= max && ![...v].some(controlChar) ? v : null);

export function serviceAlertEvent(body) {
  const event = body?.event, name = text(body?.name, 100), url = text(body?.url ?? '', 2048), error = text(body?.error ?? '', 500), since = text(body?.since ?? '', 40);
  if (!['down', 'recovered'].includes(event) || !name || url === null || error === null || since === null) return null;
  const down = event === 'down';
  return {
    key: `monitoring:service:${name}`, rule: 'service-down', serverId: '', subject: name, severity: 'critical', state: down ? 'firing' : 'resolved',
    title: `Service down: ${name}`,
    message: down ? `${error || 'check failed'}${url ? ` (${url})` : ''}${since ? `; down since ${since}` : ''}` : `${name} is responding again${since ? `; it was down since ${since}` : ''}${url ? ` (${url})` : ''}`,
  };
}

export function monitoringAlertRoutes({ getAlertStore, sendAlert, token = process.env.MONITORING_TOKEN || '' }) {
  const router = Router();
  router.post('/api/integrations/monitoring/v1/service-alerts', monitoringAuth(token), asyncHandler(async (req, res) => {
    const event = serviceAlertEvent(req.body);
    if (!event) return res.status(400).json({ error: 'Invalid service alert' });
    const { webhook } = await getAlertStore().getConfig();
    if (!webhook) return res.json({ delivered: false, reason: 'No alert webhook is configured' });
    if (!meetsMinimum(webhook, event)) return res.json({ delivered: false, reason: 'Below the webhook minimum severity' });
    try { await sendAlert(webhook, event); }
    catch (e) { return res.status(502).json({ error: `Delivery failed: ${e.expose ? e.message : 'the destination did not accept the message'}` }); }
    res.json({ delivered: true });
  }));
  return router;
}
