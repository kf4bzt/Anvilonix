export function requireAuth({ getUserStore }) {
  return async (req, res, next) => {
    try {
      if (!req.session || !req.session.userId) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const user = await getUserStore.findUser(req.session.userId);
      if (!user) return res.status(401).json({ error: 'Session expired' });
      req.user = { username: user.username, role: user.role };
      next();
    } catch (error) { next(error); }
  };
}

export function requireOperator(req, res, next) {
  if (!req.user || (req.user.role !== 'operator' && req.user.role !== 'admin')) {
    return res.status(403).json({ error: 'Operator role required' });
  }
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin role required' });
  }
  next();
}