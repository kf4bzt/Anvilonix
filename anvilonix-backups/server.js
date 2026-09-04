import express from 'express';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageJsonVersion = JSON.parse(await readFile(join(__dirname, 'package.json'), 'utf8')).version;

export function createApp({ configPath, appVersion = process.env.APP_VERSION || packageJsonVersion } = {}) {
  const app = express();
  app.use(express.json());
  app.set('trust proxy', true);
  app.locals.appVersion = appVersion;

  const getConfig = () => loadConfig(configPath || process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.locals.getConfig = getConfig;

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', service: 'anvilonix-backups' }));

  return app;
}

if (process.env.NODE_ENV !== 'test' && import.meta.url === `file://${process.argv[1]}`) {
  const app = createApp({});
  const cfg = await loadConfig(process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.listen(cfg.port, cfg.host, () => console.log(`anvilonix-backups on ${cfg.host}:${cfg.port}`));
}
