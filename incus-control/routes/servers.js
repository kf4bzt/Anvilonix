import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

const CEPH_KEYS = ['cephUrl', 'cephFingerprint', 'cephApiUser', 'cephApiKey'];

const strip = (s) => ({
  id: s.id, name: s.name, apiUrl: s.apiUrl, fingerprint: s.fingerprint,
  createdBy: s.createdBy, createdAt: s.createdAt,
  cephUrl: s.cephUrl || '', cephFingerprint: s.cephFingerprint || '', cephApiUser: s.cephApiUser || '',
  cephConfigured: !!s.cephApiKey,
});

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
  const cephPresent = CEPH_KEYS.filter((k) => k in body);
  if (cephPresent.length && cephPresent.length < CEPH_KEYS.length) {
    return 'all Ceph fields (cephUrl, cephFingerprint, cephApiUser, cephApiKey) must be provided together';
  }
  if ('cephUrl' in body && !/^https:\/\/.+/.test(body.cephUrl || '')) return 'cephUrl must be an https URL';
  if (['cephFingerprint', 'cephApiUser', 'cephApiKey'].some((k) => k in body && !String(body[k]).trim())) {
    return 'Ceph fields must not be empty';
  }
  return null;
}

export function serverRoutes({ getServerStore }) {
  const router = Router();
  const admin = requireRole('admin');

  router.get('/api/servers', asyncHandler(async (_req, res) => {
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
