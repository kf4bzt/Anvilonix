import bcrypt from 'bcryptjs';

export function hashPassword(pw) {
  return bcrypt.hash(pw, 10);
}

export function verifyPassword(pw, hash) {
  if (!hash) return Promise.resolve(false);
  return bcrypt.compare(pw, hash);
}

export function requireAuth(req, res, next) {
  if (req.session && req.session.username) return next();
  return res.status(401).json({ error: 'authentication required' });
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
