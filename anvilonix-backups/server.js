import express from 'express';
import cookieSession from 'cookie-session';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.js';
import { createUserStore } from './lib/userStore.js';
import { authRoutes } from './routes/auth.js';
import { meRoutes } from './routes/me.js';
import { requireAuth } from './auth/auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageJsonVersion = JSON.parse(await readFile(join(__dirname, 'package.json'), 'utf8')).version;

export function createApp({ configPath, usersPath, appVersion = process.env.APP_VERSION || packageJsonVersion } = {}) {
  const app = express();
  app.use(express.json());
  app.set('trust proxy', true);
  app.locals.appVersion = appVersion;

  const getConfig = () => loadConfig(configPath || process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.locals.getConfig = getConfig;

  const userStore = createUserStore(usersPath || process.env.USERS_PATH || join(__dirname, 'data', 'users.json'));
  const getUserStore = () => userStore;
  app.locals.userStore = userStore;

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', service: 'anvilonix-backups' }));

  // Session cookie, keyed lazily off config.sessionSecret so the app can boot and
  // answer /healthz even before `npm run init` has ever been run.
  app.use(async (req, res, next) => {
    if (!app.locals._session) {
      const cfg = await getConfig();
      if (!cfg.sessionSecret) return res.status(500).json({ error: 'server misconfigured: sessionSecret is not set' });
      app.locals._session = cookieSession({ name: 'anv', keys: [cfg.sessionSecret], httpOnly: true, sameSite: 'strict', maxAge: 7 * 24 * 60 * 60 * 1000 });
    }
    return app.locals._session(req, res, next);
  });

  app.use(authRoutes({ getUserStore }));
  app.use('/api', requireAuth({ getUserStore }));
  app.use(meRoutes({ appVersion }));

  return app;
}

if (process.env.NODE_ENV !== 'test' && import.meta.url === `file://${process.argv[1]}`) {
  const app = createApp({});
  const cfg = await loadConfig(process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.listen(cfg.port, cfg.host, () => console.log(`anvilonix-backups on ${cfg.host}:${cfg.port}`));
}
