import { Router } from 'express';
import { requireAuth } from '../auth/auth.js';

export function authRoutes({ getUserStore }) {
  const router = Router();

  router.get('/api/auth/me', requireAuth({ getUserStore }), (req, res) => res.json(req.user));

  router.post('/api/auth/login', async (req, res, next) => {
    try {
      const { username, password } = req.body || {};
      if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) return res.status(400).json({ error: 'Username and password required' });
      const user = await getUserStore.verifyPassword(username, password);
      if (!user) return res.status(401).json({ error: 'Invalid credentials' });
      req.session.userId = user.username;
      req.session.role = user.role;
      res.json({ ok: true, username: user.username, role: user.role });
    } catch (error) { next(error); }
  });

  router.post('/api/auth/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
  });

  return router;
}