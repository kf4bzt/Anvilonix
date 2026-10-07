import { appState } from './state.js';
import { $, api, storageGet, storageSet } from './core.js';
import { confidenceByInstance, dashboardState, recommendationStates, recoveryHealthByInstance, selectedInstances } from './state.js';
import { logEvent, releaseFinishedPending, setDashboardLoading } from './feedback.js';
import { renderConfidence, renderDrawerConfidence, renderOpsStrip } from './alerts.js';
import { renderInstances, renderWorkloadCenterInsights } from './instances.js';
import { closeInstanceDrawer, recoveryConfidence, recoveryHealth, renderDrawerMetrics } from './drawer.js';
import { closeRowMenu } from './actions.js';
import { dashboardPoller, recordCpuSample, recordHealthSample, refreshForServerChange, renderResourceUsage, renderStatus, renderTodaysFocus, resetMetrics, startAlertPolling } from './widgets.js';
import { renderGlobalRecoveryRows, renderGlobalRecoverySummary, renderRecoveryRecommendations } from './recovery.js';
import { applySavedColumns } from './nav.js';

export async function boot() {
  try {
    const me = await api('GET', '/api/me');
    await showApp(me);
  } catch {
    $('#login').classList.remove('hidden');
  }
}

export function applyTheme(theme) {
  const selected = theme === 'standard' ? 'standard' : 'neon';
  document.body.dataset.theme = selected;
  storageSet('incus-control-theme', selected);
  const button = $('#theme-toggle');
  if (button) { button.textContent = selected === 'neon' ? 'Neon' : 'Standard'; button.setAttribute('aria-pressed', String(selected === 'neon')); }
}

export async function loadRecommendationStates() {
  recommendationStates.clear();
  if (!appState.currentServer) return;
  try { const states = await api('GET', `/api/operations/recommendations?serverId=${encodeURIComponent(appState.currentServer)}`); Object.entries(states).forEach(([key, value]) => recommendationStates.set(key, value)); } catch (err) { console.warn('Unable to load recommendation states', err); }
}

async function showApp(me) {
  applyTheme(storageGet('incus-control-theme') || 'standard');
  applySavedColumns();
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  document.body.dataset.role = me.role;
  $('#whoami').textContent = `${me.username} (${me.role})`;
  $('#topbar-whoami').textContent = `${me.username} (${me.role})`;
  $('#topbar-avatar').textContent = (me.username || '?').slice(0, 1).toUpperCase();
  if ($('#app-version')) $('#app-version').textContent = me.version || '';
  logEvent(`User ${me.username} logged in`, 'info');
  await loadServers();
  await loadRecommendationStates();
  try { ({ enabled: appState.assistantEnabled } = await api('GET', '/api/assistant/status')); } catch { appState.assistantEnabled = false; }
  $('#jarvis-launcher').classList.toggle('hidden', !appState.assistantEnabled);
  $('#nav-jarvis')?.classList.toggle('hidden', !appState.assistantEnabled);
  $('#c-suggest')?.classList.toggle('hidden', !appState.assistantEnabled);
  startAlertPolling();
  dashboardPoller.start({ force: true });
}

export async function loadServers(selectId) {
  // GET /api/servers is available to any authenticated user (management is admin-only).
  try { appState.servers = await api('GET', '/api/servers'); }
  catch { appState.servers = []; }
  const sel = $('#server-select');
  sel.innerHTML = '';
  for (const s of appState.servers) {
    const o = document.createElement('option');
    o.value = s.id; o.textContent = s.name;
    sel.append(o);
  }
  // Keep the requested selection if it still exists, else the previous one, else the first.
  const previousServer = appState.currentServer;
  const pick = [selectId, appState.currentServer].find((id) => appState.servers.some((s) => s.id === id)) || appState.servers[0]?.id || null;
  if (pick) sel.value = pick;
  if (pick !== previousServer) {
    switchDashboardServer(pick);
    refreshForServerChange();
  } else {
    appState.currentServer = pick;
  }
}

// --- Dashboard-wide data (one coherent server snapshot) -------------------
function applyDashboardState(state) {
  appState.dashboardGeneratedAt = state.generatedAt;
  appState.dashboardSnapshotError = state.error;
  appState.currentInstances = state.instances;
  appState.dashboardHealth = state.health;
  appState.dashboardResourcesCount = {
    networks: state.resources.networks,
    pools: state.resources.pools,
  };
  appState.localImagesCount = state.resources.localImages;
  appState.confidenceData = state.confidence;
  confidenceByInstance.clear();
  for (const item of (appState.confidenceData.workloads || [])) confidenceByInstance.set(item.name, item.confidence);

  appState.globalRecoveryRows = appState.currentInstances.map((instance) => {
    const recovery = state.recovery[instance.name] || {};
    const snapshots = Array.isArray(recovery.snapshots) ? recovery.snapshots : [];
    const schedule = recovery.schedule || {};
    return { instance, snapshots, schedule, health: recoveryHealth(snapshots, schedule), confidence: recoveryConfidence(snapshots, schedule) };
  });
  recoveryHealthByInstance.clear();
  appState.globalRecoveryRows.forEach((row) => recoveryHealthByInstance.set(row.instance.name, row.health));
}

export function switchDashboardServer(serverId) {
  appState.currentServer = serverId;
  applyDashboardState(dashboardState.selectServer(serverId));
  resetMetrics();
  appState.resourcesData = { networks: [], pools: [], profiles: [] };
  recommendationStates.clear();
  selectedInstances.clear();
  closeRowMenu();
  if (appState.selectedInstance) closeInstanceDrawer();
  appState.serverOnline = false;
  renderDashboardSnapshot();
}

function finishDashboardRefresh() {
  setDashboardLoading(false);
  const refresh = $('#refresh-instances');
  if (refresh) { refresh.disabled = false; refresh.classList.remove('is-loading'); }
}

function renderDashboardSnapshot() {
  releaseFinishedPending();
  renderOpsStrip();
  renderConfidence();
  renderInstances();
  renderResourceUsage();
  renderStatus();
  renderGlobalRecoverySummary();
  renderRecoveryRecommendations();
  renderGlobalRecoveryRows();
  renderTodaysFocus();
  if (document.querySelector('.workspace main')?.classList.contains('workload-mode')) renderWorkloadCenterInsights();
  if (appState.selectedInstance) {
    const fresh = appState.currentInstances.find((instance) => instance.name === appState.selectedInstance.name);
    if (fresh) appState.selectedInstance = fresh;
    renderDrawerConfidence(appState.selectedInstance);
    renderDrawerMetrics();
  }
  if (appState.dashboardSnapshotError && appState.currentInstances.length === 0) {
    $('.instances-table-wrap')?.classList.add('hidden');
    $('#instances-cards')?.classList.add('hidden');
    $('#empty').textContent = `Error: ${appState.dashboardSnapshotError.message}`;
    $('#empty').classList.remove('hidden');
  }
  finishDashboardRefresh();
}

export async function loadDashboardSnapshot({ force = false, signal } = {}) {
  const request = dashboardState.beginRequest();
  const requestedServer = request.serverId;
  if (!requestedServer) return null;
  if (!appState.currentInstances.length) setDashboardLoading(true);
  const refresh = $('#refresh-instances');
  if (refresh) { refresh.disabled = true; refresh.classList.add('is-loading'); }

  let snapshot;
  let failure = null;
  try {
    // Paint names, status, and addresses before the per-instance recovery reads.
    const wantFastPaint = force || appState.currentInstances.length === 0;
    if (wantFastPaint) {
      try {
        const liteQuery = force ? '?scope=instances&refresh=1' : '?scope=instances';
        const lite = await api('GET', `/api/servers/${requestedServer}/dashboard-snapshot${liteQuery}`, undefined, { signal });
        if (dashboardState.applySnapshot(request, lite)) {
          applyDashboardState(dashboardState.current());
          appState.serverOnline = true;
          recordCpuSample(appState.currentInstances, { render: false });
          renderDashboardSnapshot();
        }
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    const suffix = force ? '?refresh=1' : '';
    snapshot = await api('GET', `/api/servers/${requestedServer}/dashboard-snapshot${suffix}`, undefined, { signal });
    if (!dashboardState.applySnapshot(request, snapshot)) { finishDashboardRefresh(); return snapshot.generatedAt; }
    applyDashboardState(dashboardState.current());
    appState.serverOnline = true;
    recordCpuSample(appState.currentInstances, { render: false });
    recordHealthSample(appState.dashboardHealth);
    const generatedTime = new Date(appState.dashboardGeneratedAt);
    $('#last-refreshed').textContent = Number.isFinite(generatedTime.getTime())
      ? `Updated ${generatedTime.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      : 'Updated just now';
  } catch (error) {
    if (signal?.aborted || !dashboardState.applyFailure(request, error)) { finishDashboardRefresh(); return null; }
    applyDashboardState(dashboardState.current());
    appState.serverOnline = false;
    failure = error;
  }

  renderDashboardSnapshot();
  if (failure) throw failure;
  return snapshot.generatedAt;
}
