import express from 'express';
import cookieSession from 'cookie-session';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.js';
import { createUserStore } from './lib/userStore.js';
import { createSourceStore } from './lib/sourceStore.js';
import { createIncusClientFactory } from './lib/incusClient.js';
import { openPinnedStream } from './lib/incusTransport.js';
import { localTarget } from './lib/storageTargets/local.js';
import { authRoutes } from './routes/auth.js';
import { meRoutes } from './routes/me.js';
import { sourceRoutes } from './routes/sources.js';
import { backupRoutes } from './routes/backups.js';
import { requireAuth } from './auth/auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageJsonVersion = JSON.parse(await readFile(join(__dirname, 'package.json'), 'utf8')).version;

export function createApp({
  configPath,
  usersPath,
  sourcesPath,
  storageRoot,
  incusClientFactory = createIncusClientFactory(),
  openBackupStream,
  anvilonixSecret = process.env.ANVILONIX_SECRET || '',
  appVersion = process.env.APP_VERSION || packageJsonVersion,
} = {}) {
  const app = express();
  app.use(express.json());
  app.set('trust proxy', true);
  app.locals.appVersion = appVersion;

  const getConfig = () => loadConfig(configPath || process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.locals.getConfig = getConfig;

  const userStore = createUserStore(usersPath || process.env.USERS_PATH || join(__dirname, 'data', 'users.json'));
  const getUserStore = () => userStore;
  app.locals.userStore = userStore;

  const sourceStore = createSourceStore(sourcesPath || process.env.SOURCES_PATH || join(__dirname, 'data', 'sources.json'));
  const getSourceStore = () => sourceStore;
  app.locals.sourceStore = sourceStore;

  const storageTarget = localTarget({ root: storageRoot || process.env.STORAGE_ROOT || join(__dirname, 'storage') });
  const getAnvilonixSecret = () => anvilonixSecret;

  // Default: stream a fresh export straight off the source over its own pinned
  // mTLS connection — never re-derives creds from the source registry itself,
  // since the caller (routes/backups.js) already decrypted them for this request.
  const resolvedOpenBackupStream = openBackupStream || (({ source, instance, backup }) =>
    openPinnedStream({
      apiUrl: source.apiUrl, fingerprint: source.fingerprint, clientCert: source.clientCert, clientKey: source.clientKey,
      path: `/1.0/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(backup)}/export`,
    }));

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', service: 'anvilonix-backups' }));
  app.use(express.static(join(__dirname, 'public')));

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
  app.use(sourceRoutes({ getSourceStore, getAnvilonixSecret }));
  app.use(backupRoutes({ getSourceStore, incusClientFactory, openBackupStream: resolvedOpenBackupStream, storageTarget, getAnvilonixSecret }));

  return app;
}

if (process.env.NODE_ENV !== 'test' && import.meta.url === `file://${process.argv[1]}`) {
  const app = createApp({});
  const cfg = await loadConfig(process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.listen(cfg.port, cfg.host, () => console.log(`anvilonix-backups on ${cfg.host}:${cfg.port}`));
}
