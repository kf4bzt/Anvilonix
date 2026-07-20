import express from 'express';
import authRouter from './auth.js';
import bookmarksRouter from './bookmarks.js';

const router = express.Router();

/**
 * Middleware: requireAuth
 * Ensures that the request has an authenticated user.
 * Returns 401 if no req.user is present.
 */
export function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

// ==================== Auth Routes ====================

// Mount auth router
router.use('/auth', authRouter);

// ==================== Bookmark Routes ====================

// Mount bookmarks router with requireAuth middleware
router.use('/bookmarks', requireAuth, bookmarksRouter);

export default router;
