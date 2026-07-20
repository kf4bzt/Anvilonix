import express from 'express';
import authRouter from './auth.js';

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

/**
 * GET /bookmarks
 * Retrieve all bookmarks for the authenticated user.
 * Requires authentication.
 * Returns 501 Not Implemented.
 */
router.get('/bookmarks', requireAuth, (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

/**
 * POST /bookmarks
 * Create a new bookmark for the authenticated user.
 * Requires authentication.
 * Returns 501 Not Implemented.
 */
router.post('/bookmarks', requireAuth, (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

export default router;
