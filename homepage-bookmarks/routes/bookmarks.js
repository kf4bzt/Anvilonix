import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';
import { v4 as uuidv4 } from 'uuid';
import { readJSON, writeJSON } from '../lib/storage.js';
import {
  getAllVisible,
  search,
  filterByCategory,
  validateBookmark
} from '../lib/bookmarks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = express.Router();

// Load configuration once at module load
let config;
try {
  const configPath = path.join(__dirname, '..', 'config.json');
  const configData = await fs.readFile(configPath, 'utf-8');
  config = JSON.parse(configData);
} catch (err) {
  console.error('Failed to load config.json in bookmarks router:', err.message);
  config = { dataDir: './data' };
}

const getBookmarksPath = () => path.join(__dirname, '..', config.dataDir || './data', 'bookmarks.json');

/**
 * GET /
 * Retrieve bookmarks visible to the authenticated user.
 * Query params:
 *   - category (optional): filter by category
 *   - search (optional): search in title and description
 * Returns: 200 { bookmarks: [...] }
 */
router.get('/', async (req, res) => {
  try {
    const bookmarksPath = getBookmarksPath();
    let data;

    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(200).json({ bookmarks: [] });
      }
      throw err;
    }

    // Get bookmarks visible to user
    let bookmarks = getAllVisible(data.bookmarks || [], req.user.username);

    // Apply search filter if provided
    if (req.query.search) {
      bookmarks = search(bookmarks, req.query.search);
    }

    // Apply category filter if provided
    if (req.query.category) {
      bookmarks = filterByCategory(bookmarks, req.query.category);
    }

    res.status(200).json({ bookmarks });
  } catch (err) {
    console.error('GET /bookmarks error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /
 * Create a new bookmark for the authenticated user.
 * Body: { title, url, category, description, visibility }
 * Returns: 201 { ...bookmark }
 * Returns: 400 (validation error)
 */
router.post('/', async (req, res) => {
  try {
    const { title, url, category, description, visibility } = req.body;

    // Validate bookmark
    const validation = validateBookmark({
      title,
      url,
      category,
      description: description || '',
      visibility
    });

    if (!validation.valid) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }

    const bookmarksPath = getBookmarksPath();
    let data;

    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        data = { bookmarks: [], favorites: {} };
      } else {
        throw err;
      }
    }

    // Create new bookmark
    const newBookmark = {
      id: uuidv4(),
      title,
      url,
      category,
      description: description || '',
      visibility,
      owner: req.user.username,
      position: 0,
      createdAt: new Date().toISOString()
    };

    // Add to bookmarks array
    data.bookmarks = data.bookmarks || [];
    data.bookmarks.push(newBookmark);

    // Save
    await writeJSON(bookmarksPath, data);

    res.status(201).json(newBookmark);
  } catch (err) {
    console.error('POST /bookmarks error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PATCH /:id
 * Update an existing bookmark (owner only).
 * Body: { title, url, category, description, visibility } (partial)
 * Returns: 200 { ...bookmark } (updated)
 * Returns: 403 (not owner), 404 (not found), 400 (validation error)
 */
router.patch('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const bookmarksPath = getBookmarksPath();

    let data;
    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(404).json({ error: 'Not found' });
      }
      throw err;
    }

    // Find bookmark
    const bookmark = data.bookmarks.find(b => b.id === id);
    if (!bookmark) {
      return res.status(404).json({ error: 'Not found' });
    }

    // Check ownership
    if (bookmark.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Update allowed fields
    const updates = {};
    if (req.body.title !== undefined) updates.title = req.body.title;
    if (req.body.url !== undefined) updates.url = req.body.url;
    if (req.body.category !== undefined) updates.category = req.body.category;
    if (req.body.description !== undefined) updates.description = req.body.description;
    if (req.body.visibility !== undefined) updates.visibility = req.body.visibility;

    // Create updated bookmark for validation
    const updatedBookmark = { ...bookmark, ...updates };

    // Validate updated bookmark
    const validation = validateBookmark(updatedBookmark);
    if (!validation.valid) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }

    // Apply updates
    Object.assign(bookmark, updates);
    bookmark.updatedAt = new Date().toISOString();

    // Save
    await writeJSON(bookmarksPath, data);

    res.status(200).json(bookmark);
  } catch (err) {
    console.error('PATCH /bookmarks/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /:id
 * Delete a bookmark (owner only).
 * Returns: 204 (deleted)
 * Returns: 403 (not owner), 404 (not found)
 */
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const bookmarksPath = getBookmarksPath();

    let data;
    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(404).json({ error: 'Not found' });
      }
      throw err;
    }

    // Find bookmark
    const bookmarkIndex = data.bookmarks.findIndex(b => b.id === id);
    if (bookmarkIndex === -1) {
      return res.status(404).json({ error: 'Not found' });
    }

    const bookmark = data.bookmarks[bookmarkIndex];

    // Check ownership
    if (bookmark.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Remove from bookmarks array
    data.bookmarks.splice(bookmarkIndex, 1);

    // Remove from all users' favorites if present
    data.favorites = data.favorites || {};
    Object.keys(data.favorites).forEach(username => {
      const idx = data.favorites[username].indexOf(id);
      if (idx !== -1) {
        data.favorites[username].splice(idx, 1);
      }
    });

    // Save
    await writeJSON(bookmarksPath, data);

    res.status(204).end();
  } catch (err) {
    console.error('DELETE /bookmarks/:id error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PATCH /:id/favorite
 * Toggle favorite status for the authenticated user.
 * Body: { favorite: true/false }
 * Returns: 200 { ...bookmark }
 * Returns: 404 (not found)
 */
router.patch('/:id/favorite', async (req, res) => {
  try {
    const { id } = req.params;
    const { favorite } = req.body;
    const bookmarksPath = getBookmarksPath();

    let data;
    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(404).json({ error: 'Not found' });
      }
      throw err;
    }

    // Find bookmark
    const bookmark = data.bookmarks.find(b => b.id === id);
    if (!bookmark) {
      return res.status(404).json({ error: 'Not found' });
    }

    // Check if bookmark is visible to user
    if (bookmark.visibility !== 'shared' && bookmark.owner !== req.user.username) {
      return res.status(404).json({ error: 'Not found' });
    }

    // Initialize favorites for user if needed
    data.favorites = data.favorites || {};
    if (!data.favorites[req.user.username]) {
      data.favorites[req.user.username] = [];
    }

    const userFavorites = data.favorites[req.user.username];
    const isFavorited = userFavorites.includes(id);

    // Toggle favorite
    if (favorite && !isFavorited) {
      userFavorites.push(id);
    } else if (!favorite && isFavorited) {
      const idx = userFavorites.indexOf(id);
      userFavorites.splice(idx, 1);
    }

    // Save
    await writeJSON(bookmarksPath, data);

    // Return bookmark with favorite flag set
    res.status(200).json({ ...bookmark, favorite });

  } catch (err) {
    console.error('PATCH /bookmarks/:id/favorite error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /favorites
 * Retrieve user's favorite bookmark IDs
 * Returns: 200 { favorites: [ids...] }
 */
router.get('/favorites', async (req, res) => {
  try {
    const bookmarksPath = getBookmarksPath();
    let data;

    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(200).json({ favorites: [] });
      }
      throw err;
    }

    // Get favorites for current user
    const userFavorites = data.favorites?.[req.user.username] || [];

    res.status(200).json({ favorites: userFavorites });
  } catch (err) {
    console.error('GET /favorites error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /categories
 * Retrieve user's categories (both created and derived from bookmarks)
 * Returns: 200 { categories: [...] }
 */
router.get('/categories', async (req, res) => {
  try {
    const bookmarksPath = getBookmarksPath();
    let data;

    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(200).json({ categories: [] });
      }
      throw err;
    }

    // Get created categories (stored per user)
    const userCategories = data.userCategories?.[req.user.username] || [];

    // Get derived categories from bookmarks
    const bookmarkCategories = new Set(
      (data.bookmarks || [])
        .filter(b => b.owner === req.user.username || b.visibility === 'shared')
        .map(b => b.category)
    );

    // Combine: created categories + derived categories not in created list
    const allCategories = [
      ...userCategories,
      ...Array.from(bookmarkCategories).filter(cat => !userCategories.includes(cat))
    ];

    res.status(200).json({ categories: allCategories });
  } catch (err) {
    console.error('GET /categories error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /categories
 * Create a new category
 * Body: { name: "Category Name" }
 * Returns: 201 { name: "Category Name" }
 */
router.post('/categories', async (req, res) => {
  try {
    const { name } = req.body;

    if (!name || typeof name !== 'string' || name.trim().length === 0) {
      return res.status(400).json({ error: 'Category name is required' });
    }

    const categoryName = name.trim();

    if (categoryName.length > 50) {
      return res.status(400).json({ error: 'Category name too long (max 50 chars)' });
    }

    const bookmarksPath = getBookmarksPath();
    let data;

    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        data = { bookmarks: [], favorites: {}, userCategories: {} };
      } else {
        throw err;
      }
    }

    // Initialize user categories if needed
    data.userCategories = data.userCategories || {};
    if (!data.userCategories[req.user.username]) {
      data.userCategories[req.user.username] = [];
    }

    // Check if category already exists
    if (data.userCategories[req.user.username].includes(categoryName)) {
      return res.status(400).json({ error: 'Category already exists' });
    }

    // Add category
    data.userCategories[req.user.username].push(categoryName);

    // Save
    await writeJSON(bookmarksPath, data);

    res.status(201).json({ name: categoryName });
  } catch (err) {
    console.error('POST /categories error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /categories/:name
 * Delete a category and optionally its bookmarks
 * Query params:
 *   - deleteBookmarks (optional): true to delete bookmarks in this category
 * Returns: 204 (no content)
 */
router.delete('/categories/:name', async (req, res) => {
  try {
    const { name } = req.params;
    const { deleteBookmarks } = req.query;

    const bookmarksPath = getBookmarksPath();
    let data;

    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(404).json({ error: 'Not found' });
      }
      throw err;
    }

    // Initialize user categories if needed
    data.userCategories = data.userCategories || {};
    if (!data.userCategories[req.user.username]) {
      data.userCategories[req.user.username] = [];
    }

    // Check if category exists
    if (!data.userCategories[req.user.username].includes(name)) {
      return res.status(404).json({ error: 'Category not found' });
    }

    // Remove category from user's list
    data.userCategories[req.user.username] = data.userCategories[req.user.username].filter(
      cat => cat !== name
    );

    // Optionally delete bookmarks in this category
    if (deleteBookmarks === 'true') {
      const idsToDelete = (data.bookmarks || [])
        .filter(b => b.category === name && b.owner === req.user.username)
        .map(b => b.id);

      data.bookmarks = (data.bookmarks || []).filter(b => b.category !== name || b.owner !== req.user.username);

      // Remove from favorites
      data.favorites = data.favorites || {};
      Object.keys(data.favorites).forEach(username => {
        data.favorites[username] = data.favorites[username].filter(id => !idsToDelete.includes(id));
      });
    }

    // Save
    await writeJSON(bookmarksPath, data);

    res.status(204).end();
  } catch (err) {
    console.error('DELETE /categories/:name error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PATCH /categories/:name
 * Rename a category. Renames it in the user's created-category list (if present)
 * and rewrites the category field on all of the user's bookmarks from the old
 * name to the new name so bookmarks follow the rename.
 * Body: { newName: "New Name" }
 * Returns: 200 { name: "New Name" }
 * Returns: 400 (invalid/duplicate), 404 (category not found)
 */
router.patch('/categories/:name', async (req, res) => {
  try {
    const { name } = req.params;
    const { newName } = req.body;

    if (!newName || typeof newName !== 'string' || newName.trim().length === 0) {
      return res.status(400).json({ error: 'New category name is required' });
    }

    const trimmed = newName.trim();

    if (trimmed.length > 50) {
      return res.status(400).json({ error: 'Category name too long (max 50 chars)' });
    }

    const bookmarksPath = getBookmarksPath();
    let data;

    try {
      data = await readJSON(bookmarksPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(404).json({ error: 'Not found' });
      }
      throw err;
    }

    data.userCategories = data.userCategories || {};
    const userCats = data.userCategories[req.user.username] || [];

    // Categories can exist as created (userCategories) or derived from bookmarks.
    const ownedCats = new Set(
      (data.bookmarks || [])
        .filter(b => b.owner === req.user.username)
        .map(b => b.category)
    );

    // The category being renamed must exist for this user.
    if (!userCats.includes(name) && !ownedCats.has(name)) {
      return res.status(404).json({ error: 'Category not found' });
    }

    // Reject if the target name already exists (unless it's just a case/no-op rename to itself).
    if (trimmed !== name && (userCats.includes(trimmed) || ownedCats.has(trimmed))) {
      return res.status(400).json({ error: 'Category already exists' });
    }

    // Rename in the user's created-category list (if it lives there).
    data.userCategories[req.user.username] = userCats.map(c => (c === name ? trimmed : c));

    // Rewrite the category on all of this user's bookmarks.
    (data.bookmarks || []).forEach(b => {
      if (b.category === name && b.owner === req.user.username) {
        b.category = trimmed;
      }
    });

    await writeJSON(bookmarksPath, data);

    res.status(200).json({ name: trimmed });
  } catch (err) {
    console.error('PATCH /categories/:name error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
