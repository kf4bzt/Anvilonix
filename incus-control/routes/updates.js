import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

export function updateRoutes({ getUpdatesStore }) {
  const router = Router();
  router.get('/api/updates', asyncHandler(async (_req, res) => {
    res.json(await getUpdatesStore().snapshot());
  }));
  return router;
}
