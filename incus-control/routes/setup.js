import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { createLoginRateLimiter } from '../lib/loginRateLimiter.js';

// Unauthenticated by design: these routes only act while no users exist.
export function setupRoutes({ initialSetup, limiter = createLoginRateLimiter() }) {
  const router = Router();

  router.get('/api/setup/status', asyncHandler(async (_req, res) => {
    res.set('Cache-Control', 'no-store').json(await initialSetup.status());
  }));

  router.post('/api/setup/admin', asyncHandler(async (req, res) => {
    const wait = limiter.retryAfterSeconds(req.ip, 'setup');
    if (wait) {
      res.set('Retry-After', String(wait));
      return res.status(429).json({ error: 'too many failed setup attempts — try again later' });
    }
    try {
      const user = await initialSetup.createAdmin(req.body || {});
      limiter.recordSuccess(req.ip, 'setup');
      res.status(201).json(user);
    } catch (err) {
      if (err.statusCode === 403) limiter.recordFailure(req.ip, 'setup');
      throw err;
    }
  }));

  return router;
}
