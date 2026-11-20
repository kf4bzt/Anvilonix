import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole, ROLE_RANK, hashPassword } from '../auth/auth.js';
import { USERNAME_RE } from '../lib/userStore.js';

const strip = (u) => ({ id: u.id, username: u.username, role: u.role, createdAt: u.createdAt, twoFactor: !!u.totp?.enabled });

export function userRoutes({ getUserStore }) {
  const router = Router();
  const admin = requireRole('admin');

  router.get('/api/users', admin, asyncHandler(async (_req, res) => {
    res.json((await getUserStore().list()).map(strip));
  }));

  router.post('/api/users', admin, asyncHandler(async (req, res) => {
    const { username, password, role } = req.body || {};
    if (!username || !USERNAME_RE.test(username)) return res.status(400).json({ error: 'invalid username' });
    if (!password) return res.status(400).json({ error: 'password required' });
    if (!ROLE_RANK[role]) return res.status(400).json({ error: 'invalid role' });
    try {
      const u = await getUserStore().add({ username, passwordHash: await hashPassword(password), role });
      res.status(201).json(strip(u));
    } catch (err) {
      if (err.message === 'username exists') return res.status(409).json({ error: 'username exists' });
      throw err;
    }
  }));

  router.put('/api/users/:id', admin, asyncHandler(async (req, res) => {
    const store = getUserStore();
    const target = await store.get(req.params.id);
    if (!target) return res.status(404).json({ error: 'not found' });
    const patch = {};
    if ('role' in (req.body || {})) {
      if (!ROLE_RANK[req.body.role]) return res.status(400).json({ error: 'invalid role' });
      // Don't demote the last admin.
      if (target.role === 'admin' && req.body.role !== 'admin') {
        const admins = (await store.list()).filter((u) => u.role === 'admin');
        if (admins.length <= 1) return res.status(400).json({ error: 'cannot demote the last admin' });
      }
      patch.role = req.body.role;
    }
    if (req.body?.password) patch.passwordHash = await hashPassword(req.body.password);
    const u = await store.update(req.params.id, patch);
    if (!u) return res.status(404).json({ error: 'not found' });
    res.json(strip(u));
  }));

  // For a user who lost their authenticator and recovery codes. Not for your own account:
  // turning your own off needs your password and a code.
  router.delete('/api/users/:id/2fa', admin, asyncHandler(async (req, res) => {
    const store = getUserStore();
    const target = await store.get(req.params.id);
    if (!target) return res.status(404).json({ error: 'not found' });
    if (target.id === req.session.userId) return res.status(400).json({ error: 'turn off your own two-factor sign-in from your account settings' });
    const u = await store.update(target.id, { totp: null, totpPending: null });
    res.json(strip(u));
  }));

  router.delete('/api/users/:id', admin, asyncHandler(async (req, res) => {
    const store = getUserStore();
    const target = await store.get(req.params.id);
    if (!target) return res.status(404).json({ error: 'not found' });
    if (target.id === req.session.userId) return res.status(400).json({ error: 'cannot delete yourself' });
    if (target.role === 'admin') {
      const admins = (await store.list()).filter((u) => u.role === 'admin');
      if (admins.length <= 1) return res.status(400).json({ error: 'cannot delete the last admin' });
    }
    await store.remove(req.params.id);
    res.json({ ok: true });
  }));

  return router;
}
