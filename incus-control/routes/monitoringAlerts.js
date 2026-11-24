import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { monitoringAuth } from './liveMonitoring.js';
import { meetsMinimum } from '../lib/alertWebhook.js';
import { DEFAULT_RULES, MONITORING_RULES } from '../lib/alertRules.js';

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

// Resource alerts Monitoring raises from its measurements: sustained CPU or memory use
// against a workload's limit, a pool or disk forecast to fill up, and a certificate close
// to expiry.
const RESOURCE_RULES = { 'instance-cpu-sustained': 'instanceCpuSustained', 'instance-memory-sustained': 'instanceMemorySustained', 'capacity-forecast': 'capacityForecast', 'certificate-expiry': 'certificateExpiry' };
export function resourceAlertEvent(body) {
  const rule = body?.rule, key = text(body?.key, 600), title = text(body?.title, 200), message = text(body?.message ?? '', 1000), subject = text(body?.subject ?? '', 300);
  if (!Object.hasOwn(RESOURCE_RULES, rule) || !key || !title || message === null || subject === null) return null;
  if (!['warning', 'critical'].includes(body?.severity) || !['firing', 'resolved'].includes(body?.state)) return null;
  const serverId = text(body?.serverId ?? '', 200);
  return { key: `monitoring:${key}`, rule, serverId: serverId || '', subject, severity: body.severity, state: body.state, title, message };
}

export function monitoringAlertRoutes({ getAlertStore, sendAlert, pushAlert = null, getMaintenance = null, token = process.env.MONITORING_TOKEN || '' }) {
  const router = Router();
  // To the webhook and to push devices. A webhook failure answers 502 so Monitoring tries
  // again; push is best effort. delivered is true when either channel took the alert.
  async function deliver(res, event, webhook) {
    // Kept in Control's alert history whatever happens to delivery (best effort).
    const store = getAlertStore();
    if (store.appendHistory) await store.appendHistory({ ...event, source: 'monitoring' }).catch(() => {});
    const webhookWants = !!webhook && meetsMinimum(webhook, event);
    const pushWanted = !!pushAlert;
    if ((webhookWants || pushWanted) && getMaintenance && await getMaintenance().covering(event)) return res.json({ delivered: false, reason: 'Covered by a maintenance window' });
    let webhookError = null;
    if (webhookWants) { try { await sendAlert(webhook, event); } catch (e) { webhookError = e; } }
    const pushed = pushWanted ? (await pushAlert(event).catch(() => ({ sent: 0 }))).sent : 0;
    if (webhookError) return res.status(502).json({ error: `Delivery failed: ${webhookError.expose ? webhookError.message : 'the destination did not accept the message'}` });
    if (webhookWants) return res.json({ delivered: true, ...(pushed ? { pushed } : {}) });
    const reason = !webhook ? 'No alert webhook is configured' : 'Below the webhook minimum severity';
    return res.json(pushed ? { delivered: true, pushed, webhook: reason } : { delivered: false, reason });
  }
  router.post('/api/integrations/monitoring/v1/service-alerts', monitoringAuth(token), asyncHandler(async (req, res) => {
    const event = serviceAlertEvent(req.body);
    if (!event) return res.status(400).json({ error: 'Invalid service alert' });
    const { webhook } = await getAlertStore().getConfig();
    await deliver(res, event, webhook);
  }));
  // Active and upcoming (7 days) maintenance windows, for uptime and the status page.
  router.get('/api/integrations/monitoring/v1/maintenance', monitoringAuth(token), asyncHandler(async (_req, res) => {
    res.json({ schemaVersion: 1, windows: getMaintenance ? (await getMaintenance().current()).map(({ id, scope, reason, startsAt, endsAt, endedAt }) => ({ id, scope, reason, startsAt, endsAt: endedAt || endsAt })) : [] });
  }));

  router.get('/api/integrations/monitoring/v1/rules', monitoringAuth(token), asyncHandler(async (_req, res) => {
    const { rules = {} } = await getAlertStore().getConfig();
    res.json({ schemaVersion: 1, rules: Object.fromEntries(MONITORING_RULES.map((name) => [name, { ...DEFAULT_RULES[name], ...rules[name] }])) });
  }));

  router.post('/api/integrations/monitoring/v1/resource-alerts', monitoringAuth(token), asyncHandler(async (req, res) => {
    const event = resourceAlertEvent(req.body);
    if (!event) return res.status(400).json({ error: 'Invalid resource alert' });
    const { webhook, rules = {} } = await getAlertStore().getConfig();
    // A rule switched off after Monitoring read it still sends nothing new.
    if (event.state === 'firing' && rules[RESOURCE_RULES[event.rule]]?.enabled === false) return res.json({ delivered: false, reason: 'Rule is disabled' });
    await deliver(res, event, webhook);
  }));
  return router;
}
