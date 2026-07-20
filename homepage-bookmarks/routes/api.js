import express from 'express';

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

/**
 * POST /auth/login
 * Placeholder endpoint for user login.
 * Returns 501 Not Implemented.
 */
router.post('/auth/login', (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

/**
 * POST /auth/logout
 * Placeholder endpoint for user logout.
 * Returns 501 Not Implemented.
 */
router.post('/auth/logout', (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

/**
 * GET /auth/check
 * Check if the user is authenticated.
 * Returns 401 if not authenticated, 200 with user data if authenticated.
 */
router.get('/auth/check', (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  res.status(200).json({ user: req.user });
});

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
