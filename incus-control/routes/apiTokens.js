import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

// Managing API tokens: administrators, signed in (tokens themselves cannot reach these routes).
export function apiTokenRoutes({ getTokenStore }) {
  const router = Router();
  const admin = requireRole('admin');
  router.get('/api/tokens', admin, asyncHandler(async (_req, res) => { res.set('Cache-Control', 'no-store').json(await getTokenStore().list()); }));
  router.post('/api/tokens', admin, asyncHandler(async (req, res) => {
    try { res.status(201).set('Cache-Control', 'no-store').json(await getTokenStore().create({ name: req.body?.name, role: req.body?.role, expiresInDays: req.body?.expiresInDays, createdBy: req.session.username })); }
    catch (e) { if (e.expose) return res.status(e.statusCode).json({ error: e.message }); throw e; }
  }));
  router.delete('/api/tokens/:id', admin, asyncHandler(async (req, res) => {
    if (!/^[a-f0-9]{12}$/.test(req.params.id)) return res.status(400).json({ error: 'invalid token id' });
    res.status((await getTokenStore().revoke(req.params.id)) ? 200 : 404).json({ ok: true });
  }));
  return router;
}
