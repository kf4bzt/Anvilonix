import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

// Maintenance windows: anyone signed in can see them; operators create and end them.
export function maintenanceRoutes({ getMaintenance }) {
  const router = Router();
  const operator = requireRole('operator');
  router.get('/api/maintenance', asyncHandler(async (_req, res) => { res.set('Cache-Control', 'no-store').json(await getMaintenance().list()); }));
  router.post('/api/maintenance', operator, asyncHandler(async (req, res) => {
    try { res.status(201).json(await getMaintenance().create(req.body, req.session.username)); }
    catch (e) { if (e.expose) return res.status(e.statusCode).json({ error: e.message }); throw e; }
  }));
  router.post('/api/maintenance/:id/end', operator, asyncHandler(async (req, res) => {
    const w = await getMaintenance().finish(req.params.id, req.session.username);
    if (!w) return res.status(404).json({ error: 'not found' });
    res.json(w);
  }));
  return router;
}
