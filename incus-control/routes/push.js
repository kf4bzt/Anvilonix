import { Router } from 'express';
import { createHash } from 'node:crypto';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { checkEndpoint } from '../lib/webPush.js';

// Push notification devices. A person (operator or admin, signed in; not an API token) turns
// notifications on in a browser or the installed Dashboard app; alerts then reach that device
// as well as the alert webhook. People see and manage only their own devices.
const B64U = /^[A-Za-z0-9_-]+$/;
const keyLength = (v, n) => typeof v === 'string' && B64U.test(v) && Buffer.from(v, 'base64url').length === n;
// The endpoint is a capability URL, so it is never sent back; a hash lets a browser find its own entry.
export const endpointHash = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
const view = (d) => ({ id: d.id, label: d.label, minSeverity: d.minSeverity, createdAt: d.createdAt, lastSentAt: d.lastSentAt, lastError: d.lastError, endpointHash: endpointHash(d.endpoint), service: new URL(d.endpoint).hostname });

export function pushRoutes({ getPushStore, getPushDelivery }) {
  const router = Router();
  const operator = requireRole('operator');
  const person = (req, res, next) => (req.session?.tokenId ? res.status(403).json({ error: 'Push devices belong to a person; API tokens cannot manage them' }) : next());

  router.get('/api/push', operator, person, asyncHandler(async (req, res) => {
    const store = getPushStore(), [vapid, devices] = await Promise.all([store.vapid(), store.list()]);
    res.set('Cache-Control', 'no-store').json({ publicKey: vapid.publicKey, devices: devices.filter((d) => d.username === req.session.username).map(view) });
  }));

  router.post('/api/push/devices', operator, person, asyncHandler(async (req, res) => {
    const { endpoint, keys, label, minSeverity, subject } = req.body || {};
    const bad = typeof endpoint === 'string' ? checkEndpoint(endpoint) : 'A push endpoint is required';
    if (bad) return res.status(400).json({ error: bad });
    if (!keyLength(keys?.p256dh, 65) || !keyLength(keys?.auth, 16)) return res.status(400).json({ error: 'The browser sent invalid push keys' });
    const device = await getPushStore().save({ username: req.session.username, endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, label, minSeverity, subject });
    res.status(201).json(view(device));
  }));

  router.delete('/api/push/devices/:id', operator, person, asyncHandler(async (req, res) => {
    const ok = await getPushStore().remove(req.params.id, { username: req.session.username });
    res.status(ok ? 200 : 404).json({ ok });
  }));

  router.post('/api/push/devices/:id/test', operator, person, asyncHandler(async (req, res) => {
    const device = (await getPushStore().list()).find((d) => d.id === req.params.id && d.username === req.session.username);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    const r = await getPushDelivery().send({ key: `test:${device.id}`, severity: 'info', state: 'firing', title: 'Test notification', message: `Anvilonix alerts reach ${device.label}.` }, { only: device.id });
    if (!r.sent) return res.status(502).json({ error: r.error || 'The push service did not accept the message' });
    res.json({ sent: true });
  }));
  return router;
}
