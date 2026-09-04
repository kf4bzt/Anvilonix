import bcrypt from 'bcryptjs';

export function hashPassword(pw) {
  return bcrypt.hash(pw, 10);
}

export function verifyPassword(pw, hash) {
  if (!hash) return Promise.resolve(false);
  return bcrypt.compare(pw, hash);
}

export function requireAuth({ getUserStore }) {
  return async (req, res, next) => {
    try {
      if (!req.session?.userId) return res.status(401).json({ error: 'authentication required' });

      const user = await getUserStore().get(req.session.userId);
      if (!user) {
        req.session = null;
        return res.status(401).json({ error: 'authentication required' });
      }

      // Authorization always reflects persisted user state, not the role copied
      // into the signed cookie at login time.
      req.session.username = user.username;
      req.session.role = user.role;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export const ROLE_RANK = { viewer: 1, operator: 2, admin: 3 };

export function requireRole(minRole) {
  const min = ROLE_RANK[minRole];
  if (!min) throw new Error(`requireRole: unknown role '${minRole}'`);
  return (req, res, next) => {
    const rank = ROLE_RANK[req.session?.role];
    if (rank && rank >= min) return next();
    return res.status(403).json({ error: 'forbidden' });
  };
}
