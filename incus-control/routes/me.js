import { Router } from 'express';
import { verifyPassword, hashPassword } from '../auth/auth.js';
import { asyncHandler } from '../lib/asyncHandler.js';

export function meRoutes({ getUserStore, appVersion }) {
  const router = Router();

  router.get('/api/me', asyncHandler(async (req, res) => {
    const user = await getUserStore().get(req.session.userId);
    res.json({ username: req.session.username, role: req.session.role, version: appVersion, twoFactor: !!user?.totp?.enabled });
  }));

  router.put('/api/me/password', asyncHandler(async (req, res) => {
    const store = getUserStore();
    const user = await store.get(req.session.userId);
    if (!user) return res.status(401).json({ error: 'unknown user' });
    const ok = await verifyPassword(req.body?.currentPassword || '', user.passwordHash);
    if (!ok) return res.status(400).json({ error: 'current password incorrect' });
    if (!req.body?.newPassword) return res.status(400).json({ error: 'new password required' });
    await store.update(user.id, { passwordHash: await hashPassword(req.body.newPassword) });
    res.json({ ok: true });
  }));

  return router;
}
