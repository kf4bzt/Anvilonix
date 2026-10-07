import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { verifyPassword } from '../auth/auth.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { createLoginRateLimiter } from '../lib/loginRateLimiter.js';

// Pre-computed placeholder hash so an unknown username still costs one bcrypt compare (constant time).
const DUMMY_HASH = bcrypt.hashSync('constant-time-placeholder', 10);

export function authRoutes({ getUserStore, loginLimiter = createLoginRateLimiter() }) {
  const router = Router();

  router.post('/login', asyncHandler(async (req, res) => {
    const username = req.body?.username || '';
    const wait = loginLimiter.retryAfterSeconds(req.ip, username);
    if (wait) {
      res.set('Retry-After', String(wait));
      return res.status(429).json({ error: 'too many failed login attempts — try again later' });
    }
    const user = await getUserStore().getByUsername(username);
    const result = await verifyPassword(req.body?.password || '', user ? user.passwordHash : DUMMY_HASH);
    if (!user || !result) {
      loginLimiter.recordFailure(req.ip, username);
      return res.status(401).json({ error: 'invalid username or password' });
    }
    loginLimiter.recordSuccess(req.ip, username);
    req.session = { userId: user.id, username: user.username, role: user.role };
    res.json({ ok: true, username: user.username, role: user.role });
  }));

  router.post('/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
  });

  return router;
}
