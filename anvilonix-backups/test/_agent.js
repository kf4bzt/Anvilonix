import request from 'supertest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

// Foundation helper for route tests: a throwaway temp dir, a seeded 'admin'/'pw'
// user (plus any extra `users`), and a real createApp() wired to it. Every store and the
// storage root default to that temp dir too — createApp() otherwise falls back to the real
// ./data and ./storage, which parallel test files would then share and corrupt. Tests can still
// override any path (or inject collector factories) through `extra`, same shape as
// incus-control's test/_agent.js.
// A host with plenty of headroom, for the backup safety preflight (getInstance
// and getResources), added to any fake Incus client that doesn't define them.
export const healthyHost = {
  getInstance: async () => ({ location: 'node-1', devices: {} }),
  getResources: async () => ({ memory: { total: 64 * 1024 ** 3, used: 8 * 1024 ** 3 }, cpu: { total: 16 }, load: { Average1Min: 1 } }),
};

export async function makeApp({ users = [], appVersion, ...extra } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-'));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  await saveConfig(configPath, { host: '0.0.0.0', port: 8080, sessionSecret: 'test-secret' });
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  for (const u of users) await store.add({ username: u.username, passwordHash: await hashPassword('pw'), role: u.role });
  const app = createApp({
    configPath,
    usersPath,
    sourcesPath: join(dir, 'sources.json'),
    backupStorePath: join(dir, 'backups.json'),
    snapshotStorePath: join(dir, 'snapshots.json'),
    storageRoot: join(dir, 'storage'),
    appVersion,
    // No 60-second pause between exports in tests.
    backupCooldownMs: 0,
    ...extra,
    ...(extra.incusClientFactory && {
      incusClientFactory: (...args) => ({ ...healthyHost, ...extra.incusClientFactory(...args) }),
    }),
  });
  return { app, appLocals: app.locals, configPath, usersPath, dir };
}

export async function loggedInAgent(app, password = 'pw', username = 'admin') {
  const agent = request.agent(app);
  const res = await agent.post('/login').send({ username, password });
  if (res.status !== 200) throw new Error('login failed in test helper');
  return agent;
}
