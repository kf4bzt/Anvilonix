import { remoteLocation } from './lib/runLocations.js';
import express from 'express';
import cookieSession from 'cookie-session';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.js';
import { createUserStore } from './lib/userStore.js';
import { createSourceStore } from './lib/sourceStore.js';
import { createBackupStore } from './lib/backupStore.js';
import { createSnapshotStore } from './lib/snapshotStore.js';
import { createBackupScheduler } from './lib/backupScheduler.js';
import { performBackup, copyToRemote, pruneLocalRetention, pruneRemoteRetention } from './lib/performBackup.js';
import { ensurePolicySchedules } from './lib/policySync.js';
import { dockerBackup } from './lib/dockerBackup.js';
import { backupName as generateBackupName } from './lib/backup.js';
import { performSnapshot as incusPerformSnapshot, pruneSnapshotRetention as pruneIncusSnapshotRetention } from './lib/incusSnapshot.js';
import { performSnapshot as dockerPerformSnapshot, pruneSnapshotRetention as pruneDockerSnapshotRetention } from './lib/dockerSnapshot.js';
import { createIncusClientFactory } from './lib/incusClient.js';
import { createDockerClientFactory } from './lib/dockerClient.js';
import { openPinnedStream } from './lib/incusTransport.js';
import { localTarget } from './lib/storageTargets/local.js';
import { decryptSecret } from './lib/secretBox.js';
import { makeUploader as realMakeUploader } from './lib/backupTargets/index.js';
import { authRoutes } from './routes/auth.js';
import { meRoutes } from './routes/me.js';
import { sourceRoutes } from './routes/sources.js';
import { notificationRoutes } from './routes/notifications.js';
import { postWebhook as realPostWebhook } from './lib/backupWebhook.js';
import { instanceRoutes } from './routes/instances.js';
import { backupRoutes } from './routes/backups.js';
import { snapshotRoutes } from './routes/snapshots.js';
import { backupTargetRoutes } from './routes/backupTargets.js';
import { statusRoutes } from './routes/status.js';
import { triggerRoutes } from './routes/trigger.js';
import { requireAuth } from './auth/auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageJsonVersion = JSON.parse(await readFile(join(__dirname, 'package.json'), 'utf8')).version;

export function createApp({
  configPath,
  usersPath,
  sourcesPath,
  storageRoot,
  backupStorePath,
  snapshotStorePath,
  incusClientFactory = createIncusClientFactory(),
  dockerClientFactory = createDockerClientFactory(),
  openBackupStream,
  makeUploader = realMakeUploader,
  postWebhook = realPostWebhook,
  anvilonixSecret = process.env.ANVILONIX_SECRET || '',
  anvilonixStatusToken = process.env.ANVILONIX_STATUS_TOKEN || '',
  anvilonixTriggerToken = process.env.ANVILONIX_TRIGGER_TOKEN || '',
  appVersion = process.env.APP_VERSION || packageJsonVersion,
  tmpDir = tmpdir(),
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
  const getAnvilonixStatusToken = () => anvilonixStatusToken;
  const getAnvilonixTriggerToken = () => anvilonixTriggerToken;

  // Default: stream a fresh export straight off the source over its own pinned
  // mTLS connection — never re-derives creds from the source registry itself,
  // since the caller (routes/backups.js) already decrypted them for this request.
  const resolvedOpenBackupStream = openBackupStream || (({ source, instance, backup }) =>
    openPinnedStream({
      apiUrl: source.apiUrl, fingerprint: source.fingerprint, clientCert: source.clientCert, clientKey: source.clientKey,
      path: `/1.0/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(backup)}/export`,
    }));

  const backupStore = createBackupStore(backupStorePath || process.env.BACKUP_STORE_PATH || join(__dirname, 'data', 'backups.json'));
  const getBackupStore = () => backupStore;
  app.locals.backupStore = backupStore;

  // What the scheduler actually runs on each due tick: the same performBackup()
  // the HTTP "Back up now" route uses, plus retention pruning against Anvilonix's
  // own storage afterward — never against the source, which never accumulates
  // backups in the first place (performBackup deletes the on-source copy).
  const runScheduledBackup = async ({ sourceId, instance, schedule }) => {
    const source = await sourceStore.get(sourceId);
    if (!source) throw new Error('unknown source');
    const raw = await sourceStore.getRaw(sourceId);
    const cred = decryptSecret(raw.credEnc, anvilonixSecret);
    const sourceWithCred = { ...source, ...cred };
    const client = source.type === 'docker' ? dockerClientFactory(sourceWithCred) : incusClientFactory(sourceWithCred);
    const result = source.type === 'docker'
      ? await dockerBackup({ source: sourceWithCred, instance, backupName: generateBackupName(), client, storageTarget, tmpDir })
      : await performBackup({ source: sourceWithCred, instance, client, storageTarget, openBackupStream: resolvedOpenBackupStream, portable: !!schedule.portable });
    await pruneLocalRetention({ sourceId, instance, storageTarget, retention: schedule.retention });

    // Additional off-site copy, best-effort: an unreachable/misconfigured
    // remote target must never fail a backup that already succeeded locally.
    // Its outcome is still reported back (remoteStatus/remoteError) rather than
    // swallowed — the caller (the scheduler) records it on the run and can
    // alert on it, even though the run itself still counts as a success.
    let remoteStatus = ''; let remoteError = ''; let remoteDestination = '';
    if (schedule.targetId) {
      try {
        const target = await backupStore.getRawTarget(schedule.targetId);
        if (target) {
            remoteDestination = remoteLocation(target, source.id, instance, result.name);
          const secret = decryptSecret(target.secretEnc, anvilonixSecret);
          const remoteUploader = makeUploader(target, secret);
          await copyToRemote({ sourceId, instance, backupName: result.name, storageTarget, remoteUploader });
          await pruneRemoteRetention({ sourceId, instance, remoteUploader, retention: schedule.retention });
          remoteStatus = 'success';
        }
      } catch (err) {
        remoteStatus = 'failed';
        remoteError = err.message || String(err);
        console.error(`[anvilonix-backups] remote copy to target ${schedule.targetId} failed for ${sourceId}/${instance}: ${remoteError}`);
      }
    }

    return { ...result, remoteStatus, remoteError, remoteDestination };
  };
  // Independent of incus-control — Anvilonix must be able to tell you a
  // scheduled backup failed whether or not that app is even installed.
  const notifyFailure = async ({ sourceId, instance, error }) => {
    const cfg = await backupStore.getRawWebhookConfig();
    if (!cfg) return;
    const source = await sourceStore.get(sourceId);
    const authValue = cfg.secretEnc && anvilonixSecret ? decryptSecret(cfg.secretEnc, anvilonixSecret).token : undefined;
    await postWebhook({ url: cfg.url, flavor: cfg.flavor, authHeader: cfg.authHeader, authValue }, { status: 'failed', sourceId, sourceName: (source && source.name) || sourceId, instance, name: '', error });
  };
  const syncClusterPolicies = async () => {
    const policies = await backupStore.listPolicies();
    for (const [sourceId, policy] of Object.entries(policies)) {
      const source = await sourceStore.get(sourceId);
      if (!source || source.type !== 'incus') continue;
      const raw = await sourceStore.getRaw(sourceId);
      const cred = decryptSecret(raw.credEnc, anvilonixSecret);
      const client = incusClientFactory({ ...source, ...cred });
      const names = (await client.listInstances()).map((inst) => inst.name).filter(Boolean);
      await ensurePolicySchedules(backupStore, sourceId, policy, names, Date.now());
    }
  };
  const backupScheduler = createBackupScheduler({ store: backupStore, runBackup: runScheduledBackup, notifyFailure, beforeTick: syncClusterPolicies });
  app.locals.backupScheduler = backupScheduler;
  if (process.env.NODE_ENV !== 'test') backupScheduler.start();

  // Snapshots (Phase 11): a fast, on-source checkpoint distinct from the
  // export-based backups above — its own store/schedule/retention, no
  // storageTarget or remote-target concept (nothing ever leaves the source).
  const snapshotStore = createSnapshotStore(snapshotStorePath || process.env.SNAPSHOT_STORE_PATH || join(__dirname, 'data', 'snapshots.json'));
  const getSnapshotStore = () => snapshotStore;
  app.locals.snapshotStore = snapshotStore;

  const runScheduledSnapshot = async ({ sourceId, instance, schedule }) => {
    const source = await sourceStore.get(sourceId);
    if (!source) throw new Error('unknown source');
    const raw = await sourceStore.getRaw(sourceId);
    const cred = decryptSecret(raw.credEnc, anvilonixSecret);
    const sourceWithCred = { ...source, ...cred };
    const client = source.type === 'docker' ? dockerClientFactory(sourceWithCred) : incusClientFactory(sourceWithCred);
    const result = source.type === 'docker'
      ? await dockerPerformSnapshot({ client, instance })
      : await incusPerformSnapshot({ client, instance });
    const pruneRetention = source.type === 'docker' ? pruneDockerSnapshotRetention : pruneIncusSnapshotRetention;
    await pruneRetention({ client, instance, retention: schedule.retention });
    return result;
  };
  const notifySnapshotFailure = async ({ sourceId, instance, error }) => {
    const cfg = await backupStore.getRawWebhookConfig();
    if (!cfg) return;
    const source = await sourceStore.get(sourceId);
    const authValue = cfg.secretEnc && anvilonixSecret ? decryptSecret(cfg.secretEnc, anvilonixSecret).token : undefined;
    await postWebhook({ url: cfg.url, flavor: cfg.flavor, authHeader: cfg.authHeader, authValue }, { status: 'failed', kind: 'snapshot', sourceId, sourceName: (source && source.name) || sourceId, instance, name: '', error });
  };
  const snapshotScheduler = createBackupScheduler({ store: snapshotStore, runBackup: runScheduledSnapshot, notifyFailure: notifySnapshotFailure });
  app.locals.snapshotScheduler = snapshotScheduler;
  if (process.env.NODE_ENV !== 'test') snapshotScheduler.start();

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', service: 'anvilonix-backups' }));
  // Token-gated, not session-cookie-gated — mounted ahead of the session/auth
  // middleware below so it never depends on a browser login.
  app.use(statusRoutes({ getSourceStore, getBackupStore, storageTarget, getAnvilonixStatusToken }));
  app.use(triggerRoutes({
    getSourceStore, incusClientFactory, dockerClientFactory, openBackupStream: resolvedOpenBackupStream,
    storageTarget, getAnvilonixSecret, getBackupStore, makeUploader, tmpDir, getAnvilonixTriggerToken,
  }));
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
  app.use(instanceRoutes({ getSourceStore, incusClientFactory, dockerClientFactory, getAnvilonixSecret, getBackupStore }));
  app.use(notificationRoutes({ getBackupStore, getAnvilonixSecret, postWebhook }));
  app.use(backupRoutes({ getSourceStore, incusClientFactory, dockerClientFactory, openBackupStream: resolvedOpenBackupStream, storageTarget, getAnvilonixSecret, getBackupStore, makeUploader, tmpDir }));
  app.use(snapshotRoutes({ getSourceStore, incusClientFactory, dockerClientFactory, getAnvilonixSecret, getSnapshotStore }));
  app.use(backupTargetRoutes({ getBackupStore, getAnvilonixSecret, makeUploader }));

  return app;
}

if (process.env.NODE_ENV !== 'test' && import.meta.url === `file://${process.argv[1]}`) {
  const app = createApp({});
  const cfg = await loadConfig(process.env.CONFIG_PATH || join(__dirname, 'config.json'));
  app.listen(cfg.port, cfg.host, () => console.log(`anvilonix-backups on ${cfg.host}:${cfg.port}`));
}
