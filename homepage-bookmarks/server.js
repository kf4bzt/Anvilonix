import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { verifySession } from './lib/auth.js';
import apiRouter from './routes/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load configuration
let config;
try {
  const configPath = path.join(__dirname, 'config.json');
  const configData = await fs.readFile(configPath, 'utf-8');
  config = JSON.parse(configData);
} catch (err) {
  console.error('Failed to load config.json:', err.message);
  process.exit(1);
}

const app = express();

// Middleware: Parse JSON
app.use(express.json());

// Middleware: Parse cookies (signed with sessionSecret)
app.use(cookieParser(config.sessionSecret));

// Middleware: Session verification
app.use((req, res, next) => {
  const sessionCookie = req.signedCookies.session;

  if (sessionCookie) {
    const session = verifySession(sessionCookie, config.sessionSecret, config.sessionExpiry);
    if (session) {
      req.user = session;
    }
  }

  next();
});

// Middleware: Serve static files from public/
app.use(express.static(path.join(__dirname, 'public')));

// Routes: Mount API router
app.use('/api', apiRouter);

// Middleware: SPA fallback - serve index.html for any unmatched route
app.get('/*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'), (err) => {
    if (err) {
      res.status(404).send('Not found');
    }
  });
});

// Middleware: Global error handler
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Start server
const port = config.port || 3000;
app.listen(port, '0.0.0.0', () => {
  console.log(`Server running at http://0.0.0.0:${port}`);
});
