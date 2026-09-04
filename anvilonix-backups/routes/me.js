import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

export function meRoutes({ appVersion }) {
  const router = Router();

  router.get('/api/me', asyncHandler(async (req, res) => {
    res.json({ username: req.session.username, role: req.session.role, version: appVersion });
  }));

  return router;
}
