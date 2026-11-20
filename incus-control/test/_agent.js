import request from 'supertest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

// clientFactory defaults to a stub so foundation tests never touch a real Incus server.
export async function makeApp({ users = [], clientFactory = () => ({}), cephClientFactory, fetchRemoteImages, discoverFingerprint, backupSecret, appVersion, postWebhook, postDigestWebhook, resolveAssistant, buildSnapshot, fetchLatestIncusVersion = async () => null, anvilonixUrl, anvilonixStatusToken, anvilonixTriggerToken, anvilonixPublicUrl, fetchAnvilonixStatus, triggerAnvilonixBackup, controlUi, dashboardUrl } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'icp-'));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const serversPath = join(dir, 'servers.json');
  const templatesPath = join(dir, 'templates.json');
  const operationalDataPath = join(dir, 'operations.json');
  const alertDataPath = join(dir, 'alerts.json');
  const updatesDataPath = join(dir, 'updates.json');
  const assistantConfigDataPath = join(dir, 'assistant-config.json');
  const assistantUsageDataPath = join(dir, 'assistant-usage.json');
  const gitopsDataPath = join(dir, 'gitops.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  for (const u of users) await store.add({ username: u.username, passwordHash: await hashPassword('pw'), role: u.role });
  return { app: createApp({ configPath, usersPath, tokensPath: join(dir, 'api-tokens.json'), maintenancePath: join(dir, 'maintenance.json'), serversPath, templatesPath, topologyDataPath: join(dir, 'topology-declarations.json'), recoveryMetadataPath: join(dir, 'recovery-metadata.json'), operationalDataPath, clientFactory, cephClientFactory, fetchRemoteImages, discoverFingerprint, backupSecret, appVersion, alertDataPath, updatesDataPath, postWebhook, postDigestWebhook, assistantConfigDataPath, assistantUsageDataPath, gitopsDataPath, loadBalancerDataPath: join(dir, 'loadbalancers.json'), resolveAssistant, buildSnapshot, fetchLatestIncusVersion, anvilonixUrl, anvilonixStatusToken, anvilonixTriggerToken, anvilonixPublicUrl, fetchAnvilonixStatus, triggerAnvilonixBackup, controlUi, dashboardUrl }), configPath, serversPath, operationalDataPath, dir };
}

export async function loggedInAgent(app, password = 'pw', username = 'admin') {
  const agent = request.agent(app);
  const res = await agent.post('/login').send({ username, password });
  if (res.status !== 200) throw new Error('login failed in test helper');
  return agent;
}
