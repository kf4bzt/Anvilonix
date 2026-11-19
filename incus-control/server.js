import http from 'node:http';
import { liveMonitoringRoutes } from './routes/liveMonitoring.js';
import { readFileSync } from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import cookieSession from 'cookie-session';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from './lib/config.js';
import { requireAuth } from './auth/auth.js';
import { createUserStore } from './lib/userStore.js';
import { createServerStore } from './lib/serverStore.js';
import { createRecoveryMetadataStore } from './lib/recoveryMetadataStore.js';
import { createTicketStore } from './lib/wsTickets.js';
import { authRoutes } from './routes/auth.js';
import { setupRoutes } from './routes/setup.js';
import { networkBridgeRoutes } from './routes/networkBridges.js';
import { reviewedResourceRoutes } from './routes/reviewedResources.js';
import { createSpiceGateway } from './lib/spiceGateway.js';
import { createInitialSetup } from './lib/initialSetup.js';
import { meRoutes } from './routes/me.js';
import { userRoutes } from './routes/users.js';
import { serverRoutes } from './routes/servers.js';
import { clientCertificateRoutes } from './routes/clientCertificate.js';
import { templateRoutes } from './routes/templates.js';
import { createTemplateStore } from './lib/templateStore.js';
import { makeClientFactory } from './lib/clientFactory.js';
import { makeCephClientFactory } from './lib/cephClientFactory.js';
import { instanceRoutes } from './routes/instances.js';
import { instanceRenameRoutes } from './routes/instanceRename.js';
import { instanceInspectionRoutes } from './routes/instanceInspection.js';
import { snapshotRoutes } from './routes/snapshots.js';
import { healthRoutes } from './routes/health.js';
import { cephRoutes } from './routes/ceph.js';
import { resourceMgmtRoutes } from './routes/resourceMgmt.js';
import { createRemoteImages } from './lib/simplestreams.js';
import { imageRoutes } from './routes/images.js';
import { consoleRoutes } from './routes/console.js';
import { createMaintenanceActions } from './lib/maintenanceActions.js';
import { topologyRoutes } from './routes/topology.js';
import { createTopologyDeclarationStore } from './lib/topologyDeclarations.js';
import { connectionDiagnosticRoutes } from './routes/connectionDiagnostics.js';
import { createConsoleSessionRegistry } from './lib/consoleSessionRegistry.js';
import { confidenceRoutes } from './routes/confidence.js';
import { overviewRoutes } from './routes/overview.js';
import { clusterRoutes } from './routes/cluster.js';
import { attachConsole } from './lib/consoleWs.js';
import { attachLogFollow } from './lib/logFollowWs.js';
import { makeCredsLoader } from './lib/incusCreds.js';
import { fetchServerFingerprint } from './lib/incusTransport.js';
import { gitopsRoutes } from './routes/gitops.js';
import { createGitopsStore } from './lib/gitopsStore.js';
import { createGitopsReconciler } from './lib/gitopsReconciler.js';
import { decryptSecret } from './lib/secretBox.js';
import { alertRoutes } from './routes/alerts.js';
import { monitoringRoutes } from './routes/monitoring.js';
import { createAlertStore } from './lib/alertStore.js';
import { createAlertEvaluator } from './lib/alertEvaluator.js';
import { gatherSignals } from './lib/alertSignals.js';
import { postWebhook as realPostWebhook, postDigestWebhook as realPostDigestWebhook } from './lib/alertWebhook.js';
import { createDigestScheduler } from './lib/digestScheduler.js';
import { formatPrometheusMetrics } from './lib/prometheusMetrics.js';
import { createConfidenceCache } from './lib/confidenceCache.js';
import { updateRoutes } from './routes/updates.js';
import { createUpdatesStore } from './lib/updatesStore.js';
import { createUpdateScanner } from './lib/updateScanner.js';
import { fetchLatestIncusVersion as realFetchLatestIncusVersion } from './lib/updateCheck.js';
import { createOperationalStore } from './lib/operationalStore.js';
import { operationsRoutes } from './routes/operations.js';
import { assistantRoutes } from './routes/assistant.js';
import { createAssistant } from './lib/assistant.js';
import { buildSnapshot as buildFleetSnapshot } from './lib/assistantSnapshot.js';
import { createAssistantConfigStore } from './lib/assistantConfigStore.js';
import { createAssistantUsageStore } from './lib/assistantUsageStore.js';
import { createLoadBalancerStore } from './lib/loadBalancerStore.js';
import { dataPath } from './lib/dataDir.js';
import { assistantConfigRoutes } from './routes/assistantConfig.js';
import { isAuditable, classifyAudit, auditActor, buildAuditEntry } from './lib/auditLog.js';
import { buildDashboardSnapshot } from './lib/dashboardSnapshot.js';
import { createDashboardSnapshotCache } from './lib/dashboardSnapshotCache.js';
import { summarizeServer } from './lib/overview.js';
import { dashboardSnapshotRoutes } from './routes/dashboardSnapshot.js';
import { fetchAnvilonixStatus as realFetchAnvilonixStatus, triggerAnvilonixBackup as realTriggerAnvilonixBackup, matchSourceForServer } from './lib/anvilonixStatus.js';
import { backupStatusRoutes } from './routes/backupStatus.js';
import { loadBalancerRoutes } from './routes/loadBalancers.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// APP_VERSION is set in the k8s manifest, bumped alongside the image tag on every deploy — the
// package.json version is a separate, manually-maintained semver, kept only as a local-dev
// fallback for when APP_VERSION isn't set (e.g. running outside the deployed container).
const packageJsonVersion = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8')).version;

// The page Control serves at / when its own UI is off. Plain markup: no scripts, no styles.
const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function backendPageLink(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('DASHBOARD_URL must be an http(s) URL'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('DASHBOARD_URL must be an http(s) URL');
  return u.href;
}
function backendPage(dashboardLink) {
  const open = dashboardLink ? `<p>Open the dashboard at <a href="${escapeHtml(dashboardLink)}">${escapeHtml(dashboardLink)}</a>.</p>` : '<p>Open the Anvilonix Dashboard to manage your infrastructure.</p>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Incus Control</title></head><body><h1>Incus Control</h1><p>Incus Control is running as the Anvilonix backend. Its own web interface is turned off.</p>${open}</body></html>`;
}

export function createApp({ configPath, usersPath, setupTokenPath, setupEnv = process.env, loadBalancerDataPath, serversPath, templatesPath, topologyDataPath, recoveryMetadataPath, operationalDataPath, alertDataPath, updatesDataPath, backupSecret = process.env.BACKUP_SECRET || '', appVersion = process.env.APP_VERSION || packageJsonVersion, clientFactory, cephClientFactory, fetchRemoteImages, discoverFingerprint, postWebhook = realPostWebhook, postDigestWebhook = realPostDigestWebhook, fetchLatestIncusVersion = realFetchLatestIncusVersion, assistantConfigDataPath, assistantUsageDataPath, gitopsDataPath, resolveAssistant, buildSnapshot, anvilonixUrl = process.env.ANVILONIX_URL || '', anvilonixStatusToken = process.env.ANVILONIX_STATUS_TOKEN || '', anvilonixTriggerToken = process.env.ANVILONIX_TRIGGER_TOKEN || '', anvilonixPublicUrl = process.env.ANVILONIX_PUBLIC_URL || '', fetchAnvilonixStatus = realFetchAnvilonixStatus, triggerAnvilonixBackup = realTriggerAnvilonixBackup, controlUi = process.env.CONTROL_UI, dashboardUrl = process.env.DASHBOARD_URL } = {}) {
  // Control's own web UI is retired in favour of the Anvilonix Dashboard. CONTROL_UI=enabled
  // keeps serving it for one more release as an escape hatch.
  const uiMode = controlUi === undefined || controlUi === '' ? 'disabled' : controlUi;
  if (!['disabled', 'enabled'].includes(uiMode)) throw new Error('CONTROL_UI must be "disabled" or "enabled"');
  const dashboardLink = dashboardUrl ? backendPageLink(dashboardUrl) : null;
  const app = express();
  app.locals.configPath = configPath;
  // Set TRUST_PROXY (e.g. "1", or the proxy's CIDR) when running behind a reverse proxy, so
  // req.ip — which the login rate limiter keys on — is the real client rather than the proxy.
  if (process.env.TRUST_PROXY) {
    const tp = process.env.TRUST_PROXY;
    app.set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? true : tp);
  }
  // Static UI: all scripts are same-origin files (no inline script); inline style attributes are
  // used throughout, hence 'unsafe-inline' for styles only. upgrade-insecure-requests is off
  // because the app is also served over plain HTTP on the LAN, where it would break every asset.
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: null,
      },
    },
  }));
  app.use(express.json());

  const getConfig = () => loadConfig(configPath);
  app.locals.getConfig = getConfig;

  const userStore = createUserStore(usersPath || dataPath('users.json'));
  const getUserStore = () => userStore;
  app.locals.userStore = userStore;
  const initialSetup = createInitialSetup({ getUserStore, tokenPath: setupTokenPath || dataPath('setup-token'), env: setupEnv });
  app.locals.initialSetup = initialSetup;

  const serverStore = createServerStore(serversPath || dataPath('servers.json'));
  const getServerStore = () => serverStore;
  app.locals.serverStore = serverStore;
  const topologyDeclarations = createTopologyDeclarationStore(topologyDataPath || dataPath('topology-declarations.json'));
  app.locals.topologyDeclarations = topologyDeclarations;

  const templateStore = createTemplateStore(templatesPath || dataPath('templates.json'));
  const getTemplateStore = () => templateStore;

  const recoveryMetadataStore = createRecoveryMetadataStore(recoveryMetadataPath || dataPath('recovery-metadata.json'));
  app.locals.recoveryMetadataStore = recoveryMetadataStore;

  const operationalStore = createOperationalStore(operationalDataPath || dataPath('operations.json'));
  app.locals.operationalStore = operationalStore;

  const consoleTickets = createTicketStore();
  app.locals.consoleTickets = consoleTickets;
  const consoleSessions = createConsoleSessionRegistry();
  app.locals.consoleSessions = consoleSessions;

  const pendingActionTickets = createTicketStore({ ttlMs: 5 * 60 * 1000 });
  app.locals.pendingActionTickets = pendingActionTickets;

  const resolvedClientFactory = clientFactory || makeClientFactory({ getConfig });
  const maintenanceActions = createMaintenanceActions({ operationalStore, getServerStore, clientFactory: resolvedClientFactory, getLoadBalancerStore: () => app.locals.loadBalancerStore, declarations: topologyDeclarations, readRecoveryStatus: () => fetchAnvilonixStatus({ url: anvilonixUrl, token: anvilonixStatusToken }) });
  const resolvedCephClientFactory = cephClientFactory || makeCephClientFactory();
  const resolvedFetchRemoteImages = fetchRemoteImages || createRemoteImages();
  const discoverCredsLoader = makeCredsLoader({ getConfig });
  // VM graphical console (SPICE): administrator sessions, one-use tickets, pinned Incus TLS.
  const spiceGateway = createSpiceGateway({ getServerStore, getUserStore, loadCreds: discoverCredsLoader });
  app.locals.spiceGateway = spiceGateway;
  const resolvedDiscoverFingerprint = discoverFingerprint || (async (apiUrl) => {
    const { cert, key } = await discoverCredsLoader();
    return fetchServerFingerprint({ apiUrl, clientCert: cert, clientKey: key });
  });
  const gitopsStore = createGitopsStore(gitopsDataPath || dataPath('gitops.json'));
  app.locals.gitopsStore = gitopsStore;
  const gitopsReconciler = createGitopsReconciler({
    getServerStore, clientFactory: resolvedClientFactory, gitopsStore, getBackupSecret: () => backupSecret,
    getOperationalStore: () => operationalStore,
  });
  app.locals.gitopsReconciler = gitopsReconciler;

  // In-memory only (see lib/confidenceCache.js) — never persisted, reset on restart.
  const confidenceCache = createConfidenceCache();

  const assistantConfigStore = createAssistantConfigStore(assistantConfigDataPath || dataPath('assistant-config.json'));
  const assistantUsageStore = createAssistantUsageStore(assistantUsageDataPath || dataPath('assistant-usage.json'));
  app.locals.assistantUsageStore = assistantUsageStore;
  const loadBalancerStore = createLoadBalancerStore(loadBalancerDataPath);
  app.locals.loadBalancerStore = loadBalancerStore;
  const doResolveAssistant = resolveAssistant || (async () => {
    const cfg = await assistantConfigStore.getConfig();
    const apiKey = cfg.credentialEnc ? decryptSecret(cfg.credentialEnc, backupSecret) : undefined;
    return createAssistant({ provider: cfg.provider, apiKey, baseUrl: cfg.baseUrl, model: cfg.model });
  });
  const alertStore = createAlertStore(alertDataPath || dataPath('alerts.json'));
  app.locals.alertStore = alertStore;
  const alertPost = (webhook, event) => {
    const authValue = webhook.secretEnc && backupSecret ? decryptSecret(webhook.secretEnc, backupSecret).token : undefined;
    return postWebhook({ url: webhook.url, flavor: webhook.flavor, authHeader: webhook.authHeader, authValue }, event);
  };
  const alertEvaluator = createAlertEvaluator({
    listServers: () => serverStore.list(),
    gather: async (server) => {
      const daemon = await updatesStore.snapshot().then((s) => s.daemon[server.id]).catch(() => undefined);
      try {
        const c = await resolvedClientFactory(server);
        return await gatherSignals(c, server, daemon);
      } catch { return { serverId: server.id, serverName: server.name, reachable: false }; }
    },
    alertStore, fetchAnvilonixStatus, getAnvilonixUrl: () => anvilonixUrl, getAnvilonixStatusToken: () => anvilonixStatusToken, gitopsStore, post: alertPost,
  });
  app.locals.alertEvaluator = alertEvaluator;

  const updatesStore = createUpdatesStore(updatesDataPath || dataPath('updates.json'));
  app.locals.updatesStore = updatesStore;
  const digestPost = (webhook, digest) => {
    const authValue = webhook.secretEnc && backupSecret ? decryptSecret(webhook.secretEnc, backupSecret).token : undefined;
    return postDigestWebhook({ url: webhook.url, flavor: webhook.flavor, authHeader: webhook.authHeader, authValue }, digest);
  };
  const digestScheduler = createDigestScheduler({
    getServerStore, clientFactory: resolvedClientFactory, getUpdatesStore: () => updatesStore, getAlertStore: () => alertStore, post: digestPost,
    fetchAnvilonixStatus, getAnvilonixUrl: () => anvilonixUrl, getAnvilonixStatusToken: () => anvilonixStatusToken,
  });
  app.locals.digestScheduler = digestScheduler;
  async function assembleDashboardSnapshot(serverId, { includeRecovery = true } = {}) {
    const server = await serverStore.get(serverId);
    if (!server) {
      const error = new Error('unknown server');
      error.statusCode = 404;
      throw error;
    }
    const [client, updates, anvilonixStatus] = await Promise.all([
      resolvedClientFactory(server),
      updatesStore.snapshot(),
      fetchAnvilonixStatus({ url: anvilonixUrl, token: anvilonixStatusToken }),
    ]);
    return buildDashboardSnapshot({
      client,
      server,
      guestUpdatesByInstance: (updates.guestUpdates || {})[serverId] || {},
      getRecoveryMetadata: (id, instance) => recoveryMetadataStore.list(id, instance),
      anvilonixStatus,
      includeRecovery,
    });
  }
  const dashboardSnapshotCache = createDashboardSnapshotCache({
    generate: (serverId) => assembleDashboardSnapshot(serverId),
  });
  app.locals.dashboardSnapshotCache = dashboardSnapshotCache;
  // Separate from dashboardSnapshotCache above: Jarvis's fleet snapshot needs only the
  // lightweight summarizeServer() rollup (confidence/instance-count/pool%), not the full
  // per-instance dashboard payload — same cache/coalescing primitive, its own TTL'd store.
  const assistantFleetCache = createDashboardSnapshotCache({
    generate: async (serverId) => {
      const server = await serverStore.get(serverId);
      if (!server) {
        const error = new Error('unknown server');
        error.statusCode = 404;
        throw error;
      }
      const [client, updates, anvilonixStatus] = await Promise.all([
        resolvedClientFactory(server),
        updatesStore.snapshot(),
        fetchAnvilonixStatus({ url: anvilonixUrl, token: anvilonixStatusToken }),
      ]);
      const anvilonixSource = matchSourceForServer(anvilonixStatus?.sources, server);
      return summarizeServer(client, server.name, (updates.guestUpdates || {})[serverId] || {}, { anvilonixStatus, anvilonixSource });
    },
  });
  const doBuildSnapshot = buildSnapshot || (() => buildFleetSnapshot({ getServerStore, getSnapshotCache: () => assistantFleetCache, getAlertStore: () => alertStore }));
  const updateScanner = createUpdateScanner({
    listServers: () => serverStore.list(),
    clientFactory: resolvedClientFactory,
    updatesStore,
    fetchLatestVersion: fetchLatestIncusVersion,
    fetchRemoteImages: resolvedFetchRemoteImages,
  });
  app.locals.updateScanner = updateScanner;

  // Liveness probe — must not depend on session/config state (used by k8s probes).
  app.get('/build-info.json', (_req, res) => res.set('Cache-Control', 'no-store').sendFile(join(__dirname, 'public/build-info.json')));
  app.get('/healthz', (_req, res) => res.json({ status: 'ok', service: 'incus-control' }));
  app.get('/readyz', async (_req, res) => {
    try {
      const cfg = await getConfig();
      const store = await operationalStore.readiness();
      if (!cfg.sessionSecret) return res.status(503).json({ status: 'not-ready', checks: { config: 'missing sessionSecret', operationalStore: store } });
      return res.json({ status: 'ready', checks: { config: 'ok', operationalStore: store } });
    } catch (err) { return res.status(503).json({ status: 'not-ready', error: err.message }); }
  });

  // Prometheus scrape target — unauthenticated like /healthz and /readyz above, since
  // Prometheus scrapes with a plain HTTP GET, not a cookie session; restrict network access
  // to this path at the ingress/firewall level if that matters in your deployment. Built
  // entirely from data already computed by the alert-evaluation cycle, the backup
  // scheduler's run history, the in-memory confidence cache, and the server registry —
  // never triggers a live call to any registered Incus server.
  app.get('/metrics', async (_req, res) => {
    try {
      const [servers, { active }, anvilonixStatus, usageSnapshot] = await Promise.all([
        serverStore.list(), alertStore.getEvaluatorInputs(),
        fetchAnvilonixStatus({ url: anvilonixUrl, token: anvilonixStatusToken }),
        assistantUsageStore.snapshot(),
      ]);
      // Anvilonix reports only the latest run per source/instance, not history — see
      // lib/prometheusMetrics.js's Phase 6 note on backupRunsRecorded's narrowed meaning.
      const backupRuns = (anvilonixStatus?.resources || []).filter((r) => r.lastRun).map((r) => ({ sourceId: r.sourceId, instance: r.instance, ...r.lastRun }));
      const backupSourceNameById = Object.fromEntries((anvilonixStatus?.sources || []).map((s) => [s.id, s.name]));
      res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.send(formatPrometheusMetrics({ servers, activeAlerts: Object.values(active || {}), backupRuns, backupSourceNameById, confidenceByServerId: confidenceCache.all(), buildInfo: { version: appVersion, nodeVersion: process.version }, jarvisUsageByProvider: usageSnapshot.byProvider }));
    } catch (err) { res.status(500).send(`# error gathering metrics: ${err.message}\n`); }
  });

  // Lightweight access log (skips the k8s liveness probe and metrics scrapes, both far
  // noisier than real traffic) — records method, path, and status.
  app.use((req, res, next) => {
    if (req.path === '/healthz' || req.path === '/metrics') return next();
    const t0 = Date.now();
    res.on('finish', () => console.log(`[req] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - t0}ms)`));
    next();
  });

  app.use(async (req, res, next) => {
    if (!app.locals._session) {
      const cfg = await getConfig();
      if (!cfg.sessionSecret) {
        return res.status(500).json({ error: 'server misconfigured: sessionSecret is not set' });
      }
      app.locals._session = cookieSession({
        name: 'icp',
        keys: [cfg.sessionSecret],
        httpOnly: true,
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
    }
    return app.locals._session(req, res, next);
  });

  // Audit every mutation (and login/logout) after the response is sent. Fire-and-forget:
  // never blocks the request, never logs request bodies (no password capture).
  app.use((req, res, next) => {
    if (!isAuditable(req.method, req.path)) return next();
    // Snapshot identity BEFORE the handler runs: /logout nulls req.session before the
    // response finishes, so a post-finish read would attribute logout to 'anonymous'.
    const pre = req.session && req.session.username ? { username: req.session.username, role: req.session.role } : null;
    res.on('finish', () => {
      const classification = classifyAudit(req.method, req.path);
      const entry = buildAuditEntry(req, res, auditActor(req), classification);
      // Only fall back to the pre-handler identity when the post-finish read couldn't
      // resolve one (e.g. /logout nulled the session) — never override a real actor,
      // so re-login as a different user isn't misattributed to the prior session.
      if (pre && entry.username === 'anonymous') { entry.username = pre.username; if (entry.role == null) entry.role = pre.role ?? null; }
      Promise.resolve(operationalStore.appendAudit(entry)).catch(() => {});
    });
    next();
  });

  app.use(authRoutes({ getUserStore }));
  app.use(setupRoutes({ initialSetup }));
  // Only this read-only route accepts the dedicated integration token.
  app.use(liveMonitoringRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
  app.use('/api', requireAuth({ getUserStore }));
  app.use(dashboardSnapshotRoutes({
    getServerStore,
    getDashboardSnapshotCache: () => dashboardSnapshotCache,
    buildInstancesSnapshot: (serverId) => assembleDashboardSnapshot(serverId, { includeRecovery: false }),
  }));
  app.use(meRoutes({ getUserStore, appVersion }));
  app.use(userRoutes({ getUserStore }));
  app.use(serverRoutes({ getServerStore }));
  app.use(clientCertificateRoutes({ getConfig }));
  app.use(templateRoutes({ getTemplateStore }));
  const invalidateDashboard = (serverId) => { dashboardSnapshotCache.invalidate(serverId); assistantFleetCache.invalidate(serverId); };
  app.use(instanceRoutes({
    maintenanceActions,
    getServerStore, clientFactory: resolvedClientFactory, getUpdatesStore: () => updatesStore, invalidateDashboard,
    fetchAnvilonixStatus, triggerAnvilonixBackup, getAnvilonixUrl: () => anvilonixUrl, getAnvilonixStatusToken: () => anvilonixStatusToken, getAnvilonixTriggerToken: () => anvilonixTriggerToken,
  }));
  app.use(instanceRenameRoutes({ getServerStore, clientFactory: resolvedClientFactory, invalidateDashboard }));
  app.use(instanceInspectionRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
  app.use(snapshotRoutes({ getServerStore, getRecoveryMetadataStore: () => recoveryMetadataStore, clientFactory: resolvedClientFactory, invalidateDashboard }));
  app.use(gitopsRoutes({ getServerStore, clientFactory: resolvedClientFactory, getGitopsStore: () => gitopsStore, getGitopsReconciler: () => gitopsReconciler, getBackupSecret: () => backupSecret }));
  app.use(alertRoutes({ getAlertStore: () => alertStore, getBackupSecret: () => backupSecret, postWebhook, getDigestScheduler: () => digestScheduler }));
  app.use(monitoringRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
  app.use(updateRoutes({ getUpdatesStore: () => updatesStore, getUpdateScanner: () => updateScanner }));
  app.use(healthRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
  app.use(topologyRoutes({ getAlertStore: () => app.locals.alertStore, operationalStore, maintenanceActions, getServerStore, clientFactory: resolvedClientFactory, getLoadBalancerStore: () => app.locals.loadBalancerStore, declarations: topologyDeclarations, readRecoveryStatus: () => fetchAnvilonixStatus({ url: anvilonixUrl, token: anvilonixStatusToken }) }));
  app.use(cephRoutes({ getServerStore, cephClientFactory: resolvedCephClientFactory }));
  app.use(spiceGateway.router);
  app.use(reviewedResourceRoutes({ getServerStore, clientFactory: resolvedClientFactory, invalidateDashboard }));
  app.use(networkBridgeRoutes({ getServerStore, clientFactory: resolvedClientFactory, invalidateDashboard }));
  app.use(resourceMgmtRoutes({ getServerStore, clientFactory: resolvedClientFactory, invalidateDashboard }));
  app.use(loadBalancerRoutes({ getServerStore, clientFactory: resolvedClientFactory, getLoadBalancerStore: () => app.locals.loadBalancerStore, invalidateDashboard }));
  app.use(imageRoutes({ getServerStore, clientFactory: resolvedClientFactory, fetchRemoteImages: resolvedFetchRemoteImages, invalidateDashboard }));
  app.use(consoleRoutes({ getServerStore, tickets: consoleTickets }));
  app.use(connectionDiagnosticRoutes({ getServerStore, clientFactory: resolvedClientFactory, tickets: consoleTickets, appVersion, consoleSessions }));
  app.use(confidenceRoutes({ getServerStore, clientFactory: resolvedClientFactory, getUpdatesStore: () => updatesStore, getConfidenceCache: () => confidenceCache, fetchAnvilonixStatus, getAnvilonixUrl: () => anvilonixUrl, getAnvilonixStatusToken: () => anvilonixStatusToken }));
  app.use(overviewRoutes({ getServerStore, clientFactory: resolvedClientFactory, getUpdatesStore: () => updatesStore, getConfidenceCache: () => confidenceCache, getAlertStore: () => alertStore, fetchAnvilonixStatus, getAnvilonixUrl: () => anvilonixUrl, getAnvilonixStatusToken: () => anvilonixStatusToken }));
  app.use(backupStatusRoutes({ getServerStore, fetchAnvilonixStatus, getAnvilonixUrl: () => anvilonixUrl, getAnvilonixStatusToken: () => anvilonixStatusToken, getAnvilonixPublicUrl: () => anvilonixPublicUrl }));
  app.use(clusterRoutes({ maintenanceActions, getServerStore, clientFactory: resolvedClientFactory, discoverFingerprint: resolvedDiscoverFingerprint, getUpdatesStore: () => updatesStore }));
  app.use(operationsRoutes({ getOperationalStore: () => operationalStore }));
  app.use(assistantRoutes({ triggerAnvilonixBackup, getAnvilonixTriggerToken: () => anvilonixTriggerToken, resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot, getServerStore, clientFactory: resolvedClientFactory, getPendingActionTickets: () => pendingActionTickets, fetchRemoteImages: resolvedFetchRemoteImages, getUpdatesStore: () => updatesStore, fetchAnvilonixStatus, getAnvilonixUrl: () => anvilonixUrl, getAnvilonixStatusToken: () => anvilonixStatusToken, getAssistantConfigStore: () => assistantConfigStore, getConfidenceCache: () => confidenceCache, getAlertStore: () => alertStore, getAssistantUsageStore: () => assistantUsageStore }));
  app.use(assistantConfigRoutes({ getAssistantConfigStore: () => assistantConfigStore, getBackupSecret: () => backupSecret, getAssistantUsageStore: () => assistantUsageStore }));

  if (uiMode === 'enabled') {
    // Force browsers to revalidate the SPA shell/assets so a new deploy is never served stale
    // (ETag/Last-Modified still yield cheap 304s when unchanged).
    app.use(express.static(join(__dirname, 'public'), {
      setHeaders: (res, filePath) => {
        if (/\.(?:html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
      },
    }));
    // lib/ for the UI's client-side ES module imports (e.g. loadBalancerTemplates).
    app.use('/lib', express.static(join(__dirname, 'lib'), {
      setHeaders: (res, filePath) => {
        if (/\.js$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
      },
      index: false,
    }));
  } else {
    app.get(['/', '/index.html'], (_req, res) => res.set('Cache-Control', 'no-store').type('html').send(backendPage(dashboardLink)));
  }

  app.use((err, _req, res, _next) => {
    const code = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    // Log genuine internal faults; upstream (Incus) errors are expected and carry a safe message.

    if (code >= 500 && !err.expose) console.error(err);
    res.status(code).json({ error: (code < 500 || err.expose) ? err.message : 'internal server error', ...(err.maintenanceRunId ? { maintenanceRunId: err.maintenanceRunId } : {}), ...(err.actionPartial ? { actionPartial: true } : {}) });
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const configPath = process.env.CONFIG_PATH || 'config.json';
  const usersPath = process.env.USERS_PATH || dataPath('users.json');
  const serversPath = process.env.SERVERS_PATH || dataPath('servers.json');
  const app = createApp({ configPath, usersPath, serversPath });
  const cfg = await loadConfig(configPath);
  if (!cfg.sessionSecret) {
    console.error('Refusing to start: sessionSecret is not set. Run `npm run init` or set it in config.json.');
    process.exit(1);
  }
  await app.locals.initialSetup.start();
  const server = http.createServer(app);
  app.locals.spiceGateway.attach(server);
  attachConsole(server, {
    tickets: app.locals.consoleTickets,
    consoleSessions: app.locals.consoleSessions,
    getServerStore: () => app.locals.serverStore,
    loadCreds: makeCredsLoader({ getConfig: app.locals.getConfig }),
  });
  attachLogFollow(server, {
    tickets: app.locals.consoleTickets,
    getServerStore: () => app.locals.serverStore,
    loadCreds: makeCredsLoader({ getConfig: app.locals.getConfig }),
  });
  server.listen(cfg.port, cfg.host, () =>
    console.log(`incus-control on ${cfg.host}:${cfg.port}`));
  // Start the background workers only in the running server (never under test).
  app.locals.alertEvaluator.start();
  app.locals.updateScanner.start();
  app.locals.digestScheduler.start();
  app.locals.gitopsReconciler.start();
}
