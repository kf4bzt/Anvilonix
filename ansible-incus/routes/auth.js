import { Router } from 'express';
import { verifyPassword } from '../auth/auth.js';
import { asyncHandler } from '../lib/asyncHandler.js';

export function authRoutes({ getUserStore }) {
  const router = Router();

  router.post('/login', asyncHandler(async (req, res) => {
    const user = await getUserStore().getByUsername(req.body?.username || '');
    const ok = user && (await verifyPassword(req.body?.password || '', user.passwordHash));
    if (!ok) return res.status(401).json({ error: 'invalid username or password' });
    req.session = { userId: user.id, username: user.username, role: user.role };
    res.json({ ok: true, username: user.username, role: user.role });
  }));

  router.post('/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
  });

  return router;
}
