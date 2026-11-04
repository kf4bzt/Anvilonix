import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';
import { verifyPassword, signSession } from '../lib/auth.js';
import { readJSON } from '../lib/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = express.Router();

// Load configuration once at module load
let config;
try {
  const configPath = path.join(__dirname, '..', 'config.json');
  const configData = await fs.readFile(configPath, 'utf-8');
  config = JSON.parse(configData);
} catch (err) {
  console.error('Failed to load config.json in auth router:', err.message);
  config = { sessionSecret: '', sessionExpiry: 604800000 };
}

/**
 * POST /login
 * Authenticates a user and creates a session cookie.
 * Body: { username, password }
 * Returns: 200 { username } + session cookie (if valid)
 * Returns: 400 (missing fields) or 401 (invalid creds)
 */
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    // Validate required fields
    if (!username || !password) {
      return res.status(400).json({ error: 'Missing username or password' });
    }

    // Load users.json
    const usersPath = path.join(__dirname, '..', config.dataDir || './data', 'users.json');
    let users;
    try {
      users = await readJSON(usersPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      throw err;
    }

    // Find user by username (users is object: { username: { password, created } })
    const user = users[username];
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Verify password
    const passwordMatch = await verifyPassword(password, user.password);
    if (!passwordMatch) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Generate signed session cookie
    const sessionCookie = signSession(username, config.sessionSecret);

    // Set signed cookie with security options
    res.cookie('session', sessionCookie, {
      signed: true,
      httpOnly: true,
      sameSite: 'strict',
      maxAge: config.sessionExpiry
    });

    // Return success with username
    res.status(200).json({ username });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /logout
 * Clears the session cookie and logs out the user.
 * Returns: 200 { message: "Logged out" }
 */
router.post('/logout', (req, res) => {
  res.clearCookie('session');
  res.status(200).json({ message: 'Logged out' });
});

/**
 * GET /check
 * Checks if the user is authenticated.
 * Returns: 200 { username } (if authenticated)
 * Returns: 401 (if not authenticated)
 */
router.get('/check', (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  res.status(200).json({ username: req.user.username });
});

export default router;
