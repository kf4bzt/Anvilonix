import {proxyTrust,sessionCookieSecurity} from './lib/proxySettings.js';
import { createReadinessVerifier } from './lib/readiness.js';
import { builtinTemplates } from './lib/templates.js';
import { createSsoClient } from './sso-client.js';
import express from 'express';
import cookieSession from 'cookie-session';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

import { loadConfig } from './lib/config.js';
import { createUserStore } from './lib/userStore.js';
import { workspaceIdentity } from './routes/workspaceIdentity.js';
import { workspaceAccounts } from './routes/workspaceAccounts.js';
import { createTemplateStore } from './lib/templateStore.js';
import { createDeploymentStore } from './lib/deploymentStore.js';
import { createConnectionSettings } from './lib/connectionSettings.js';
import { settingsRoutes } from './routes/settings.js';
import { requireAuth, requireOperator, requireAdmin } from './auth/auth.js';
import { authRoutes } from './routes/auth.js';
import { templateRoutes } from './routes/templates.js';
import { deployRoutes } from './routes/deploy.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname; // server.js lives at project root

async function main() {
  const config = await loadConfig();

  // Paths from env or defaults
  const usersPath = process.env.USERS_PATH || join(ROOT, 'data', 'users.json');
  const customsPath = process.env.TEMPLATES_PATH || join(ROOT, 'data', 'custom-templates.json');
  const deploymentsPath = process.env.DEPLOYMENTS_PATH || join(ROOT, 'data', 'deployments.json');

  // Stores
  const userStore = createUserStore(usersPath);
  const templateStore = createTemplateStore(customsPath);
  const deploymentStore = createDeploymentStore(deploymentsPath);

  const settings = await createConnectionSettings({
    path: process.env.CONNECTION_SETTINGS_PATH || join(ROOT, 'data', 'connection-settings.json'),
    secret: config.sessionSecret || 'dev-only-change-me', defaults: config.incusControl,
  });
  const getDeployClient = () => settings.getClient();

  const verifier = createReadinessVerifier({ store: deploymentStore, getClient: getDeployClient,
    getTemplate: async id => builtinTemplates.find(t => t.id === id) || await templateStore.get(id) });

  const app = express();
  const trustProxy=proxyTrust(config);
  if (trustProxy) app.set('trust proxy', trustProxy);
  app.use(express.json({ limit: '256kb' }));
  app.disable('x-powered-by');

  // Security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  // Session
  app.use(cookieSession({
    name: 'anvilonix-deploy-session',
    keys: [config.sessionSecret || 'dev-only-change-me'],
    maxAge: 24 * 60 * 60 * 1000, // 24h
    sameSite: 'lax',
    secure: sessionCookieSecurity(config),
  }));

  const workspaceSso = createSsoClient({
    findUser: username => userStore.findUser(username),
    establishSession: (req, user) => { req.session = { userId: user.username, role: user.role }; },
  });
  app.use((req, res, next) => { workspaceSso.handle(req, res).then(handled => { if (!handled) next(); }).catch(next); });

  app.use(workspaceIdentity({ listUsers: () => userStore.listUsers(), findUser: u => userStore.findUser(u) }));
  app.use(workspaceAccounts({ userStore }));

  // Health
  app.get('/build-info.json', (_req, res) => res.set('Cache-Control', 'no-store').sendFile(join(ROOT, 'public/build-info.json')));
  // The version, like the other Anvilonix apps, so a deploy can be checked without signing in.
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  app.get('/healthz', (req, res) => res.json({ ok: true, app: 'anvilonix-deploy', version }));

  // API routes
  app.use(authRoutes({ getUserStore: userStore }));
  app.use(templateRoutes({ getTemplateStore: templateStore, requireAuth: requireAuth({ getUserStore: userStore }), requireOperator }));
  app.use(settingsRoutes({ settings, requireAuth: requireAuth({ getUserStore: userStore }), requireAdmin }));
  app.use(deployRoutes({
    getDeployClient, verifier,
    getTemplateStore: templateStore,
    getDeploymentStore: deploymentStore,
    requireAuth: requireAuth({ getUserStore: userStore }),
    requireOperator,
  }));

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.statusCode || error.status || 500;
    res.status(status).json({ error: status < 500 ? error.message : 'Request failed', ...(status >= 500 && process.env.NODE_ENV !== 'production' ? { detail: error.message } : {}) });
  });

  // Static files
  const publicDir = join(ROOT, 'public');
  app.use(express.static(publicDir));

  // SPA fallback
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(join(publicDir, 'index.html'), err => {
      if (err) res.status(404).send('Not found');
    });
  });

  verifier.start();
  app.listen(config.port, config.host, () => {
    console.log(`Anvilonix Deploy listening on ${config.host}:${config.port}`);
    console.log(`Incus Control URL: ${config.incusControl.url || '(not configured)'}`);
  });
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});