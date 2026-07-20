import express from 'express';
import authRouter from './auth.js';
import bookmarksRouter from './bookmarks.js';
import { generateIconSVG } from '../lib/icons.js';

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

// ==================== Icon Routes ====================

/**
 * GET /icons/generate
 * Generate an SVG icon based on text and optional seed
 * Query params:
 *   - text (required): text to generate icon for
 *   - seed (optional): seed for deterministic color
 * Returns: SVG image
 */
router.get('/icons/generate', (req, res) => {
  try {
    const { text, seed } = req.query;

    if (!text) {
      return res.status(400).json({ error: 'Missing text parameter' });
    }

    const svg = generateIconSVG(text, seed);
    res.type('image/svg+xml').send(svg);
  } catch (err) {
    console.error('Icon generation error:', err);
    res.status(500).json({ error: 'Icon generation failed' });
  }
});

// ==================== Auth Routes ====================

// Mount auth router
router.use('/auth', authRouter);

// ==================== Bookmark Routes ====================

// Mount bookmarks router with requireAuth middleware
router.use('/bookmarks', requireAuth, bookmarksRouter);

export default router;
