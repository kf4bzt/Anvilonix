import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

export function updateRoutes({ getUpdatesStore, getUpdateScanner }) {
  const router = Router();
  const operator = requireRole('operator');
  router.get('/api/updates', asyncHandler(async (_req, res) => {
    res.json(await getUpdatesStore().snapshot());
  }));
  router.post('/api/updates/rescan', operator, asyncHandler(async (_req, res) => {
    await getUpdateScanner().tick();
    res.json(await getUpdatesStore().snapshot());
  }));
  return router;
}
