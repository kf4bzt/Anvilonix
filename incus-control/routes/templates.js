import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

function validate({ name, spec }) {
  if (!name || !String(name).trim()) return 'name required';
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 'spec must be an object';
  return null;
}
function validatePatch(body) {
  if ('name' in body && !String(body.name).trim()) return 'name required';
  if ('spec' in body && (!body.spec || typeof body.spec !== 'object' || Array.isArray(body.spec))) return 'spec must be an object';
  return null;
}

export function templateRoutes({ getTemplateStore }) {
  const router = Router();
  const operator = requireRole('operator');

  router.get('/api/templates', operator, asyncHandler(async (_req, res) => {
    res.json(await getTemplateStore().list());
  }));

  router.post('/api/templates', operator, asyncHandler(async (req, res) => {
    const err = validate(req.body || {});
    if (err) return res.status(400).json({ error: err });
    const t = await getTemplateStore().add({ ...req.body, createdBy: req.session.username });
    res.status(201).json(t);
  }));

  router.put('/api/templates/:id', operator, asyncHandler(async (req, res) => {
    const err = validatePatch(req.body || {});
    if (err) return res.status(400).json({ error: err });
    const t = await getTemplateStore().update(req.params.id, req.body || {});
    if (!t) return res.status(404).json({ error: 'not found' });
    res.json(t);
  }));

  router.delete('/api/templates/:id', operator, asyncHandler(async (req, res) => {
    const ok = await getTemplateStore().remove(req.params.id);
    if (!ok) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  }));

  return router;
}
