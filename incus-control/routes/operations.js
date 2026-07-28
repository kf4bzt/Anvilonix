import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

export function operationsRoutes({ getOperationalStore }) {
  const router = Router();
  router.get('/api/operations/recommendations', asyncHandler(async (req, res) => {
    const serverId = String(req.query.serverId || 'default');
    res.json(await getOperationalStore().listRecommendationStates({ serverId, username: req.session.username }));
  }));
  router.put('/api/operations/recommendations/:key', asyncHandler(async (req, res) => {
    const serverId = String(req.body?.serverId || 'default');
    const status = String(req.body?.status || 'open');
    const entry = await getOperationalStore().setRecommendationState({ serverId, username: req.session.username, key: req.params.key, status, note: req.body?.note });
    await getOperationalStore().appendAudit({ type: 'recommendation', action: status, username: req.session.username, role: req.session.role, serverId, resource: decodeURIComponent(req.params.key), outcome: 'success' });
    res.json(entry);
  }));
  router.get('/api/operations/audit', requireRole('admin'), asyncHandler(async (req, res) => {
    res.json(await getOperationalStore().listAudit({ limit: req.query.limit, type: req.query.type, username: req.query.username }));
  }));
  return router;
}
