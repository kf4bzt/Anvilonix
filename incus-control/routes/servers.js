import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

const strip = (s) => ({ id: s.id, name: s.name, apiUrl: s.apiUrl, fingerprint: s.fingerprint, createdBy: s.createdBy, createdAt: s.createdAt });

function validate({ name, apiUrl, fingerprint }) {
  if (!name || !String(name).trim()) return 'name required';
  if (!/^https:\/\/.+/.test(apiUrl || '')) return 'apiUrl must be an https URL';
  if (!fingerprint || !String(fingerprint).trim()) return 'fingerprint required';
  return null;
}

function validatePatch(body) {
  if ('name' in body && !String(body.name).trim()) return 'name required';
  if ('apiUrl' in body && !/^https:\/\/.+/.test(body.apiUrl || '')) return 'apiUrl must be an https URL';
  if ('fingerprint' in body && !String(body.fingerprint).trim()) return 'fingerprint required';
  return null;
}

export function serverRoutes({ getServerStore }) {
  const router = Router();
  const admin = requireRole('admin');

  router.get('/api/servers', admin, asyncHandler(async (_req, res) => {
    res.json((await getServerStore().list()).map(strip));
  }));

  router.post('/api/servers', admin, asyncHandler(async (req, res) => {
    const err = validate(req.body || {});
    if (err) return res.status(400).json({ error: err });
    const s = await getServerStore().add({ ...req.body, createdBy: req.session.username });
    res.status(201).json(strip(s));
  }));

  router.put('/api/servers/:id', admin, asyncHandler(async (req, res) => {
    const err = validatePatch(req.body || {});
    if (err) return res.status(400).json({ error: err });
    const s = await getServerStore().update(req.params.id, req.body || {});
    if (!s) return res.status(404).json({ error: 'not found' });
    res.json(strip(s));
  }));

  router.delete('/api/servers/:id', admin, asyncHandler(async (req, res) => {
    const ok = await getServerStore().remove(req.params.id);
    if (!ok) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  }));

  return router;
}
