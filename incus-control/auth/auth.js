import bcrypt from 'bcryptjs';
import { TOKEN_FORBIDDEN } from '../lib/apiTokens.js';

export function hashPassword(pw) {
  return bcrypt.hash(pw, 10);
}

export function verifyPassword(pw, hash) {
  if (!hash) return Promise.resolve(false);
  return bcrypt.compare(pw, hash);
}

export function requireAuth({ getUserStore, getTokenStore }) {
  return async (req, res, next) => {
    try {
      // An API token (Authorization: Bearer anx_...) when there is no signed-in session.
      const authorization = req.get('authorization') || '';
      if (!req.session?.userId && getTokenStore && authorization.startsWith('Bearer anx_')) {
        const token = await getTokenStore().verify(authorization.slice(7).trim());
        if (!token) return res.status(401).json({ error: 'invalid or expired API token' });
        const path = (req.originalUrl || req.url).split('?')[0];
        if (TOKEN_FORBIDDEN.some((re) => re.test(path))) return res.status(403).json({ error: 'API tokens cannot manage users, tokens, passwords or two-factor sign-in' });
        // A plain object in place of the cookie session, so the response never sets a session cookie.
        Object.defineProperty(req, 'session', { value: { userId: null, tokenId: token.id, username: `token:${token.name}`, role: token.role }, writable: true, configurable: true, enumerable: true });
        return next();
      }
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
