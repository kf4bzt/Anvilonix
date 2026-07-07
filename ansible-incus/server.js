import http from 'node:http';
import express from 'express';
import cookieSession from 'cookie-session';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from './lib/config.js';
import { requireAuth } from './auth/auth.js';
import { authRoutes } from './routes/auth.js';
import { folderRoutes } from './routes/folders.js';
import { playbookRoutes } from './routes/playbooks.js';
import { configRoutes } from './routes/config.js';
import { inventoryRoutes } from './routes/inventory.js';
import { createRunStore } from './lib/runStore.js';
import { createRunner } from './lib/runner.js';
import { createTicketStore } from './lib/wsTickets.js';
import { runRoutes } from './routes/runs.js';
import { attachWebSocket } from './lib/wsHub.js';
import { createScheduleStore } from './lib/scheduleStore.js';
import { createScheduler } from './lib/scheduler.js';
import { attachNotifier } from './lib/notify.js';
import { playbookRunSpec } from './lib/playbookRunSpec.js';
import { scheduleRoutes } from './routes/schedules.js';
import { lintRoutes } from './routes/lint.js';
import { vaultRoutes } from './routes/vault.js';
import { createUserStore } from './lib/userStore.js';
import { meRoutes } from './routes/me.js';
import { userRoutes } from './routes/users.js';
import { seedAdminFromLegacy } from './lib/migrateAdmin.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export function createApp({ configPath, spawn, runsDir, schedulesPath, cron, fetchFn, usersPath } = {}) {
  const app = express();
  app.locals.configPath = configPath;
  app.use(express.json());

  // Config accessor reused by routes.
  const getConfig = () => loadConfig(configPath);
  app.locals.getConfig = getConfig;

  // User store.
  const userStore = createUserStore(usersPath || join(__dirname, 'data', 'users.json'));
  const getUserStore = () => userStore;
  app.locals.userStore = userStore;

  // Execution stack (Phase 2).
  const store = createRunStore(runsDir || join(__dirname, 'data', 'runs'));
  const runner = createRunner({ spawn, store });   // spawn undefined → runner uses real child_process.spawn
  const tickets = createTicketStore();
  app.locals.runStore = store;
  app.locals.runner = runner;
  app.locals.tickets = tickets;

  // Scheduler + notifications (Phase 4).
  const scheduleStore = createScheduleStore(schedulesPath || join(__dirname, 'data', 'schedules.json'));
  // Start a scheduled playbook run and resolve to its final status.
  async function runScheduledPlaybook({ folderId, playbook }) {
    const cfg = await getConfig();
    const spec = playbookRunSpec(cfg, { folderId, name: playbook }); // throws unknown folderId / invalid name
    const run = await runner.start({ type: 'scheduled', ...spec, user: 'scheduler' });   // throws 'already running'
    const status = await new Promise((resolve) => {
      const onStatus = (m) => { if (m.runId === run.id) { runner.off('status', onStatus); resolve(m.status); } };
      runner.on('status', onStatus);
    });
    return { runId: run.id, status };
  }
  const scheduler = createScheduler({ store: scheduleStore, runPlaybook: runScheduledPlaybook, cron });
  app.locals.scheduleStore = scheduleStore;
  app.locals.scheduler = scheduler;
  attachNotifier({ runner, getConfig, store, fetchFn });

  // Session — secret is read and cached on the first request.
  app.use(async (req, res, next) => {
    if (!app.locals._session) {
      const cfg = await getConfig();
      app.locals._session = cookieSession({
        name: 'acp',
        keys: [cfg.sessionSecret || 'dev-insecure-secret'],
        httpOnly: true,
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
    }
    return app.locals._session(req, res, next);
  });

  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  app.use(authRoutes({ getUserStore }));

  // Everything under /api requires a session.
  app.use('/api', requireAuth);
  app.use(meRoutes({ getUserStore }));
  app.use(userRoutes({ getUserStore }));
  app.use(configRoutes(getConfig, configPath));
  app.use(folderRoutes(getConfig, configPath));
  app.use(playbookRoutes(getConfig));
  app.use(runRoutes({ getConfig, runner, store, tickets }));
  app.use(inventoryRoutes({ getConfig }));
  app.use(scheduleRoutes({ store: scheduleStore, scheduler, cron }));
  app.use(lintRoutes({ getConfig, spawn }));
  app.use(vaultRoutes({ getConfig, spawn }));

  // Static files served AFTER API routes so /api/* and /healthz are unaffected.
  app.use(express.static(join(__dirname, 'public')));

  // Terminal error handler: catches rejections forwarded by asyncHandler.
  // Must be the last app.use (4-arg signature required by Express).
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
  const app = createApp({ configPath, usersPath });
  const cfg = await loadConfig(configPath);
  await seedAdminFromLegacy({ userStore: app.locals.userStore, cfg });
  const server = http.createServer(app);
  attachWebSocket(server, { runner: app.locals.runner, tickets: app.locals.tickets });
  await app.locals.scheduler.reload();
  server.listen(cfg.port, cfg.host, () =>
    console.log(`ansible-control-panel on ${cfg.host}:${cfg.port} (ws at /ws)`));
}
