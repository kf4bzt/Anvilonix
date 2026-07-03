import { Router } from 'express';
import { verifyPassword } from '../auth/auth.js';
import { asyncHandler } from '../lib/asyncHandler.js';

export function authRoutes(getConfig) {
  const router = Router();

  router.post('/login', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    const ok = await verifyPassword(req.body?.password || '', cfg.passwordHash);
    if (!ok) return res.status(401).json({ error: 'invalid password' });
    req.session.authed = true;
    res.json({ ok: true });
  }));

  router.post('/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
  });

  return router;
}
