import http from 'node:http';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from './lib/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export function createApp({ configPath, usersPath, serversPath, clientFactory } = {}) {
  const app = express();
  app.locals.configPath = configPath;
  app.use(express.json());

  const getConfig = () => loadConfig(configPath);
  app.locals.getConfig = getConfig;

  // --- stores + factory wired here in later tasks (userStore, serverStore, clientFactory) ---

  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));

  // --- auth + API routes mounted here in later tasks ---

  app.use(express.static(join(__dirname, 'public')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const configPath = process.env.CONFIG_PATH || 'config.json';
  const usersPath = process.env.USERS_PATH || join(__dirname, 'data', 'users.json');
  const serversPath = process.env.SERVERS_PATH || join(__dirname, 'data', 'servers.json');
  const app = createApp({ configPath, usersPath, serversPath });
  const cfg = await loadConfig(configPath);
  const server = http.createServer(app);
  server.listen(cfg.port, cfg.host, () =>
    console.log(`incus-control on ${cfg.host}:${cfg.port}`));
}
