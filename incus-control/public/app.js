import { chooseBackupDestination } from './backupDestination.js';
import { requestJarvisAccountSetup } from './jarvisAccountSetup.js';
import { cloudInitPreset } from './cloudInitPresets.js';
import { createImagePicker } from './createImagePicker.js';
import { cephMigrationBlock } from './cephMigrationBlock.js';
import { createDashboardPoller } from '/dashboardPoller.js';
import { createDashboardState } from '/dashboardState.js';
const $ = (s) => document.querySelector(s);
const api = async (method, path, body, { signal } = {}) => {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok && json.actionPartial) { const error = new Error(json.error); error.actionPartial = true; throw error; }
  if (!res.ok && json.proposalRetained) { const error = new Error(json.error); error.proposalRetained = true; throw error; }
  if (!res.ok) throw new Error(json.error || `Request failed (HTTP ${res.status}). The server or proxy returned no JSON error details. Check the request in browser Network tools.`);
  return json;
};

// localStorage can throw (private browsing, storage-access-blocked embeds, restrictive
// permissions policies) — a throw at module top-level would halt every subsequent line
// of this file from ever running, so every access goes through these.
const storageGet = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const storageSet = (key, value) => { try { localStorage.setItem(key, value); } catch { /* best-effort */ } };

// In-app replacements for window.confirm/alert: native blocking dialogs are
// suppressed in some embedded/automated browser contexts (e.g. preview panes),
// which silently no-ops every destructive action gated behind confirm(). These
// use <dialog>.showModal(), which is not a blocking call and works everywhere.
function confirmDialog(message, { title = 'Confirm', okLabel = 'Confirm', danger = true } = {}) {
  const dlg = $('#confirm-dialog');
  $('#confirm-dialog-title').textContent = title;
  $('#confirm-dialog-message').textContent = message;
  const okBtn = $('#confirm-dialog-ok');
  okBtn.textContent = okLabel;
  okBtn.classList.toggle('danger', danger);
  okBtn.classList.toggle('primary', !danger);
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
  });
}
$('#confirm-dialog-ok').addEventListener('click', () => $('#confirm-dialog').close('ok'));
$('#confirm-dialog-cancel').addEventListener('click', () => $('#confirm-dialog').close('cancel'));

function alertDialog(message, { title = 'Notice' } = {}) {
  const dlg = $('#alert-dialog');
  $('#alert-dialog-title').textContent = title;
  $('#alert-dialog-message').textContent = message;
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(), { once: true });
  });
}
$('#alert-dialog-ok').addEventListener('click', () => $('#alert-dialog').close());

function promptDialog(message, { title = 'Enter a value', type = 'text', value = '' } = {}) {
  const dlg = $('#prompt-dialog');
  $('#prompt-dialog-title').textContent = message || title;
  const input = $('#prompt-dialog-input');
  input.type = type;
  input.value = value;
  dlg.showModal();
  input.focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? input.value : null), { once: true });
  });
}
$('#prompt-dialog-cancel').addEventListener('click', () => $('#prompt-dialog').close('cancel'));

let servers = [];
let currentServer = null;
let currentInstances = [];
let dashboardGeneratedAt = null;
let dashboardSnapshotError = null;
const dashboardState = createDashboardState();
let imageFreshnessCache = {}; // `${serverId}:${instanceName}` -> {currentSerial, latestSerial, outdated}, populated by loadUpdatesCenter
let lastAuditRows = []; // most recently fetched audit rows, indexed for the Explain click handler in refreshAudit
let lastGitopsAuditRows = []; // same idea, scoped to the GitOps Center's per-server audit tab
let lastDaemonEntries = []; // [serverId, {version, outdated, mismatched}] pairs from the latest loadUpdatesCenter fetch
let lastImageRows = [];
let lastGuestUpdateRows = [];
const selectedInstances = new Set();
let attentionOnly = false;
function updateBulkBar() {
  const bar = $('#bulk-bar'); if (!bar) return;
  const n = selectedInstances.size;
  bar.classList.toggle('hidden', n === 0);
  const count = $('#bulk-count'); if (count) count.textContent = `${n} selected`;
}

function summarizeBulkResults(results) {
  const ok = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  let message = `${ok} succeeded`;
  if (failed.length) message += ` · ${failed.length} failed: ${failed.map((r) => r.name).join(', ')}`;
  return { ok, failed: failed.length, message };
}

async function applyBulk(action, names) {
  const bulkName = `bulk-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  const results = new Array(names.length);
  let cursor = 0;
  const statusAction = action === 'start' || action === 'stop' || action === 'restart';
  const runOne = async () => {
    while (cursor < names.length) {
      const index = cursor;
      cursor += 1;
      const name = names[index];
      if (statusAction) markInstancePending(name, action);
      try {
        if (action === 'delete') await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}`);
        else if (action === 'snapshot') await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/snapshots`, { name: bulkName });
        else await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/action`, { action });
        results[index] = { name, ok: true };
      } catch (e) {
        results[index] = { name, ok: false, error: e.message };
        logEvent(`Bulk ${action} failed for ${name}: ${e.message}`, 'error');
        clearInstancePending(name);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, names.length) }, () => runOne()));
  const summary = summarizeBulkResults(results);
  toast(summary.message, summary.failed ? 'error' : 'success', 'Bulk action');
  logEvent(`Bulk ${action}: ${summary.message}`, summary.failed ? 'error' : 'success');
  selectedInstances.clear();
  const selectAll = $('#select-all-instances'); if (selectAll) selectAll.checked = false;
  await dashboardPoller.poke({ force: true });
  updateBulkBar();
}

function openBulkConfirm(action, names) {
  const verb = action === 'delete' ? 'Delete' : action === 'stop' ? 'Stop' : 'Restart';
  $('#bulk-confirm-title').textContent = `${verb} ${names.length} instance${names.length === 1 ? '' : 's'}?`;
  $('#bulk-confirm-msg').textContent = action === 'delete' ? 'This is irreversible.' : '';
  const list = $('#bulk-confirm-list'); list.innerHTML = '';
  names.forEach((n) => { const li = document.createElement('li'); li.textContent = n; list.append(li); });
  const needsType = action === 'delete';
  $('#bulk-confirm-type-row').classList.toggle('hidden', !needsType);
  $('#bulk-confirm-count').textContent = String(names.length);
  const input = $('#bulk-confirm-input'); const go = $('#bulk-confirm-go');
  input.value = ''; go.textContent = verb; go.disabled = needsType;
  input.oninput = () => { go.disabled = input.value.trim() !== String(names.length); };
  go.onclick = () => { $('#bulk-confirm-dialog').close(); applyBulk(action, names); };
  $('#bulk-confirm-cancel').onclick = () => $('#bulk-confirm-dialog').close();
  $('#bulk-confirm-dialog').showModal();
}

function runBulk(action) {
  const names = [...selectedInstances];
  if (!names.length) return;
  if (action === 'start' || action === 'snapshot') applyBulk(action, names);
  // "move" opens the target-member picker dialog directly — that dialog (with its
  // instance list, Ceph-health gate, and Cancel/Migrate buttons) already IS the
  // confirmation step, so it doesn't go through the generic typed-confirm dialog the way
  // stop/restart/delete do.
  else if (action === 'move') openMove(names);
  else openBulkConfirm(action, names);
}
let serverOnline = false;
let categoryFilter = 'all';
let imagesCache = { remote: [], local: [] };
let imageCatalogSource = 'remote';
let imageCatalogWorkload = 'container';
let selectedImage = null; // { kind:'remote', alias, server, type } | { kind:'local', fingerprint, type }
let createNameWasEdited = false;
let createTemplates = []; // fetched when the New Instance dialog opens, for #c-template's change handler
let selectedInstance = null;
let selectedDrawerTab = 'overview';
const drawerCpuHistory = new Map();
let drawerLogText = '';
let drawerLogSourcesLoadedFor = null;
let drawerLogsWs = null;
let drawerLogsConnecting = false;
let drawerSnapshotsLoadedFor = null;
const recoveryHealthByInstance = new Map();
let confidenceData = { infrastructure: null, workloads: [] };
const confidenceByInstance = new Map();
const recommendationStates = new Map();
let assistantEnabled = false;

function toast(message, kind = 'info', title) {
  const region = $('#toast-region');
  if (!region) return;
  const item = document.createElement('div'); item.className = `toast ${kind}`;
  const icon = document.createElement('span'); icon.className = 'toast-icon'; icon.textContent = kind === 'success' ? '✓' : kind === 'error' ? '!' : 'i';
  const copy = document.createElement('div');
  const heading = document.createElement('strong'); heading.textContent = title || (kind === 'error' ? 'Action failed' : kind === 'success' ? 'Complete' : 'Notice');
  const text = document.createElement('span'); text.textContent = message;
  copy.append(heading, text); item.append(icon, copy); region.append(item);
  setTimeout(() => item.remove(), 4200);
}

// --- Recent Events (session-local activity feed) -------------------------
let eventsLog = [];
function logEvent(text, kind = 'info') {
  eventsLog.unshift({ text, kind, ts: Date.now() });
  if (eventsLog.length > 20) eventsLog.length = 20;
  renderEvents();
  if (selectedInstance) renderDrawerActivity();
  if (document.querySelector('.workspace main')?.classList.contains('workload-mode')) renderWorkloadCenterInsights();
}
function renderEvents() {
  const list = $('#events-list');
  if (!list) return;
  list.innerHTML = '';
  if (!eventsLog.length) {
    const li = document.createElement('li'); li.className = 'events-empty'; li.textContent = 'No recent activity yet.';
    list.append(li); return;
  }
  for (const e of eventsLog) {
    const li = document.createElement('li'); li.className = 'event-item';
    const icon = document.createElement('span'); icon.className = `event-icon ${e.kind}`;
    icon.textContent = e.kind === 'error' ? '!' : e.kind === 'success' ? '✓' : '•';
    const body = document.createElement('div');
    const txt = document.createElement('span'); txt.className = 'event-text'; txt.textContent = e.text;
    const time = document.createElement('span'); time.className = 'event-time';
    time.textContent = new Date(e.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    body.append(txt, time);
    li.append(icon, body);
    list.append(li);
  }
}

function setDashboardLoading(loading) {
  $('#dashboard-loading')?.classList.toggle('hidden', !loading);
  if (loading) $('.instances-table-wrap')?.classList.add('hidden');
}

function setInstanceBusy(name, busy = true) {
  const row = [...document.querySelectorAll('#instances-tbody tr')].find((el) => el.dataset.instanceName === name);
  row?.classList.toggle('is-busy', busy);
}

const pendingInstanceActions = new Map();
function pendingLabel(action) {
  if (action === 'start') return 'Starting…';
  if (action === 'stop') return 'Stopping…';
  if (action === 'restart') return 'Restarting…';
  return 'Working…';
}
function instanceRowByName(name) {
  return [...document.querySelectorAll('#instances-tbody tr')].find((el) => el.dataset.instanceName === name);
}
function markInstancePending(name, action) {
  pendingInstanceActions.set(name, action);
  setInstanceBusy(name, true);
  const inst = currentInstances.find((item) => item.name === name) || { name, status: '' };
  const pill = instanceRowByName(name)?.children[3]?.firstElementChild;
  if (pill) applyStatusPill(pill, inst);
}
function clearInstancePending(name) {
  pendingInstanceActions.delete(name);
  setInstanceBusy(name, false);
  const inst = currentInstances.find((item) => item.name === name);
  const pill = instanceRowByName(name)?.children[3]?.firstElementChild;
  if (inst && pill) applyStatusPill(pill, inst);
}
function releaseFinishedPending() {
  for (const [name, action] of pendingInstanceActions) {
    if (action !== 'start' && action !== 'stop' && action !== 'restart') continue;
    const inst = currentInstances.find((item) => item.name === name);
    if (!inst) continue;
    const settled = action === 'stop' ? inst.status !== 'Running' : inst.status === 'Running';
    if (!settled) continue;
    pendingInstanceActions.delete(name);
    setInstanceBusy(name, false);
  }
}

async function boot() {
  try {
    const me = await api('GET', '/api/me');
    await showApp(me);
  } catch {
    $('#login').classList.remove('hidden');
  }
}

function applyTheme(theme) {
  const selected = theme === 'standard' ? 'standard' : 'neon';
  document.body.dataset.theme = selected;
  storageSet('incus-control-theme', selected);
  const button = $('#theme-toggle');
  if (button) { button.textContent = selected === 'neon' ? 'Neon' : 'Standard'; button.setAttribute('aria-pressed', String(selected === 'neon')); }
}

async function loadRecommendationStates() {
  recommendationStates.clear();
  if (!currentServer) return;
  try { const states = await api('GET', `/api/operations/recommendations?serverId=${encodeURIComponent(currentServer)}`); Object.entries(states).forEach(([key, value]) => recommendationStates.set(key, value)); } catch (err) { console.warn('Unable to load recommendation states', err); }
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
  try { ({ enabled: assistantEnabled } = await api('GET', '/api/assistant/status')); } catch { assistantEnabled = false; }
  $('#jarvis-launcher').classList.toggle('hidden', !assistantEnabled);
  $('#nav-jarvis')?.classList.toggle('hidden', !assistantEnabled);
  $('#c-suggest')?.classList.toggle('hidden', !assistantEnabled);
  startAlertPolling();
  dashboardPoller.start({ force: true });
}

async function loadServers(selectId) {
  // GET /api/servers is available to any authenticated user (management is admin-only).
  try { servers = await api('GET', '/api/servers'); }
  catch { servers = []; }
  const sel = $('#server-select');
  sel.innerHTML = '';
  for (const s of servers) {
    const o = document.createElement('option');
    o.value = s.id; o.textContent = s.name;
    sel.append(o);
  }
  // Keep the requested selection if it still exists, else the previous one, else the first.
  const previousServer = currentServer;
  const pick = [selectId, currentServer].find((id) => servers.some((s) => s.id === id)) || servers[0]?.id || null;
  if (pick) sel.value = pick;
  if (pick !== previousServer) {
    switchDashboardServer(pick);
    refreshForServerChange();
  } else {
    currentServer = pick;
  }
}

// --- Dashboard-wide data (one coherent server snapshot) -------------------
function applyDashboardState(state) {
  dashboardGeneratedAt = state.generatedAt;
  dashboardSnapshotError = state.error;
  currentInstances = state.instances;
  dashboardHealth = state.health;
  dashboardResourcesCount = {
    networks: state.resources.networks,
    pools: state.resources.pools,
  };
  localImagesCount = state.resources.localImages;
  confidenceData = state.confidence;
  confidenceByInstance.clear();
  for (const item of (confidenceData.workloads || [])) confidenceByInstance.set(item.name, item.confidence);

  globalRecoveryRows = currentInstances.map((instance) => {
    const recovery = state.recovery[instance.name] || {};
    const snapshots = Array.isArray(recovery.snapshots) ? recovery.snapshots : [];
    const schedule = recovery.schedule || {};
    return { instance, snapshots, schedule, health: recoveryHealth(snapshots, schedule), confidence: recoveryConfidence(snapshots, schedule) };
  });
  recoveryHealthByInstance.clear();
  globalRecoveryRows.forEach((row) => recoveryHealthByInstance.set(row.instance.name, row.health));
}

function switchDashboardServer(serverId) {
  currentServer = serverId;
  applyDashboardState(dashboardState.selectServer(serverId));
  resetMetrics();
  resourcesData = { networks: [], pools: [], profiles: [] };
  recommendationStates.clear();
  selectedInstances.clear();
  closeRowMenu();
  if (selectedInstance) closeInstanceDrawer();
  serverOnline = false;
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
  if (selectedInstance) {
    const fresh = currentInstances.find((instance) => instance.name === selectedInstance.name);
    if (fresh) selectedInstance = fresh;
    renderDrawerConfidence(selectedInstance);
    renderDrawerMetrics();
  }
  if (dashboardSnapshotError && currentInstances.length === 0) {
    $('.instances-table-wrap')?.classList.add('hidden');
    $('#instances-cards')?.classList.add('hidden');
    $('#empty').textContent = `Error: ${dashboardSnapshotError.message}`;
    $('#empty').classList.remove('hidden');
  }
  finishDashboardRefresh();
}

async function loadDashboardSnapshot({ force = false, signal } = {}) {
  const request = dashboardState.beginRequest();
  const requestedServer = request.serverId;
  if (!requestedServer) return null;
  if (!currentInstances.length) setDashboardLoading(true);
  const refresh = $('#refresh-instances');
  if (refresh) { refresh.disabled = true; refresh.classList.add('is-loading'); }

  let snapshot;
  let failure = null;
  try {
    // Paint names, status, and addresses before the per-instance recovery reads.
    const wantFastPaint = force || currentInstances.length === 0;
    if (wantFastPaint) {
      try {
        const liteQuery = force ? '?scope=instances&refresh=1' : '?scope=instances';
        const lite = await api('GET', `/api/servers/${requestedServer}/dashboard-snapshot${liteQuery}`, undefined, { signal });
        if (dashboardState.applySnapshot(request, lite)) {
          applyDashboardState(dashboardState.current());
          serverOnline = true;
          recordCpuSample(currentInstances, { render: false });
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
    serverOnline = true;
    recordCpuSample(currentInstances, { render: false });
    recordHealthSample(dashboardHealth);
    const generatedTime = new Date(dashboardGeneratedAt);
    $('#last-refreshed').textContent = Number.isFinite(generatedTime.getTime())
      ? `Updated ${generatedTime.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      : 'Updated just now';
  } catch (error) {
    if (signal?.aborted || !dashboardState.applyFailure(request, error)) { finishDashboardRefresh(); return null; }
    applyDashboardState(dashboardState.current());
    serverOnline = false;
    failure = error;
  }

  renderDashboardSnapshot();
  if (failure) throw failure;
  return snapshot.generatedAt;
}

let alertsByKey = new Map(); // key -> alert object, refreshed by loadAlerts, used by the Explain click handler below

async function loadAlerts() {
  try {
    const { active, history } = await api('GET', '/api/alerts');
    alertsByKey = new Map([...active, ...history].map((a) => [a.key, a]));
    const badge = $('#alerts-badge');
    if (badge) { badge.textContent = String(active.length); badge.classList.toggle('hidden', active.length === 0); }
    const renderRow = (a) => `<div class="snap-row alert-${escapeHtml(a.severity)}"><div><strong>${escapeHtml(a.title)}</strong><small class="muted"> ${escapeHtml(a.message)}</small></div>${a.state !== 'resolved' ? `${['operator', 'admin'].includes(document.body.dataset.role) ? `<button class="ghost compact" data-ack="${escapeHtml(a.key)}" type="button">Ack</button>` : ''}${assistantEnabled ? `<button class="ghost compact" data-explain-alert="${escapeHtml(a.key)}" type="button">Explain</button><button class="ghost compact" data-fix-alert="${escapeHtml(a.key)}" type="button">Suggest a fix</button>` : ''}` : ''}</div>`;
    const act = $('#alerts-active'); if (act) act.innerHTML = active.length ? active.map(renderRow).join('') : '<p class="events-empty">No active alerts.</p>';
    const his = $('#alerts-history'); if (his) his.innerHTML = history.length ? history.slice(0, 30).map(renderRow).join('') : '<p class="events-empty">—</p>';
    act?.querySelectorAll('[data-ack]').forEach((b) => b.addEventListener('click', () => ackAlert(b.dataset.ack)));
    act?.querySelectorAll('[data-explain-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = alertsByKey.get(b.dataset.explainAlert);
      if (alert) openExplainDialog(formatAlertForExplain(alert), 'alert', alert.title);
    }));
    his?.querySelectorAll('[data-ack]').forEach((b) => b.addEventListener('click', () => ackAlert(b.dataset.ack)));
    his?.querySelectorAll('[data-explain-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = alertsByKey.get(b.dataset.explainAlert);
      if (alert) openExplainDialog(formatAlertForExplain(alert), 'alert', alert.title);
    }));
    act?.querySelectorAll('[data-fix-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = alertsByKey.get(b.dataset.fixAlert);
      if (alert) askJarvisAbout(`Suggest a fix for this alert:\n${formatAlertForExplain(alert)}`);
    }));
    his?.querySelectorAll('[data-fix-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = alertsByKey.get(b.dataset.fixAlert);
      if (alert) askJarvisAbout(`Suggest a fix for this alert:\n${formatAlertForExplain(alert)}`);
    }));
    $('#alerts-explain-note')?.classList.toggle('hidden', !assistantEnabled);
    renderOpsStrip();
  } catch { /* feed unavailable; leave badge as-is */ }
}

function formatAlertForExplain(a) {
  return `Alert: ${a.title}\nSeverity: ${a.severity}\nMessage: ${a.message}`;
}

function openAlerts() { $('#alerts-dialog').showModal(); loadAlerts(); }

async function ackAlert(key) {
  try { await api('POST', `/api/alerts/${encodeURIComponent(key)}/ack`); await loadAlerts(); }
  catch (e) { toast(e.message, 'error'); }
}

async function openAlertConfig() {
  $('#alert-config-dialog').showModal();
  try {
    const { config, digestState } = await api('GET', '/api/alert-config');
    const r = config.rules || {};
    $('#ac-rule-unreachable').checked = r.serverUnreachable?.enabled !== false;
    $('#ac-rule-storage').checked = r.storagePressure?.enabled !== false;
    $('#ac-storage-threshold').value = r.storagePressure?.thresholdPct ?? 85;
    $('#ac-rule-member').checked = r.memberDown?.enabled !== false;
    $('#ac-rule-member-memory').checked = r.memberMemoryPressure?.enabled !== false;
    $('#ac-member-memory-threshold').value = r.memberMemoryPressure?.thresholdPct ?? 85;
    $('#ac-rule-member-storage').checked = r.memberStoragePressure?.enabled !== false;
    $('#ac-member-storage-threshold').value = r.memberStoragePressure?.thresholdPct ?? 85;
    $('#ac-rule-instance').checked = r.instanceDown?.enabled !== false;
    $('#ac-rule-instance-disk').checked = r.instanceDiskPressure?.enabled !== false;
    $('#ac-instance-disk-threshold').value = r.instanceDiskPressure?.thresholdPct ?? 85;
    $('#ac-rule-backup').checked = r.backupFailed?.enabled !== false;
    $('#ac-webhook-url').value = config.webhook?.url || '';
    if (config.webhook?.flavor) $('#ac-webhook-flavor').value = config.webhook.flavor;
    $('#ac-webhook-authheader').value = config.webhook?.authHeader || '';
    $('#ac-digest-enabled').checked = !!config.digest?.enabled;
    $('#ac-digest-interval').value = config.digest?.intervalHours ?? 24;
    renderDigestStatus(digestState);
  } catch (e) { toast(e.message, 'error'); }
}

function renderDigestStatus(digestState) {
  const el = $('#ac-digest-status');
  if (!el) return;
  if (!digestState?.lastRunAt) { el.textContent = 'Never sent'; return; }
  el.textContent = digestState.lastOk
    ? `Last sent ${relativeRecoveryTime(digestState.lastRunAt)}`
    : `Last attempt failed (${relativeRecoveryTime(digestState.lastRunAt)}): ${digestState.lastError || 'unknown error'}`;
}

async function saveAlertConfig() {
  const rules = {
    serverUnreachable: { enabled: $('#ac-rule-unreachable').checked },
    storagePressure: { enabled: $('#ac-rule-storage').checked, thresholdPct: Number($('#ac-storage-threshold').value) || 85 },
    memberDown: { enabled: $('#ac-rule-member').checked },
    memberMemoryPressure: { enabled: $('#ac-rule-member-memory').checked, thresholdPct: Number($('#ac-member-memory-threshold').value) || 85 },
    memberStoragePressure: { enabled: $('#ac-rule-member-storage').checked, thresholdPct: Number($('#ac-member-storage-threshold').value) || 85 },
    instanceDown: { enabled: $('#ac-rule-instance').checked },
    instanceDiskPressure: { enabled: $('#ac-rule-instance-disk').checked, thresholdPct: Number($('#ac-instance-disk-threshold').value) || 85 },
    backupFailed: { enabled: $('#ac-rule-backup').checked },
  };
  const url = $('#ac-webhook-url').value.trim();
  const webhook = url ? { url, flavor: $('#ac-webhook-flavor').value, authHeader: $('#ac-webhook-authheader').value.trim() } : null;
  if (webhook && $('#ac-webhook-token').value) webhook.secret = { token: $('#ac-webhook-token').value };
  const digest = { enabled: $('#ac-digest-enabled').checked, intervalHours: Number($('#ac-digest-interval').value) || 24 };
  try { await api('PUT', '/api/alert-config', { rules, webhook, digest }); toast('Alert config saved', 'success'); $('#ac-webhook-token').value = ''; }
  catch (e) { toast(e.message, 'error'); }
}

async function testAlertWebhook() {
  try { await api('POST', '/api/alert-config/test'); toast('Test sent', 'success'); }
  catch (e) { toast(`Test failed: ${e.message}`, 'error'); }
}

async function sendDigestNow() {
  try { const { digestState } = await api('POST', '/api/alert-config/digest/send-now'); toast('Digest sent', 'success'); renderDigestStatus(digestState); }
  catch (e) { toast(`Digest failed: ${e.message}`, 'error'); }
}

function renderOpsStrip() {
  const env = $('#strip-environment');
  if (!env) return;
  const server = servers.find((item) => item.id === currentServer);
  env.textContent = server?.name || 'No environment';
  const score = confidenceData?.infrastructure?.score;
  const scoreEl = $('#strip-confidence');
  if (scoreEl) {
    scoreEl.textContent = Number.isFinite(score) ? String(score) : '—';
    scoreEl.className = !Number.isFinite(score) ? '' : score >= 75 ? 'good' : score >= 55 ? 'warn' : 'risk';
  }
  const pools = dashboardHealth?.pools || [];
  const total = pools.reduce((sum, pool) => sum + (pool.total || 0), 0);
  const used = pools.reduce((sum, pool) => sum + (pool.used || 0), 0);
  const storage = $('#strip-storage');
  if (storage) {
    const pct = total > 0 ? Math.round((used / total) * 100) : null;
    storage.textContent = pct == null ? '—' : `${pct}%`;
    storage.className = pct == null ? '' : pct >= 90 ? 'risk' : pct >= 75 ? 'warn' : 'good';
  }
  const alerts = $('#strip-alert-count');
  const badge = $('#alerts-badge');
  if (alerts) alerts.textContent = badge && !badge.classList.contains('hidden') ? badge.textContent : '0';
}

function renderConfidence() {
  const data = confidenceData.infrastructure;
  const scoreEl = $('#confidence-score');
  if (!scoreEl) return;
  if (!data) {
    scoreEl.textContent = '—'; $('#confidence-label').textContent = 'Unavailable';
    $('#confidence-summary').textContent = 'Operational confidence could not be evaluated for this environment.';
    $('#confidence-placement-risk')?.classList.add('hidden');
    return;
  }
  scoreEl.textContent = String(data.score);
  $('#confidence-label').textContent = data.label;
  $('#confidence-summary').textContent = `Explainable confidence across ${data.workloadCount} workload${data.workloadCount === 1 ? '' : 's'}.`;
  const orb = document.querySelector('.confidence-score-orb');
  if (orb) orb.dataset.confidence = data.score >= 90 ? 'excellent' : data.score >= 75 ? 'good' : data.score >= 55 ? 'attention' : 'risk';
  for (const key of ['state','recovery','host','storage','network','resources']) {
    const el = $(`#confidence-${key}`); if (el) el.textContent = `${data.categories?.[key] ?? 0}%`;
  }
  const top = data.recommendations?.[0];
  $('#confidence-advisor').innerHTML = top
    ? `<strong>Confidence Advisor</strong><p><b>${escapeHtml(top.workload)}:</b> ${escapeHtml(top.title || top.category)} — ${escapeHtml(top.text)} <span class="confidence-gain">Potential +${top.potentialGain} · ≈${top.estimatedMinutes || 5} min</span></p>`
    : '<strong>Confidence Advisor</strong><p>No immediate confidence improvements were identified.</p>';
  // Placement skew is a cluster-wide HA risk, not a scored factor — rebalancing instances
  // across members doesn't move the infrastructure score above, so it's surfaced as its
  // own advisory rather than folded into the Confidence Advisor recommendation.
  const risk = data.placementRisk;
  $('#confidence-placement-risk')?.classList.toggle('hidden', !risk);
  if (risk) $('#confidence-placement-risk-text').textContent = risk.message;
}

function confidenceClass(score) { return score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 55 ? 'attention' : 'risk'; }

function renderDrawerConfidence(inst) {
  const data = confidenceByInstance.get(inst.name);
  if (!data) {
    $('#drawer-confidence-score').textContent = '—'; $('#drawer-confidence-label').textContent = 'Unavailable';
    $('#drawer-confidence-reason').textContent = 'Confidence data is not available for this workload.';
    $('#drawer-confidence-factors').innerHTML = ''; $('#drawer-confidence-recommendations').innerHTML = '';
    $('#drawer-confidence-explain')?.classList.add('hidden');
    $('#drawer-confidence-suggest')?.classList.add('hidden');
    $('#drawer-confidence-explain-note')?.classList.add('hidden');
    return;
  }
  $('#drawer-confidence-score').textContent = String(data.score);
  $('#drawer-confidence-label').textContent = data.label;
  const card = document.querySelector('.workload-confidence-card'); if (card) card.dataset.confidence = confidenceClass(data.score);
  const weakest = [...data.factors].sort((a,b) => (a.earned/a.maximum) - (b.earned/b.maximum))[0];
  $('#drawer-confidence-reason').textContent = weakest?.reason || 'All evaluated signals are healthy.';
  $('#drawer-confidence-factors').innerHTML = data.factors.map((factor) => `<div class="confidence-factor"><span><b>${escapeHtml(factor.label)}</b><small>${escapeHtml(factor.reason)}</small></span><strong>${factor.earned}/${factor.maximum}</strong></div>`).join('');
  $('#drawer-confidence-recommendations').innerHTML = data.recommendations.length
    ? `<h4>Recommended next actions</h4>${data.recommendations.map((rec) => `<p><b>${escapeHtml(rec.title || rec.category)}</b>: ${escapeHtml(rec.text)} <span class="confidence-gain">+${rec.potentialGain} · ≈${rec.estimatedMinutes || 5} min</span></p>`).join('')}`
    : '<h4>Recommended next actions</h4><p>No action is currently required.</p>';
  const showExplain = assistantEnabled && confidenceClass(data.score) !== 'excellent';
  const explainBtn = $('#drawer-confidence-explain');
  explainBtn?.classList.toggle('hidden', !showExplain);
  $('#drawer-confidence-explain-note')?.classList.toggle('hidden', !showExplain);
  if (explainBtn) explainBtn.onclick = () => openExplainDialog(formatConfidenceForExplain(inst.name, data), 'confidence', inst.name);
  const suggestBtn = $('#drawer-confidence-suggest');
  suggestBtn?.classList.toggle('hidden', !showExplain);
  if (suggestBtn) suggestBtn.onclick = () => askJarvisAbout(`Suggest how to improve this workload's confidence score:\n${formatConfidenceForExplain(inst.name, data)}`);
}

function formatConfidenceForExplain(name, data) {
  const factorLines = data.factors.map((f) => `- ${f.label}: ${f.earned}/${f.maximum} — ${f.reason}`).join('\n');
  return `Workload: ${name}\nConfidence score: ${data.score}/100 (${data.label})\nFactor breakdown:\n${factorLines}`;
}

function updateStatCards(list) {
  const total = list.length;
  const running = list.filter((i) => i.status === 'Running').length;
  $('#summary-total').textContent = String(total);
  $('#summary-total-note').textContent = `${running} running`;
  for (const cat of ['container', 'vm', 'oci']) {
    const items = list.filter((i) => i.category === cat);
    const runningCount = items.filter((i) => i.status === 'Running').length;
    $(`#summary-${cat}`).textContent = String(items.length);
    $(`#summary-${cat}-note`).textContent = `${runningCount} running`;
  }
  $('#summary-images').textContent = String(localImagesCount);
}

function sortInstances(list, mode) {
  const arr = [...list];
  if (mode === 'name-desc') arr.sort((a, b) => b.name.localeCompare(a.name));
  else if (mode === 'status') arr.sort((a, b) => (b.status === 'Running') - (a.status === 'Running') || a.name.localeCompare(b.name));
  else if (mode === 'created') arr.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  // Raw used bytes, not a %: an instance with no size quota (the common case) has no
  // percentage to sort by, but its actual disk footprint is still the thing worth finding
  // the biggest of before a migration or cleanup.
  else if (mode === 'disk-desc') arr.sort((a, b) => (b.diskUsed || 0) - (a.diskUsed || 0) || a.name.localeCompare(b.name));
  else arr.sort((a, b) => a.name.localeCompare(b.name)); // name-asc (default)
  return arr;
}

function formatPorts(inst) {
  const ports = Array.isArray(inst.ports) ? inst.ports : [];
  if (!ports.length) return '—';
  return ports.map((port) => {
    const proto = port.protocol && port.protocol !== 'tcp' ? `/${port.protocol}` : '';
    return `${port.host}→${port.container}${proto}`;
  }).join(', ');
}
function columnPreset(view) {
  if (view === 'container') return ['image'];
  if (view === 'vm') return ['image', 'cpu', 'memory'];
  if (view === 'oci') return ['image', 'ports'];
  return ['image'];
}
function columnsForView(view) {
  const saved = storageGet(`incus-control.columns.${view}`);
  if (saved != null) return saved.split(' ').filter(Boolean);
  if (view === 'dashboard') {
    const legacy = storageGet('incus-control.columns');
    if (legacy != null) return legacy.split(' ').filter(Boolean);
  }
  return columnPreset(view);
}
function currentColumnView() {
  const main = document.querySelector('.workspace main');
  if (main?.classList.contains('workload-mode')) return categoryFilter || 'all';
  return 'dashboard';
}
function applyColumnsForView(view) {
  const cols = columnsForView(view);
  document.body.dataset.cols = cols.join(' ');
  document.body.dataset.workload = view;
  document.querySelectorAll('#column-picker input[data-col]').forEach((input) => {
    input.checked = cols.includes(input.dataset.col);
  });
}
function setAttentionFilter(on) {
  attentionOnly = on;
  const filter = $('#attention-filter');
  filter?.classList.toggle('active', on);
  filter?.setAttribute('aria-pressed', String(on));
  $('#workload-attention-card')?.classList.toggle('is-active', on);
  renderInstances();
  if (document.querySelector('.workspace main')?.classList.contains('workload-mode')) updateWorkloadWorkspace();
}
function pinStorageKey() { return `incus-control.pins.${currentServer || 'none'}`; }
function pinnedNames() {
  try { return new Set(JSON.parse(storageGet(pinStorageKey()) || '[]')); }
  catch { return new Set(); }
}
function togglePin(name) {
  const pins = pinnedNames();
  if (pins.has(name)) pins.delete(name); else pins.add(name);
  storageSet(pinStorageKey(), JSON.stringify([...pins]));
  renderInstances();
}
function needsAttention(inst) {
  const recovery = recoveryHealthByInstance.get(inst.name);
  const confidence = confidenceByInstance.get(inst.name);
  const unusual = inst.status !== 'Running' && inst.status !== 'Stopped';
  return unusual || (recovery ? recovery.score < 45 : false) || (confidence ? confidence.score < 55 : false);
}
function metricSignature(kind, inst) {
  if (kind === 'cpu') {
    const pct = instanceCpuPct.get(inst.name);
    return pct == null ? '' : pct.toFixed(1);
  }
  if (kind === 'memory') return String(inst.memory || 0);
  return `${inst.diskUsed || 0}/${inst.diskTotal || 0}`;
}
function paintMetric(td, kind, inst) {
  if (!td) return;
  const signature = metricSignature(kind, inst);
  if (td.dataset.metricSig === signature && td.firstChild) return;
  td.dataset.metricSig = signature;
  const el = kind === 'cpu' ? cpuMetricEl(inst) : kind === 'memory' ? memMetricEl(inst) : diskMetricEl(inst);
  td.replaceChildren(el);
}

function renderInstances() {
  updateStatCards(currentInstances);
  // Drop selections whose instance no longer exists (e.g. deleted elsewhere), so the
  // bulk-bar count stays accurate and bulk actions don't target a gone instance.
  for (const name of selectedInstances) if (!currentInstances.some((i) => i.name === name)) selectedInstances.delete(name);
  updateBulkBar();
  const main = document.querySelector('.workspace main');
  if (main?.classList.contains('workload-mode')) updateWorkloadWorkspace();
  const tbody = $('#instances-tbody');
  // Only reveal the instances table on views that actually show it (Dashboard/Workload).
  // A background refresh must not un-hide it over a full-screen view (Cluster/Fleet/
  // Operations/Recovery) — that leaked the container grid onto those pages.
  const fleetOpen = $('#fleet-view') ? !$('#fleet-view').classList.contains('hidden') : false;
  const clusterOpen = $('#cluster-view') ? !$('#cluster-view').classList.contains('hidden') : false;
  const fullView = ['center-mode', 'recovery-mode', 'fleet-mode', 'cluster-mode', 'jarvis-mode']
    .some((mode) => main?.classList.contains(mode)) || fleetOpen || clusterOpen;
  if (!fullView) $('.instances-table-wrap')?.classList.remove('hidden');
  if (!fullView) $('#instances-cards')?.classList.remove('hidden');
  $('#empty').classList.add('hidden');
  const query = ($('#instance-search')?.value || '').trim().toLowerCase();
  const statusFilter = $('#instance-status-filter')?.value || 'all';
  const pins = pinnedNames();
  const filtered = sortInstances(currentInstances.filter((inst) => {
    const matchesStatus = statusFilter === 'all'
      || (statusFilter === 'running' && inst.status === 'Running')
      || (statusFilter === 'stopped' && inst.status !== 'Running');
    const matchesCat = categoryFilter === 'all' || inst.category === categoryFilter;
    const matchesAttention = !attentionOnly || needsAttention(inst);
    const haystack = [inst.name, inst.image, inst.ipv4, inst.host, inst.type, inst.category].filter(Boolean).join(' ').toLowerCase();
    return matchesStatus && matchesCat && matchesAttention && (!query || haystack.includes(query));
  }), $('#instance-sort')?.value || 'name-asc');
  filtered.sort((a, b) => Number(pins.has(b.name)) - Number(pins.has(a.name)));
  $('#instance-result-count').textContent = `${filtered.length} shown`;
  renderInstanceCards(filtered);

  // Drop any placeholder (non-instance) row left from a prior empty state.
  [...tbody.children].forEach((tr) => { if (!tr.dataset.instanceName) tr.remove(); });

  if (!filtered.length) {
    closeRowMenu();
    tbody.replaceChildren();
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 15; td.className = 'muted'; td.style.textAlign = 'center'; td.style.padding = '28px';
    td.textContent = currentInstances.length === 0 ? 'No instances on this server yet.' : 'No matching instances.';
    tr.append(td); tbody.append(tr);
    return;
  }

  // Reconcile rows in place: update existing rows' cells, insert new rows, reorder
  // minimally, and remove departed rows — so a background refresh mutates only the
  // cells that changed instead of rebuilding the whole table (no flicker, open menus
  // and focus survive).
  const existing = new Map([...tbody.children].map((tr) => [tr.dataset.instanceName, tr]));
  const seen = new Set();
  let prev = null;
  for (const inst of filtered) {
    seen.add(inst.name);
    let tr = existing.get(inst.name);
    if (tr) updateInstanceRow(tr, inst);
    else tr = instanceRow(inst);
    const ref = prev ? prev.nextSibling : tbody.firstChild;
    if (tr !== ref) tbody.insertBefore(tr, ref);
    prev = tr;
  }
  for (const [name, tr] of existing) {
    if (!seen.has(name)) { if (openMenuFor === name) closeRowMenu(); tr.remove(); }
  }
}

// Update the mutable cells of an existing instance row in place (node, status, recovery,
// confidence, IP, image, CPU, memory, disk). Name/type/created are immutable.
function updateInstanceRow(tr, inst) {
  const tds = tr.children;
  const cb = tds[0].querySelector('input'); if (cb) cb.checked = selectedInstances.has(inst.name);
  tds[2].textContent = inst.host || '—';
  const pill = tds[4].firstElementChild; if (pill) applyStatusPill(pill, inst);
  const shield = tds[5].firstElementChild; if (shield) applyRecoveryShield(shield, inst);
  const confidencePill = tds[6].firstElementChild; if (confidencePill) applyConfidencePill(confidencePill, inst);
  tds[7].textContent = inst.ipv4 || '—';
  tds[8].textContent = formatPorts(inst); tds[8].title = tds[8].textContent;
  tds[9].textContent = inst.image || '—'; tds[9].title = inst.image || '';
  paintMetric(tds[11], 'cpu', inst);
  paintMetric(tds[12], 'memory', inst);
  paintMetric(tds[13], 'disk', inst);
  const power = tr.querySelector('.row-power');
  if (power) power.textContent = inst.status === 'Running' ? 'Stop' : 'Start';
  const consoleBtn = tr.querySelector('.row-console');
  if (consoleBtn) consoleBtn.disabled = inst.status !== 'Running';
  tr.querySelector('.row-pin')?.classList.toggle('is-pinned', pinnedNames().has(inst.name));
  tr.classList.toggle('is-pinned', pinnedNames().has(inst.name));
}

function applyStatusPill(pill, inst) {
  const pending = pendingInstanceActions.get(inst.name);
  if (pending) {
    pill.className = 'status-pill pending';
    pill.textContent = pendingLabel(pending);
    return;
  }
  pill.className = `status-pill ${inst.status === 'Running' ? 'running' : ''}`;
  pill.textContent = inst.status;
}
function applyRecoveryShield(shield, inst) {
  const recovery = recoveryHealthByInstance.get(inst.name);
  const shieldState = !recovery ? 'unknown' : recovery.score >= 80 ? 'good' : recovery.score >= 45 ? 'warn' : 'risk';
  shield.className = `recovery-shield ${shieldState}`;
  shield.textContent = recovery ? String(recovery.score) : '—';
  shield.title = recovery ? `${recovery.state}. Open Recovery Center.` : 'Recovery health has not been checked yet.';
}
function applyConfidencePill(pill, inst) {
  const confidence = confidenceByInstance.get(inst.name);
  pill.className = `confidence-pill ${confidence ? confidenceClass(confidence.score) : 'unknown'}`;
  pill.textContent = confidence ? String(confidence.score) : '—';
  pill.title = confidence ? `${confidence.label}. Open the workload to see why.` : 'Confidence has not been evaluated.';
}

const workloadMeta = {
  all: {
    title: 'All Workloads', eyebrow: 'Infrastructure workspace',
    description: 'Manage every container, virtual machine, and Docker OCI workload in the selected environment.',
    navLabel: 'Workload Center', search: 'Search all workloads…', create: '+ New instance',
  },
  container: {
    title: 'Containers', eyebrow: 'Container workspace',
    description: 'Operate Incus system containers with container-specific status, recovery, networking, and lifecycle controls.',
    navLabel: 'Containers', search: 'Search containers…', create: '+ New container',
  },
  vm: {
    title: 'Virtual Machines', eyebrow: 'Virtual machine workspace',
    description: 'Operate Incus virtual machines with VM-focused compute, console, recovery, and lifecycle information.',
    navLabel: 'Virtual Machines', search: 'Search virtual machines…', create: '+ New virtual machine',
  },
  oci: {
    title: 'Docker OCI', eyebrow: 'OCI workload workspace',
    description: 'Review and operate OCI application containers without mixing them with system containers or virtual machines.',
    navLabel: 'Docker OCI', search: 'Search Docker OCI workloads…', create: '+ New OCI workload',
  },
};

function workloadItems(cat = categoryFilter) {
  return cat === 'all' ? currentInstances : currentInstances.filter((instance) => instance.category === cat);
}

function updateWorkloadWorkspace() {
  const meta = workloadMeta[categoryFilter] || workloadMeta.all;
  const items = workloadItems();
  const running = items.filter((item) => item.status === 'Running').length;
  const stopped = items.filter((item) => item.status !== 'Running').length;
  const attention = items.filter(needsAttention).length;
  $('#workload-title').textContent = meta.title;
  $('#workload-eyebrow').textContent = meta.eyebrow;
  $('#workload-description').textContent = meta.description;
  $('#workload-total').textContent = String(items.length);
  $('#workload-running').textContent = String(running);
  $('#workload-stopped').textContent = String(stopped);
  $('#workload-attention').textContent = String(attention);
  const confidenceScores = items.map((item) => confidenceByInstance.get(item.name)?.score).filter(Number.isFinite);
  const worstConfidence = confidenceScores.length ? Math.min(...confidenceScores) : null;
  const healthLabel = $('#workload-health-label');
  const healthScore = $('#workload-health-score');
  if (healthLabel) healthLabel.textContent = worstConfidence == null ? 'Not evaluated' : 'Lowest confidence';
  if (healthScore) {
    healthScore.textContent = worstConfidence == null ? '—' : String(worstConfidence);
    healthScore.className = worstConfidence == null ? '' : worstConfidence >= 75 ? 'good' : worstConfidence >= 55 ? 'warn' : 'risk';
  }
  $('#workload-show-attention')?.classList.toggle('hidden', attention === 0);
  $('#workload-attention-card')?.classList.toggle('is-active', attentionOnly && attention > 0);
  const title = $('#workload-recommendation-title');
  const text = $('#workload-recommendation-text');
  if (!items.length) {
    title.textContent = `No ${categoryFilter === 'all' ? 'workloads' : meta.title.toLowerCase()} found`;
    text.textContent = `Launch a new ${categoryFilter === 'vm' ? 'virtual machine' : categoryFilter === 'oci' ? 'OCI workload' : 'container'} or choose another workload view.`;
  } else if (attention) {
    title.textContent = `${attention} need attention`;
    text.textContent = 'Recovery, confidence, or an unusual state is below the normal line.';
  } else if (stopped) {
    title.textContent = `${stopped} stopped workload${stopped === 1 ? '' : 's'}`;
    text.textContent = 'Review stopped workloads and start, archive, or remove any that no longer match your intended environment.';
  } else {
    title.textContent = 'Workloads are operating normally';
    text.textContent = running === 1 ? 'The visible workload is running.' : `All ${running} visible workloads are running.`;
  }
  $('#instance-search').placeholder = meta.search;
  $('#global-search').placeholder = meta.search;
  $('#new-instance').textContent = meta.create;
}


const dismissedRecommendationKeys = new Set();
const resolvedRecommendationKeys = new Set();
let activeRecommendation = null;

function recommendationKey(rec) {
  return `${rec.workload || 'workload'}:${rec.category || rec.title || rec.text || 'recommendation'}`;
}

function recommendationTarget(rec) {
  const category = String(rec.category || '').toLowerCase();
  if (category === 'recovery') return { tab: 'snapshots', label: 'Recovery workspace' };
  if (['resources', 'host'].includes(category)) return { tab: 'metrics', label: 'Metrics workspace' };
  if (category === 'maintenance') return { tab: 'logs', label: 'Logs workspace' };
  if (category === 'network') return { tab: 'overview', label: 'Networking details' };
  if (category === 'storage') return { tab: 'overview', label: 'Storage details' };
  return { tab: 'overview', label: 'Workload overview' };
}

function renderRecommendationReview(rec) {
  const panel = $('#drawer-recommendation-review');
  if (!panel) return;
  if (!rec) { activeRecommendation = null; panel.classList.add('hidden'); panel.removeAttribute('data-category'); return; }
  activeRecommendation = rec;
  const target = recommendationTarget(rec);
  panel.classList.remove('hidden');
  panel.dataset.category = rec.category || 'general';
  $('#drawer-recommendation-priority').textContent = `${rec.priority || 'Recommended'} action`;
  $('#drawer-recommendation-review-title').textContent = rec.title || rec.category || 'Improve operational confidence';
  $('#drawer-recommendation-review-reason').textContent = rec.text || 'Review this recommendation and verify the workload state.';
  $('#drawer-recommendation-impact').textContent = `Potential confidence gain +${Number(rec.potentialGain || 0)}`;
  $('#drawer-recommendation-effort').textContent = `Estimated effort ${Number(rec.estimatedMinutes || 5)} min`;
  $('#drawer-recommendation-destination').textContent = target.label;
  const primary = $('#drawer-recommendation-primary');
  primary.textContent = target.tab === 'snapshots' ? 'Open Recovery' : target.tab === 'metrics' ? 'Open Metrics' : target.tab === 'logs' ? 'Open Logs' : 'Review workload';
}

function openRecommendation(rec) {
  const instance = currentInstances.find((item) => item.name === rec.workload);
  if (!instance) { toast('The affected workload is no longer available.', 'error'); return; }
  const target = recommendationTarget(rec);
  openInstanceDrawer(instance);
  renderRecommendationReview(rec);
  setDrawerTab(target.tab);
  const panel = $(`#drawer-panel-${target.tab}`);
  panel?.classList.add('recommendation-focus');
  setTimeout(() => panel?.classList.remove('recommendation-focus'), 1800);
}

async function closeRecommendationReview(status) {
  if (!activeRecommendation) return;
  const key = recommendationKey(activeRecommendation);
  try {
    const state = await api('PUT', `/api/operations/recommendations/${encodeURIComponent(key)}`, { serverId: currentServer, status });
    recommendationStates.set(key, state);
    if (status === 'dismissed') dismissedRecommendationKeys.add(key);
    if (status === 'resolved') resolvedRecommendationKeys.add(key);
    const message = status === 'resolved' ? 'Recommendation marked resolved and saved.' : 'Recommendation dismissed and saved.';
    activeRecommendation = null;
    renderRecommendationReview(null);
    renderWorkloadCenterInsights();
    toast(message, 'success');
  } catch (err) { toast(err.message, 'error'); }
}

function renderWorkloadCenterInsights() {
  const items = workloadItems();
  const names = new Set(items.map((item) => item.name));
  const recommendations = (confidenceData.workloads || [])
    .filter((item) => names.has(item.name))
    .flatMap((item) => (item.confidence?.recommendations || []).map((rec) => ({ ...rec, workload: item.name, score: item.confidence.score })))
    .sort((a, b) => (b.potentialGain || 0) - (a.potentialGain || 0))
    .slice(0, 5);
  const count = $('#workload-recommendation-count');
  if (count) count.textContent = `${recommendations.length} action${recommendations.length === 1 ? '' : 's'}`;
  const list = $('#workload-center-recommendations');
  if (list) list.innerHTML = recommendations.map((rec, index) => {
    const key = recommendationKey(rec);
    const state = recommendationStates.get(key)?.status;
    if (state === 'dismissed' || state === 'resolved' || dismissedRecommendationKeys.has(key) || resolvedRecommendationKeys.has(key)) return '';
    const target = recommendationTarget(rec);
    return `<button class="workload-center-item actionable-recommendation" type="button" data-recommendation-index="${index}" aria-label="Review ${escapeHtml(rec.title || rec.category || 'recommendation')} for ${escapeHtml(rec.workload)}"><span><strong>${escapeHtml(rec.workload)}</strong><small>${escapeHtml(rec.title || rec.category || 'Improve confidence')}</small><em>${escapeHtml(rec.text || 'Review this recommendation.')}</em></span><span class="workload-center-action"><span class="workload-center-gain">+${Number(rec.potentialGain || 0)}</span><small>Review →</small></span><span class="sr-only">Opens ${escapeHtml(target.label)}</span></button>`;
  }).join('') || '<p class="muted">No immediate confidence improvements were identified for this workload view.</p>';
  document.querySelectorAll('[data-recommendation-index]').forEach((button) => button.addEventListener('click', () => {
    const rec = recommendations[Number(button.dataset.recommendationIndex)];
    if (rec) openRecommendation(rec);
  }));
  const activity = $('#workload-center-activity');
  const relevant = eventsLog.filter((event) => items.some((item) => event.text.toLowerCase().includes(item.name.toLowerCase()))).slice(0, 5);
  if (activity) activity.innerHTML = relevant.map((event) => `<article class="workload-activity-item"><span class="status-dot ${escapeHtml(event.kind)}"></span><div><strong>${escapeHtml(event.text)}</strong><small>${new Date(event.ts).toLocaleString()}</small></div></article>`).join('') || '<p class="muted">No workload activity has been recorded in this session.</p>';
  $('#workload-activity-panel')?.classList.toggle('hidden', relevant.length === 0);
}

function showWorkloadCenter(cat = 'all') {
  activeCenter = null;
  categoryFilter = cat;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'recovery-mode', 'fleet-mode', 'cluster-mode', 'jarvis-mode');
  main.classList.add('workload-mode');
  [...main.children].forEach((el) => el.classList.toggle('hidden', el.id === 'operations-center' || el.id === 'dashboard-loading' || el.id === 'fleet-view' || el.id === 'cluster-view'));
  $('#operations-center').classList.add('hidden');
  $('#recovery-center')?.classList.add('hidden');
  $('#fleet-view')?.classList.add('hidden');
  $('#cluster-view')?.classList.add('hidden');
  $('#workload-hero').classList.remove('hidden');
  $('#workload-center-insights')?.classList.remove('hidden');
  const meta = workloadMeta[cat] || workloadMeta.all;
  applyColumnsForView(cat);
  $('.topbar .eyebrow').textContent = meta.eyebrow;
  $('.topbar h1').textContent = meta.title;
  setActiveNav('nav-workloads');
  document.querySelectorAll('.nav-subitem').forEach((button) => button.classList.toggle('active', button.dataset.cat === cat));
  document.querySelectorAll('#cat-tabs .tab').forEach((button) => button.classList.toggle('active', button.dataset.cat === cat));
  updateWorkloadWorkspace();
  renderWorkloadCenterInsights();
  renderInstances();
  dashboardPoller.poke();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function setCategoryFilter(cat) {
  showWorkloadCenter(cat);
}

function instanceRow(inst) {
  const tr = document.createElement('tr');
  tr.dataset.instanceName = inst.name;
  // Handlers read the current instance by name — rows are updated in place on refresh,
  // so a closed-over snapshot would go stale (wrong status/IP when a menu/drawer opens).
  const current = () => currentInstances.find((i) => i.name === inst.name) || inst;

  const checkTd = document.createElement('td');
  checkTd.className = 'check-col';
  const cb = document.createElement('input');
  cb.type = 'checkbox'; cb.className = 'row-check';
  cb.checked = selectedInstances.has(inst.name);
  cb.setAttribute('aria-label', `Select ${inst.name}`);
  cb.addEventListener('click', (e) => e.stopPropagation());
  cb.addEventListener('change', () => { if (cb.checked) selectedInstances.add(inst.name); else selectedInstances.delete(inst.name); updateBulkBar(); });
  checkTd.append(cb);

  const nameTd = document.createElement('td');
  const wrap = document.createElement('div'); wrap.className = 'inst-name-cell';
  const icon = document.createElement('div'); icon.className = `inst-icon cat-${inst.category}`;
  icon.textContent = inst.category === 'vm' ? 'VM' : inst.category === 'oci' ? 'OC' : 'CT';
  const nameBox = document.createElement('div');
  const nm = document.createElement('span'); nm.className = 'inst-name'; nm.textContent = inst.name;
  nameBox.append(nm);
  wrap.append(icon, nameBox); nameTd.append(wrap);

  const nodeTd = document.createElement('td');
  nodeTd.className = 'col-node';
  nodeTd.textContent = inst.host || '—';

  const typeTd = document.createElement('td');
  typeTd.className = 'col-type';
  typeTd.textContent = inst.category === 'vm' ? 'Virtual Machine' : inst.category === 'oci' ? 'Docker OCI' : 'Container';

  const statusTd = document.createElement('td');
  const pill = document.createElement('span'); applyStatusPill(pill, inst);
  statusTd.append(pill);

  const recoveryTd = document.createElement('td');
  const shield = document.createElement('button'); shield.type = 'button';
  applyRecoveryShield(shield, inst);
  shield.addEventListener('click', (event) => { event.stopPropagation(); openInstanceDrawer(current()); setDrawerTab('snapshots'); });
  recoveryTd.append(shield);

  const confidenceTd = document.createElement('td');
  const confidencePill = document.createElement('button'); confidencePill.type = 'button';
  applyConfidencePill(confidencePill, inst);
  confidencePill.addEventListener('click', (event) => { event.stopPropagation(); openInstanceDrawer(current()); });
  confidenceTd.append(confidencePill);

  const ipTd = document.createElement('td'); ipTd.className = 'mono-cell'; ipTd.textContent = inst.ipv4 || '—';
  const portsTd = document.createElement('td'); portsTd.className = 'col-ports'; portsTd.textContent = formatPorts(inst); portsTd.title = portsTd.textContent;
  const imgTd = document.createElement('td'); imgTd.className = 'col-image'; imgTd.textContent = inst.image || '—'; imgTd.title = inst.image || '';
  const createdTd = document.createElement('td'); createdTd.className = 'mono-cell col-created'; createdTd.textContent = fmtDate(inst.createdAt) || '—';

  const cpuTd = document.createElement('td'); cpuTd.className = 'metric-cell col-cpu'; cpuTd.append(cpuMetricEl(inst));
  const memTd = document.createElement('td'); memTd.className = 'metric-cell col-memory'; memTd.append(memMetricEl(inst));
  const diskTd = document.createElement('td'); diskTd.className = 'metric-cell col-disk'; diskTd.append(diskMetricEl(inst));

  const actTd = document.createElement('td'); actTd.className = 'actions-cell';
  const quick = document.createElement('div'); quick.className = 'row-quick';
  const power = document.createElement('button');
  power.type = 'button'; power.className = 'ghost row-power op-only';
  power.textContent = inst.status === 'Running' ? 'Stop' : 'Start';
  power.addEventListener('click', (event) => {
    event.stopPropagation();
    const live = current();
    if (live.status === 'Running') openProtectedAction(live.name, 'stop');
    else act(live.name, 'start');
  });
  const consoleButton = document.createElement('button');
  consoleButton.type = 'button'; consoleButton.className = 'ghost row-console op-only';
  consoleButton.textContent = 'Console';
  consoleButton.disabled = inst.status !== 'Running';
  consoleButton.addEventListener('click', (event) => { event.stopPropagation(); openConsole(current().name); });
  const pin = document.createElement('button');
  pin.type = 'button'; pin.className = 'ghost row-pin'; pin.title = 'Pin to the top of this environment';
  pin.textContent = 'Pin';
  pin.classList.toggle('is-pinned', pinnedNames().has(inst.name));
  pin.addEventListener('click', (event) => { event.stopPropagation(); togglePin(current().name); });
  const menuBtn = document.createElement('button');
  menuBtn.type = 'button'; menuBtn.className = 'row-menu-btn op-only'; menuBtn.textContent = '⋮'; menuBtn.title = 'More actions';
  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleRowMenu(current(), menuBtn); });
  quick.append(power, consoleButton, pin, menuBtn);
  actTd.append(quick);
  tr.classList.toggle('is-pinned', pinnedNames().has(inst.name));

  tr.append(checkTd, nameTd, nodeTd, typeTd, statusTd, recoveryTd, confidenceTd, ipTd, portsTd, imgTd, createdTd, cpuTd, memTd, diskTd, actTd);
  tr.tabIndex = 0;
  tr.setAttribute('role', 'button');
  tr.setAttribute('aria-label', `Open details for ${inst.name}`);
  tr.addEventListener('click', (e) => { if (!e.target.closest('button')) openInstanceDrawer(current()); });
  tr.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('button') && e.target.tagName !== 'INPUT') { e.preventDefault(); openInstanceDrawer(current()); }
  });
  return tr;
}

function instanceCard(inst) {
  const card = document.createElement('div');
  card.className = 'instance-card';
  card.dataset.instanceName = inst.name;
  const current = () => currentInstances.find((i) => i.name === inst.name) || inst;

  const head = document.createElement('div'); head.className = 'instance-card-head';
  const cb = document.createElement('input');
  cb.type = 'checkbox'; cb.className = 'row-check';
  cb.checked = selectedInstances.has(inst.name);
  cb.setAttribute('aria-label', `Select ${inst.name}`);
  cb.addEventListener('click', (e) => e.stopPropagation());
  cb.addEventListener('change', () => { if (cb.checked) selectedInstances.add(inst.name); else selectedInstances.delete(inst.name); updateBulkBar(); });

  const icon = document.createElement('div'); icon.className = `inst-icon cat-${inst.category}`;
  icon.textContent = inst.category === 'vm' ? 'VM' : inst.category === 'oci' ? 'OC' : 'CT';

  const nameBox = document.createElement('div'); nameBox.className = 'instance-card-name';
  const nm = document.createElement('span'); nm.className = 'inst-name'; nm.textContent = inst.name;
  nameBox.append(nm);

  const actionsWrap = document.createElement('div'); actionsWrap.className = 'actions-cell';
  const menuBtn = document.createElement('button');
  menuBtn.type = 'button'; menuBtn.className = 'row-menu-btn op-only'; menuBtn.textContent = '⋮'; menuBtn.title = 'Actions';
  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleRowMenu(current(), menuBtn); });
  actionsWrap.append(menuBtn);

  head.append(cb, icon, nameBox, actionsWrap);

  const nodeRow = document.createElement('div'); nodeRow.className = 'instance-card-node';
  const nodeLabel = document.createElement('span'); nodeLabel.textContent = 'Node';
  const nodeValue = document.createElement('strong'); nodeValue.textContent = inst.host || '—';
  nodeRow.append(nodeLabel, nodeValue);
  const extraRows = [nodeRow];
  if ((inst.category === 'container' || inst.category === 'oci') && inst.image) {
    const imageRow = document.createElement('div'); imageRow.className = 'instance-card-node';
    const imageLabel = document.createElement('span'); imageLabel.textContent = 'Image';
    const imageValue = document.createElement('strong'); imageValue.textContent = inst.image;
    imageRow.append(imageLabel, imageValue);
    extraRows.push(imageRow);
  }
  if (Array.isArray(inst.ports) && inst.ports.length) {
    const portsRow = document.createElement('div'); portsRow.className = 'instance-card-node';
    const portsLabel = document.createElement('span'); portsLabel.textContent = 'Ports';
    const portsValue = document.createElement('strong'); portsValue.textContent = formatPorts(inst);
    portsRow.append(portsLabel, portsValue);
    extraRows.push(portsRow);
  }

  const pillsRow = document.createElement('div'); pillsRow.className = 'instance-card-pills';
  const statusPill = document.createElement('span'); applyStatusPill(statusPill, inst);
  const confidencePill = document.createElement('button'); confidencePill.type = 'button';
  applyConfidencePill(confidencePill, inst);
  confidencePill.addEventListener('click', (event) => { event.stopPropagation(); openInstanceDrawer(current()); });
  pillsRow.append(statusPill, confidencePill);

  const metricsRow = document.createElement('div'); metricsRow.className = 'instance-card-metrics';
  const cpuWrap = document.createElement('div'); cpuWrap.className = 'metric-cell'; cpuWrap.append(cpuMetricEl(inst));
  const memWrap = document.createElement('div'); memWrap.className = 'metric-cell'; memWrap.append(memMetricEl(inst));
  metricsRow.append(cpuWrap, memWrap);

  card.append(head, ...extraRows, pillsRow, metricsRow);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `Open details for ${inst.name}`);
  card.addEventListener('click', (e) => { if (!e.target.closest('button')) openInstanceDrawer(current()); });
  card.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('button') && e.target.tagName !== 'INPUT') { e.preventDefault(); openInstanceDrawer(current()); }
  });
  return card;
}

function renderInstanceCards(filtered) {
  const container = $('#instances-cards');
  if (!container) return;
  container.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement('p'); empty.className = 'muted'; empty.style.textAlign = 'center'; empty.style.padding = '28px';
    empty.textContent = currentInstances.length === 0 ? 'No instances on this server yet.' : 'No matching instances.';
    container.append(empty);
    return;
  }
  for (const inst of filtered) container.append(instanceCard(inst));
}

function cpuMetricEl(inst) {
  const wrap = document.createElement('div');
  const pct = instanceCpuPct.get(inst.name);
  const num = document.createElement('span'); num.className = 'metric-num'; num.textContent = pct == null ? '—' : `${pct.toFixed(1)}%`;
  const bar = document.createElement('div'); bar.className = 'metric-bar';
  const fill = document.createElement('div'); fill.className = 'metric-bar-fill';
  fill.style.width = `${pct == null ? 0 : Math.min(100, Math.max(0, pct))}%`;
  bar.append(fill); wrap.append(num, bar);
  return wrap;
}

function memMetricEl(inst) {
  const wrap = document.createElement('div');
  const num = document.createElement('span'); num.className = 'metric-num'; num.textContent = inst.memory ? fmtBytes(inst.memory) : '—';
  const bar = document.createElement('div'); bar.className = 'metric-bar';
  const total = dashboardHealth && dashboardHealth.memoryTotal;
  const pct = total ? Math.min(100, (inst.memory / total) * 100) : 0;
  const fill = document.createElement('div'); fill.className = 'metric-bar-fill'; fill.style.width = `${pct}%`;
  bar.append(fill); wrap.append(num, bar);
  return wrap;
}

// Unlike Memory (always sized against total host RAM), an instance's disk bar is only
// meaningful when IT has a quota set (devices.root.size) — most don't, since Incus disk
// devices are unlimited by default. No quota -> just the raw used bytes, no bar (nothing
// to be a percentage of).
function diskMetricEl(inst) {
  const wrap = document.createElement('div');
  const num = document.createElement('span'); num.className = 'metric-num'; num.textContent = inst.diskUsed ? fmtBytes(inst.diskUsed) : '—';
  const bar = document.createElement('div'); bar.className = 'metric-bar';
  const pct = inst.diskTotal ? Math.min(100, (inst.diskUsed / inst.diskTotal) * 100) : 0;
  const fill = document.createElement('div'); fill.className = 'metric-bar-fill'; fill.style.width = `${pct}%`;
  bar.append(fill); wrap.append(num, bar);
  return wrap;
}

// --- Instance details drawer ---------------------------------------------
function instanceTypeLabel(inst) {
  return inst.category === 'vm' ? 'Virtual Machine' : inst.category === 'oci' ? 'Docker OCI' : 'Container';
}

function setDrawerTab(tab) {
  selectedDrawerTab = tab;
  document.querySelectorAll('[data-drawer-tab]').forEach((button) => button.classList.toggle('active', button.dataset.drawerTab === tab));
  document.querySelectorAll('.drawer-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `drawer-panel-${tab}`));
  if (tab === 'metrics') renderDrawerMetrics();
  if (tab === 'activity') renderDrawerActivity();
  if (tab === 'logs') loadDrawerLogWorkspace();
  else stopDrawerLogFollow();
  if (tab === 'snapshots') loadDrawerSnapshots();
  if (tab !== 'logs' && tab !== 'snapshots') dashboardPoller.poke();
}

function renderDrawerMetrics() {
  if (!selectedInstance) return;
  const cpu = instanceCpuPct.get(selectedInstance.name);
  const history = drawerCpuHistory.get(selectedInstance.name) || [];
  $('#drawer-metric-cpu').textContent = cpu == null ? 'Waiting for sample…' : `${cpu.toFixed(1)}%`;
  drawSpark($('#drawer-cpu-spark'), history, 'var(--primary)');
  const total = dashboardHealth?.memoryTotal || 0;
  const used = selectedInstance.memory || 0;
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
  $('#drawer-memory').textContent = used ? fmtBytes(used) : 'No data';
  $('#drawer-memory-fill').style.width = `${pct}%`;
  $('#drawer-memory-note').textContent = total > 0 ? `${pct.toFixed(1)}% of host memory (${fmtBytes(total)})` : 'Waiting for host memory data…';
}

function renderDrawerActivity() {
  const list = $('#drawer-activity-list');
  if (!list || !selectedInstance) return;
  list.innerHTML = '';
  const needle = selectedInstance.name.toLowerCase();
  const matching = eventsLog.filter((event) => event.text.toLowerCase().includes(needle));
  if (!matching.length) {
    const li = document.createElement('li'); li.className = 'events-empty'; li.textContent = 'No activity for this instance during this session.';
    list.append(li); return;
  }
  for (const event of matching) {
    const li = document.createElement('li'); li.className = 'event-item';
    const icon = document.createElement('span'); icon.className = `event-icon ${event.kind}`;
    icon.textContent = event.kind === 'error' ? '!' : event.kind === 'success' ? '✓' : '•';
    const body = document.createElement('div');
    const text = document.createElement('span'); text.className = 'event-text'; text.textContent = event.text;
    const time = document.createElement('span'); time.className = 'event-time'; time.textContent = new Date(event.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    body.append(text, time); li.append(icon, body); list.append(li);
  }
}


const recoveryPurposeLabels = {
  software: 'Before installing software',
  upgrade: 'Before updating packages',
  configuration: 'Before configuration changes',
  network: 'Before networking changes',
  maintenance: 'Before maintenance',
  experiment: 'Before experimentation',
  baseline: 'Baseline / known-good state',
  custom: 'Custom recovery point',
};

function recoverySlug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 46) || 'recovery-point';
}

function recoverySnapshotName({ purpose, label, milestone = false }) {
  const prefix = milestone ? 'milestone' : purpose === 'baseline' ? 'baseline' : `before-${purpose || 'change'}`;
  return `${prefix}-${recoverySlug(label)}`.slice(0, 63).replace(/-+$/g, '');
}

function recoveryDisplayName(name) {
  const milestone = name.startsWith('milestone-');
  const prefixes = [
    ['milestone-', 'Milestone'], ['baseline-', 'Baseline'], ['before-software-', 'Before software installation'],
    ['before-upgrade-', 'Before package update'], ['before-configuration-', 'Before configuration change'],
    ['before-network-', 'Before network change'], ['before-maintenance-', 'Before maintenance'],
    ['before-experiment-', 'Before experiment'], ['before-custom-', 'Recovery point'], ['auto-', 'Automatic recovery point'],
  ];
  const match = prefixes.find(([prefix]) => name.startsWith(prefix));
  const remainder = match ? name.slice(match[0].length) : name;
  const label = remainder.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || name;
  return { title: label, type: match ? match[1] : 'Recovery point', milestone };
}

function relativeRecoveryTime(value) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return 'Unknown';
  const diff = Date.now() - time;
  const minutes = Math.max(0, Math.floor(diff / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function recoveryHealth(snapshots, schedule) {
  const newest = snapshots
    .map((snap) => new Date(snap.createdAt).getTime())
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0];
  const ageHours = newest ? (Date.now() - newest) / 3600000 : Infinity;
  let score = 0;
  if (snapshots.length) score += 25;
  if (snapshots.length >= 3) score += 10;
  if (ageHours <= 24) score += 40;
  else if (ageHours <= 72) score += 30;
  else if (ageHours <= 168) score += 18;
  else if (ageHours <= 336) score += 8;
  if (schedule?.schedule) score += 20;
  if (schedule?.expiry) score += 5;
  score = Math.min(100, score);
  const state = score >= 80 ? 'Protected' : score >= 55 ? 'Needs attention' : 'At risk';
  const detail = score >= 80
    ? 'Recent recovery points and automatic protection are in place.'
    : score >= 55
      ? 'Recovery is available, but recency or automatic protection can be improved.'
      : 'Create a recovery point and configure automatic protection before major changes.';
  return { score, state, detail, newest };
}

function recoveryConfidence(snapshots, schedule) {
  if (!snapshots.length) return { score: 0, label: 'No confidence yet' };
  let score = 25;
  const meaningful = snapshots.filter((snapshot) => snapshot.metadata?.label || !/^snapshot\d+$/i.test(snapshot.name));
  const milestones = snapshots.filter((snapshot) => snapshot.metadata?.milestone || snapshot.name.startsWith('milestone-') || snapshot.name.startsWith('baseline-'));
  const notes = snapshots.filter((snapshot) => snapshot.metadata?.notes);
  if (meaningful.length) score += 25;
  if (milestones.length) score += 25;
  if (notes.length) score += 15;
  if (schedule?.schedule) score += 10;
  score = Math.min(100, score);
  return { score, label: score >= 80 ? 'High confidence' : score >= 55 ? 'Moderate confidence' : 'Low confidence' };
}

function updateRecoveryNamePreview() {
  const purpose = $('#drawer-recovery-purpose')?.value || 'custom';
  const label = $('#drawer-snapshot-name')?.value.trim() || recoveryPurposeLabels[purpose];
  const milestone = !!$('#drawer-recovery-milestone')?.checked;
  const preview = $('#drawer-recovery-name-preview');
  if (preview) preview.textContent = recoverySnapshotName({ purpose, label, milestone });
}

function renderRecoveryHealth(snapshots, schedule) {
  const health = recoveryHealth(snapshots, schedule);
  $('#recovery-score-value').textContent = health.score;
  $('#recovery-status-title').textContent = health.state;
  $('#recovery-status-detail').textContent = health.detail;
  $('#recovery-last').textContent = health.newest ? relativeRecoveryTime(health.newest) : 'None';
  $('#recovery-automation').textContent = schedule?.schedule ? 'Enabled' : 'Not configured';
  $('#recovery-count').textContent = snapshots.length;
  const hero = $('#recovery-status-title')?.closest('.recovery-hero');
  if (hero) hero.dataset.health = health.score >= 80 ? 'good' : health.score >= 55 ? 'warn' : 'risk';
}

async function loadDrawerSnapshots({ force = false } = {}) {
  if (!selectedInstance || !currentServer) return;
  const key = `${currentServer}:${selectedInstance.name}`;
  if (!force && drawerSnapshotsLoadedFor === key && $('#drawer-snapshot-list')?.children.length) return;
  const list = $('#drawer-snapshot-list');
  const error = $('#drawer-snapshot-error');
  if (!list) return;
  error.textContent = '';
  list.innerHTML = '<p class="events-empty">Loading recovery points…</p>';
  try {
    const data = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/snapshots`);
    if (!selectedInstance || key !== `${currentServer}:${selectedInstance.name}`) return;
    const snapshots = (Array.isArray(data.snapshots) ? data.snapshots : [])
      .slice()
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    renderRecoveryHealth(snapshots, data.schedule || {});
    list.innerHTML = '';
    if (!snapshots.length) list.innerHTML = '<p class="events-empty">No recovery points yet. Create one before your next significant change.</p>';
    let currentDay = '';
    for (const snap of snapshots) {
      const day = snap.createdAt ? new Date(snap.createdAt).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : 'Unknown date';
      if (day !== currentDay) {
        currentDay = day;
        const heading = document.createElement('h4'); heading.className = 'recovery-day'; heading.textContent = day; list.append(heading);
      }
      const display = snap.metadata?.label ? { title: snap.metadata.label, type: snap.metadata.milestone ? 'Milestone' : (recoveryPurposeLabels[snap.metadata.purpose] || recoveryDisplayName(snap.name).type), milestone: !!snap.metadata.milestone } : recoveryDisplayName(snap.name);
      const card = document.createElement('article'); card.className = `drawer-snapshot-card recovery-point${display.milestone ? ' milestone' : ''}`;
      const marker = document.createElement('span'); marker.className = 'recovery-marker'; marker.textContent = display.milestone ? '★' : '●';
      const meta = document.createElement('div'); meta.className = 'recovery-point-meta';
      const type = document.createElement('span'); type.className = 'recovery-type'; type.textContent = display.type;
      const title = document.createElement('h4'); title.textContent = display.title;
      const detail = document.createElement('p');
      const parts = [relativeRecoveryTime(snap.createdAt), fmtDate(snap.createdAt) || 'Creation time unavailable'];
      if (snap.stateful) parts.push('Stateful');
      if (snap.expiresAt) parts.push(`Expires ${fmtDate(snap.expiresAt)}`);
      detail.textContent = parts.join(' · '); meta.append(type, title, detail);
      if (snap.metadata?.notes) { const note = document.createElement('p'); note.className = 'recovery-point-note'; note.textContent = snap.metadata.notes; meta.append(note); }
      const actions = document.createElement('div'); actions.className = 'drawer-snapshot-actions';
      actions.append(useBtn('Preview restore', () => previewDrawerRestore(snap)));
      actions.append(useBtn('Delete', () => deleteDrawerSnapshot(snap.name)));
      card.append(marker, meta, actions); list.append(card);
    }
    $('#drawer-schedule-value').value = data.schedule?.schedule || '';
    $('#drawer-schedule-expiry').value = data.schedule?.expiry || '';
    $('#drawer-schedule-pattern').value = data.schedule?.pattern || '';
    drawerSnapshotsLoadedFor = key;
    updateRecoveryNamePreview();
  } catch (e) {
    list.innerHTML = '<p class="events-empty">Unable to load recovery points.</p>';
    error.textContent = e.message;
  }
}

async function createRecoveryPoint(instanceName, { purpose = 'custom', label = 'Manual recovery point', milestone = false, notes = '' } = {}) {
  const name = recoverySnapshotName({ purpose, label, milestone });
  await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(instanceName)}/snapshots`, { name, purpose, label, milestone, notes });
  logEvent(`${instanceName}: created recovery point ${name}`, 'success');
  return name;
}

async function createDrawerSnapshot(event) {
  event.preventDefault();
  if (!selectedInstance) return;
  const purpose = $('#drawer-recovery-purpose').value;
  const label = $('#drawer-snapshot-name').value.trim();
  const milestone = $('#drawer-recovery-milestone').checked;
  const notes = $('#drawer-recovery-notes')?.value.trim() || '';
  if (!label) return;
  const button = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const name = await createRecoveryPoint(selectedInstance.name, { purpose, label, milestone, notes });
    $('#drawer-snapshot-name').value = '';
    $('#drawer-recovery-milestone').checked = false;
    if ($('#drawer-recovery-notes')) $('#drawer-recovery-notes').value = '';
    drawerSnapshotsLoadedFor = null;
    await loadDrawerSnapshots({ force: true });
    toast(`Recovery point ${name} created`, 'success');
  } catch (e) { $('#drawer-snapshot-error').textContent = e.message; toast(e.message, 'error'); }
  finally { button.disabled = false; updateRecoveryNamePreview(); }
}

let pendingRestoreSnapshot = null;
function previewDrawerRestore(snapshot) {
  if (!selectedInstance) return;
  pendingRestoreSnapshot = snapshot;
  const display = snapshot.metadata?.label ? { title: snapshot.metadata.label, type: snapshot.metadata.milestone ? 'Milestone' : (recoveryPurposeLabels[snapshot.metadata.purpose] || recoveryDisplayName(snapshot.name).type), milestone: !!snapshot.metadata.milestone } : recoveryDisplayName(snapshot.name);
  $('#recovery-restore-title').textContent = display.title;
  $('#recovery-restore-instance').textContent = selectedInstance.name;
  $('#recovery-restore-created').textContent = fmtDate(snapshot.createdAt) || 'Unknown';
  $('#recovery-restore-type').textContent = display.type;
  $('#recovery-restore-state').textContent = snapshot.stateful ? 'Includes running state' : 'Filesystem recovery point';
  $('#recovery-restore-dialog').showModal();
}

async function restoreDrawerSnapshot(snapshot) {
  if (!selectedInstance) return;
  const instanceName = selectedInstance.name;
  const button = $('#recovery-restore-confirm');
  button.disabled = true;
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(instanceName)}/snapshots/${encodeURIComponent(snapshot)}/restore`);
    logEvent(`${instanceName}: restored recovery point ${snapshot}`, 'success');
    toast(`Restored ${snapshot}`, 'success');
    $('#recovery-restore-dialog').close();
    await loadDrawerSnapshots({ force: true });
  } catch (e) { toast(e.message, 'error'); }
  finally { button.disabled = false; pendingRestoreSnapshot = null; }
}

async function deleteDrawerSnapshot(snapshot) {
  if (!selectedInstance || !(await confirmDialog(`Delete recovery point "${snapshot}"?`))) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/snapshots/${encodeURIComponent(snapshot)}`);
    logEvent(`${selectedInstance.name}: deleted recovery point ${snapshot}`, 'success');
    drawerSnapshotsLoadedFor = null;
    await loadDrawerSnapshots({ force: true });
    toast(`Deleted ${snapshot}`, 'success');
  } catch (e) { toast(e.message, 'error'); }
}

async function saveDrawerSnapshotSchedule(event) {
  event.preventDefault();
  if (!selectedInstance) return;
  const button = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('PUT', `/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/snapshot-schedule`, {
      schedule: $('#drawer-schedule-value').value.trim(),
      expiry: $('#drawer-schedule-expiry').value.trim(),
      pattern: $('#drawer-schedule-pattern').value.trim(),
    });
    logEvent(`${selectedInstance.name}: updated automatic recovery policy`, 'success');
    toast('Automatic protection policy saved', 'success');
    drawerSnapshotsLoadedFor = null;
    await loadDrawerSnapshots({ force: true });
  } catch (e) { $('#drawer-snapshot-error').textContent = e.message; toast(e.message, 'error'); }
  finally { button.disabled = false; }
}

function renderDrawerLogText() {
  const el = $('#drawer-log-content');
  if (!el) return;
  const query = ($('#drawer-log-search')?.value || '').trim().toLowerCase();
  const lines = drawerLogText.replace(/\r\n?/g, '\n').split('\n');
  const shown = query ? lines.filter((line) => line.toLowerCase().includes(query)) : lines;
  const text = shown.join('\n').trimEnd();
  el.textContent = text || (query ? 'No lines match this search.' : '(no log output)');
  $('#drawer-log-count').textContent = `${shown.filter((line) => line.length).length} line${shown.filter((line) => line.length).length === 1 ? '' : 's'}${query ? ' matched' : ''}`;
}

function setDrawerLogState(text) {
  const state = $('#drawer-log-state');
  if (state) state.textContent = text;
}

let drawerLogTabs = [];
let drawerLogActiveSource = 'console';

async function loadDrawerLogSources() {
  if (!selectedInstance || !currentServer) return;
  const key = `${currentServer}:${selectedInstance.name}`;
  if (drawerLogSourcesLoadedFor === key && drawerLogTabs.length) return;
  drawerLogTabs = [{ source: 'console', label: 'Console output' }];
  try {
    const result = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/logs`);
    if (Array.isArray(result.tabs) && result.tabs.length) drawerLogTabs = result.tabs;
  } catch { /* keep console fallback */ }
  drawerLogActiveSource = pickDefaultLogTab(drawerLogTabs, selectedInstance.status);
  renderLogTabs($('#drawer-log-tabs'), drawerLogTabs, drawerLogActiveSource, selectDrawerLogTab);
  drawerLogSourcesLoadedFor = key;
}

// Switching tabs starts a fresh view, mirroring the main Logs dialog's selectLogTab.
function selectDrawerLogTab(source) {
  drawerLogActiveSource = source;
  renderLogTabs($('#drawer-log-tabs'), drawerLogTabs, drawerLogActiveSource, selectDrawerLogTab);
  stopDrawerLogFollow();
  drawerLogText = '';
  loadDrawerLogs();
}

async function loadDrawerLogs({ append = false } = {}) {
  if (!selectedInstance || !currentServer) return;
  const instanceName = selectedInstance.name;
  const source = drawerLogActiveSource || 'console';
  setDrawerLogState('Loading…');
  $('#drawer-log-refresh').disabled = true;
  try {
    const result = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(instanceName)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(result.content || '');
    drawerLogText = append && source === 'console' ? drawerLogText + text : text;
    renderDrawerLogText();
    setDrawerLogState(`Loaded ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    const content = $('#drawer-log-content'); if (content) content.scrollTop = content.scrollHeight;
  } catch (error) {
    drawerLogText = `Error: ${error.message}`;
    renderDrawerLogText();
    setDrawerLogState('Load failed');
  } finally {
    $('#drawer-log-refresh').disabled = false;
    $('#drawer-log-follow').classList.toggle('hidden', source !== 'console');
  }
}

async function loadDrawerLogWorkspace() {
  if (!selectedInstance) return;
  await loadDrawerLogSources();
  await loadDrawerLogs();
}

function stopDrawerLogFollow() {
  if (drawerLogsWs) { try { drawerLogsWs.close(); } catch { /* ignore */ } drawerLogsWs = null; }
  drawerLogsConnecting = false;
  const button = $('#drawer-log-follow');
  if (button) button.textContent = 'Follow live';
  if (selectedDrawerTab === 'logs') setDrawerLogState('Ready');
}

async function toggleDrawerLogFollow() {
  if (drawerLogsWs) { stopDrawerLogFollow(); return; }
  if (drawerLogsConnecting || !selectedInstance) return;
  drawerLogsConnecting = true;
  setDrawerLogState('Connecting…');
  const instanceName = selectedInstance.name;
  let ticket;
  try {
    ({ ticket } = await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(instanceName)}/logs/follow`));
  } catch (error) {
    drawerLogsConnecting = false; setDrawerLogState('Connection failed'); toast(error.message, 'error'); return;
  }
  if (!selectedInstance || selectedInstance.name !== instanceName || selectedDrawerTab !== 'logs') { drawerLogsConnecting = false; return; }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${proto}://${location.host}/logs-follow?ticket=${ticket}`);
  socket.binaryType = 'arraybuffer'; drawerLogsWs = socket; drawerLogsConnecting = false;
  $('#drawer-log-follow').textContent = 'Stop following'; setDrawerLogState('Following live');
  const decoder = new TextDecoder();
  socket.onmessage = (event) => {
    if (drawerLogsWs !== socket) return;
    const chunk = typeof event.data === 'string' ? event.data : decoder.decode(new Uint8Array(event.data));
    drawerLogText += cleanLog(chunk); renderDrawerLogText();
    const content = $('#drawer-log-content'); if (content) content.scrollTop = content.scrollHeight;
  };
  socket.onclose = () => { if (drawerLogsWs === socket) { drawerLogsWs = null; $('#drawer-log-follow').textContent = 'Follow live'; setDrawerLogState('Follow stopped'); } };
}

function downloadDrawerLogs() {
  if (!selectedInstance) return;
  const source = drawerLogActiveSource || 'console';
  const blob = new Blob([drawerLogText], { type: 'text/plain;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${selectedInstance.name}-${source.replace(/[^A-Za-z0-9._-]+/g, '-')}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
  document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(link.href);
  toast('Log file prepared for download.', 'success');
}

function openInstanceDrawer(inst) {
  stopDrawerLogFollow();
  drawerLogText = '';
  drawerLogSourcesLoadedFor = null;
  drawerSnapshotsLoadedFor = null;
  selectedInstance = inst;
  const running = inst.status === 'Running';
  const icon = $('#drawer-instance-icon');
  icon.className = `inst-icon cat-${inst.category}`;
  icon.textContent = inst.category === 'vm' ? 'VM' : inst.category === 'oci' ? 'OC' : 'CT';
  $('#drawer-instance-name').textContent = inst.name;
  const status = $('#drawer-instance-status');
  status.className = `status-pill ${running ? 'running' : ''}`;
  status.textContent = inst.status;
  $('#drawer-instance-type').textContent = instanceTypeLabel(inst);
  $('#drawer-host').textContent = inst.host || 'Current host';
  $('#drawer-ip').textContent = inst.ipv4 || 'Not assigned';
  $('#drawer-image').textContent = inst.image || 'Unknown';
  const freshness = imageFreshnessCache[`${currentServer}:${inst.name}`];
  $('#drawer-image-freshness').textContent = (freshness && freshness.outdated) ? `→ newer build available (${freshness.latestSerial})` : '';
  $('#drawer-created').textContent = fmtDate(inst.createdAt) || 'Unknown';
  const cpu = instanceCpuPct.get(inst.name);
  $('#drawer-cpu').textContent = cpu == null ? 'No sample yet' : `${cpu.toFixed(1)}%`;
  const history = drawerCpuHistory.get(inst.name) || [];
  if (cpu != null) { history.push(cpu); if (history.length > 60) history.shift(); drawerCpuHistory.set(inst.name, history); }
  renderDrawerMetrics();
  renderDrawerActivity();
  renderDrawerConfidence(inst);
  renderRecommendationReview(null);
  setDrawerTab('overview');
  $('#drawer-primary-action').textContent = running ? 'Stop' : 'Start';
  $('#drawer-console').disabled = !running;
  const drawer = $('#instance-drawer');
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  $('#instance-drawer-backdrop').classList.remove('hidden');
  $('#instance-drawer-backdrop').setAttribute('aria-hidden', 'false');
  document.body.classList.add('drawer-open');
  setTimeout(() => $('#drawer-close')?.focus(), 0);
}

function closeInstanceDrawer() {
  stopDrawerLogFollow();
  const drawer = $('#instance-drawer');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  $('#instance-drawer-backdrop').classList.add('hidden');
  $('#instance-drawer-backdrop').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('drawer-open');
  selectedInstance = null;
}

function withSelectedInstance(fn) {
  if (selectedInstance) fn(selectedInstance);
}

// --- Row actions menu (replaces the old per-tile button row) -------------
let openMenuEl = null;
let openMenuFor = null;
function closeRowMenu() {
  if (openMenuEl) openMenuEl.remove();
  openMenuEl = null; openMenuFor = null;
}
function toggleRowMenu(inst, anchorBtn) {
  if (openMenuFor === inst.name) { closeRowMenu(); return; }
  closeRowMenu();
  const running = inst.status === 'Running';
  const menu = document.createElement('div'); menu.className = 'row-menu';
  const item = (label, fn, cls) => {
    const b = document.createElement('button'); b.type = 'button'; if (cls) b.className = cls;
    b.textContent = label; b.addEventListener('click', () => { closeRowMenu(); fn(); });
    menu.append(b);
  };
  item(running ? '■ Stop' : '▶ Start', () => running ? openProtectedAction(inst.name, 'stop') : act(inst.name, 'start'));
  if (running) item('⌘ Console', () => openConsole(inst.name));
  item('↻ Restart', () => openProtectedAction(inst.name, 'restart'));
  item('Recovery Center', () => openInstanceDrawer(inst) || setDrawerTab('snapshots'));
  item('⤓ Create Backup', () => createAnvilonixBackup(inst.name));
  if (inst.category === 'oci') item('Ports', () => openPorts(inst.name));
  item('Logs', () => openLogs(inst));
  item('Configure', () => openConfig(inst.name));
  if (clusterMembers.length) item('Migrate…', () => openMove([inst.name]));
  item('Delete', () => openProtectedAction(inst.name, 'delete'), 'danger');
  anchorBtn.parentElement.append(menu);
  openMenuFor = inst.name; openMenuEl = menu;
}
document.addEventListener('click', (e) => {
  if (openMenuEl && !openMenuEl.contains(e.target) && !e.target.closest('.row-menu-btn')) closeRowMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRowMenu(); });

let pendingProtectedAction = null;
function protectedActionLabel(action) {
  return action === 'delete' ? 'Before deleting instance' : action === 'restart' ? 'Before restart' : action === 'stop' ? 'Before stopping instance' : 'Before change';
}
function openProtectedAction(name, action) {
  pendingProtectedAction = { name, action };
  $('#protected-action-title').textContent = `${action[0].toUpperCase()}${action.slice(1)} ${name}`;
  $('#protected-action-copy').textContent = `A recovery point gives you a known place to return to before this ${action} operation.`;
  $('#protected-action-label').value = protectedActionLabel(action);
  $('#protected-action-dialog').showModal();
}
async function runProtectedAction(withRecovery) {
  const pending = pendingProtectedAction;
  if (!pending) return;
  const primary = $('#protected-action-confirm');
  const anyway = $('#protected-action-anyway');
  primary.disabled = anyway.disabled = true;
  try {
    if (withRecovery) {
      await createRecoveryPoint(pending.name, { purpose: 'maintenance', label: $('#protected-action-label').value.trim() || protectedActionLabel(pending.action) });
      toast('Recovery point created. Continuing operation…', 'success');
    }
    $('#protected-action-dialog').close();
    pendingProtectedAction = null;
    if (pending.action === 'delete') await del(pending.name, { confirmed: true });
    else await act(pending.name, pending.action);
  } catch (e) { toast(e.message, 'error'); }
  finally { primary.disabled = anyway.disabled = false; }
}

async function act(name, action) {
  markInstancePending(name, action);
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${name}/action`, { action });
    const verb = action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted';
    toast(`${name} ${action} request completed.`, 'success', 'Instance updated');
    logEvent(`Instance ${name} ${verb}`, 'success');
    await dashboardPoller.poke({ force: true });
  } catch (e) {
    toast(e.message, 'error');
    logEvent(`Failed to ${action} ${name}: ${e.message}`, 'error');
  } finally {
    clearInstancePending(name);
  }
}

// Triggers a real Anvilonix Backups export (off-source, and off-site too if
// the instance already has a schedule with a target) — distinct from the
// on-source "Recovery Center" snapshot above, which survives a bad config
// change but not a lost host or storage pool. Can run for a while on a large
// instance (same reasoning as Anvilonix's own "Back up now" button), so this
// just marks the row busy and reports via toast/log rather than blocking the UI.
async function createAnvilonixBackup(name) {
  const serverId = currentServer;
  setInstanceBusy(name, true);
  try {
    const endpoint = `/api/servers/${serverId}/instances/${encodeURIComponent(name)}/anvilonix-backup`;
    const options = await api('GET', endpoint);
    const destination = await chooseBackupDestination(name, options);
    if (!destination) return;
    // Anvilonix's trigger endpoint responds as soon as the backup starts
    // (not once it finishes) — a large instance's export can run well past
    // any reverse proxy's timeout, so waiting for completion here would
    // just trade one false "failed" for another. The real outcome shows up
    // in Anvilonix's own run history / status feed shortly after.
    await api('POST', endpoint, { destination });
    toast(`Backup of ${name} started — check Anvilonix's run history for the result.`, 'success', 'Backup started');
    logEvent(`Backup started for ${name}`, 'success');
  } catch (e) {
    toast(e.message, 'error');
    logEvent(`Failed to start backup for ${name}: ${e.message}`, 'error');
  } finally {
    setInstanceBusy(name, false);
  }
}

async function del(name, { confirmed = false } = {}) {
  if (!confirmed && !(await confirmDialog(`Delete instance "${name}"? If it's running it will be stopped first. This cannot be undone.`))) return;
  setInstanceBusy(name, true);
  try {
    await api('DELETE', `/api/servers/${currentServer}/instances/${name}`);
    toast(`${name} was deleted.`, 'success', 'Instance deleted');
    logEvent(`Instance ${name} deleted`, 'success');
    await dashboardPoller.poke({ force: true });
  } catch (e) {
    toast(e.message, 'error');
    logEvent(`Failed to delete ${name}: ${e.message}`, 'error');
    setInstanceBusy(name, false);
  }
}

let consoleWs = null, term = null, fitAddon = null, consoleOpen = false;

async function openConsole(name) {
  if (consoleOpen) return; // guard reentrancy (double-click / second instance before the modal opens)
  consoleOpen = true;
  let ticket;
  try { ({ ticket } = await api('POST', `/api/servers/${currentServer}/instances/${name}/console`)); }
  catch (e) { consoleOpen = false; await alertDialog(e.message); return; }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  consoleWs = new WebSocket(`${proto}://${location.host}/console?ticket=${ticket}`);
  consoleWs.binaryType = 'arraybuffer';
  term = new Terminal({ cursorBlink: true, fontFamily: 'monospace', fontSize: 13 });
  fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  $('#console-title').textContent = `Console — ${name}`;
  $('#console-dialog').showModal();
  term.open($('#term'));
  fitAddon.fit();
  const enc = new TextEncoder();
  term.onData((d) => { if (consoleWs && consoleWs.readyState === WebSocket.OPEN) consoleWs.send(enc.encode(d)); });
  consoleWs.onopen = () => { fitAddon.fit(); sendConsoleResize(); term.focus(); };
  consoleWs.onmessage = (e) => { term.write(new Uint8Array(e.data)); };
  consoleWs.onclose = () => { if (term) term.write('\r\n[connection closed]\r\n'); };
  window.addEventListener('resize', sendConsoleResize);
}

function sendConsoleResize() {
  if (!fitAddon || !term) return;
  fitAddon.fit();
  if (consoleWs && consoleWs.readyState === WebSocket.OPEN) {
    consoleWs.send(JSON.stringify({ resize: { cols: term.cols, rows: term.rows } }));
  }
}

// Single cleanup path — fires on the dialog's 'close' event, so Escape-key
// dismissal cleans up too (not just the Close button). Idempotent.
function closeConsole() {
  window.removeEventListener('resize', sendConsoleResize);
  if (consoleWs) { try { consoleWs.close(); } catch { /* ignore */ } consoleWs = null; }
  if (term) { try { term.dispose(); } catch { /* ignore */ } term = null; }
  fitAddon = null;
  consoleOpen = false;
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n <= 0) return '0';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

function barEl(label, used, total) {
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const wrap = document.createElement('div'); wrap.className = 'bar-wrap';
  const lab = document.createElement('div'); lab.className = 'bar-label';
  const l = document.createElement('span'); l.textContent = label;
  const r = document.createElement('span'); r.textContent = `${fmtBytes(used)} / ${fmtBytes(total)} (${pct}%)`;
  lab.append(l, r);
  const bar = document.createElement('div'); bar.className = 'bar';
  const fill = document.createElement('div'); fill.className = 'bar-fill'; fill.style.width = `${pct}%`;
  bar.append(fill);
  wrap.append(lab, bar);
  return wrap;
}


function renderTodaysFocus() {
  const list = $('#today-focus-list');
  const summary = $('#today-focus-summary');
  if (!list || !summary) return;

  const items = [];
  const add = (tone, icon, title, copy, action, handler) => items.push({ tone, icon, title, copy, action, handler });
  if (!currentServer || !serverOnline) {
    add('risk', '!', 'Environment unavailable', 'Select an environment or verify the Incus connection before making changes.');
  } else {
    const rows = typeof globalRecoveryRows !== 'undefined' ? globalRecoveryRows : [];
    if (rows.length) {
      const atRisk = rows.filter((r) => r.health.score < 45).length;
      const attention = rows.filter((r) => r.health.score >= 45 && r.health.score < 80).length;
      if (atRisk) add('risk', '🛡', `${atRisk} instance${atRisk === 1 ? '' : 's'} at recovery risk`, 'These systems have no dependable recent recovery point.', 'Open Recovery Center', openGlobalRecoveryCenter);
      else if (attention) add('warn', '🛡', `${attention} instance${attention === 1 ? '' : 's'} need recovery attention`, 'Review stale recovery points, schedules, or missing known-good milestones.', 'Review protection', openGlobalRecoveryCenter);
      else add('good', '✓', 'Recovery coverage looks healthy', 'Every evaluated instance has a recent place to return to.', 'View Recovery Center', openGlobalRecoveryCenter);
    } else {
      add('neutral', '🛡', 'Recovery evaluation pending', 'Recovery Center is still checking the protection status of this environment.', 'Check now', openGlobalRecoveryCenter);
    }

    const pools = dashboardHealth?.pools || [];
    const total = pools.reduce((sum, pool) => sum + (pool.total || 0), 0);
    const used = pools.reduce((sum, pool) => sum + (pool.used || 0), 0);
    const pct = total > 0 ? (used / total) * 100 : null;
    if (pct != null && pct >= 90) add('risk', '▥', `Storage is ${pct.toFixed(0)}% full`, 'Capacity is critical. Review pools before snapshots or workloads consume the remaining space.', 'Review storage', () => openResources('storage'));
    else if (pct != null && pct >= 75) add('warn', '▥', `Storage is ${pct.toFixed(0)}% full`, 'Capacity is trending high. Plan cleanup or expansion before it becomes urgent.', 'Review storage', () => openResources('storage'));
    else if (pct != null) add('good', '▥', 'Storage capacity is comfortable', `${pct.toFixed(0)}% of available pool capacity is currently used.`, 'View pools', () => openResources('storage'));

    const stopped = currentInstances.filter((instance) => instance.status !== 'Running').length;
    if (stopped) add('neutral', '■', `${stopped} instance${stopped === 1 ? ' is' : 's are'} stopped`, 'Confirm these systems are intentionally offline.', 'Show stopped', () => { attentionOnly = false; $('#attention-filter')?.classList.remove('active'); $('#instance-status-filter').value = 'stopped'; renderInstances(); document.querySelector('.instances-table-wrap')?.scrollIntoView({ block: 'nearest' }); });
    else add('good', '●', 'All instances are running', 'No unexpected stopped workloads were detected.');

    if (eventsLog.some((event) => event.kind === 'error')) add('warn', '!', 'Recent action needs review', 'At least one operation in this session reported an error. Check Recent Events for details.', 'View events', () => $('#events-list')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    else add('good', '✓', 'No recent operation errors', 'This session has not recorded a failed management action.');
  }

  list.innerHTML = '';
  for (const item of items.slice(0, 6)) {
    const card = document.createElement('article'); card.className = `focus-item ${item.tone}`;
    const icon = document.createElement('span'); icon.className = 'focus-icon'; icon.textContent = item.icon;
    const body = document.createElement('div');
    const title = document.createElement('strong'); title.textContent = item.title;
    const copy = document.createElement('p'); copy.textContent = item.copy;
    body.append(title, copy);
    if (item.action && item.handler) { const button = document.createElement('button'); button.type = 'button'; button.className = 'ghost'; button.textContent = item.action; button.addEventListener('click', item.handler); body.append(button); }
    card.append(icon, body); list.append(card);
  }
  const risk = items.filter((item) => item.tone === 'risk').length;
  const warning = items.filter((item) => item.tone === 'warn').length;
  summary.textContent = risk ? `${risk} urgent item${risk === 1 ? '' : 's'} should be reviewed before significant changes.` : warning ? `${warning} item${warning === 1 ? '' : 's'} worth reviewing today.` : 'Your infrastructure looks healthy. No urgent action is recommended.';
  renderAttentionLine(items);
}

function renderAttentionLine(items) {
  const line = $('#attention-line');
  if (!line) return;
  const urgent = items.filter((item) => item.tone === 'risk' || item.tone === 'warn');
  line.replaceChildren();
  if (!urgent.length) { line.classList.add('is-clear'); return; }
  line.classList.remove('is-clear');
  const text = document.createElement('span');
  text.textContent = urgent.map((item) => item.title).join(' · ');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ghost';
  button.textContent = 'Show';
  button.addEventListener('click', () => {
    attentionOnly = true;
    const filter = $('#attention-filter');
    filter?.classList.add('active');
    filter?.setAttribute('aria-pressed', 'true');
    if ($('#instance-status-filter')) $('#instance-status-filter').value = 'all';
    renderInstances();
    document.querySelector('.instances-table-wrap')?.scrollIntoView({ block: 'nearest' });
  });
  line.append(text, button);
}

// --- Live dashboard metrics (CPU derived from instance deltas, mem/storage from /health) --
let dashboardHealth = null; // last /health response
let dashboardResourcesCount = { networks: 0, pools: 0 };
let localImagesCount = 0;
let prevCpuSample = null; // { t, byName: Map(name -> cpu ns) }
let instanceCpuPct = new Map(); // name -> % of one core (last computed)
let cpuHistory = [], memHistory = [], storageHistory = [];

function pushSample(arr, val) { arr.push(val); if (arr.length > 60) arr.shift(); }

function resetMetrics() {
  cpuHistory = []; memHistory = []; storageHistory = [];
  prevCpuSample = null; instanceCpuPct = new Map(); dashboardHealth = null;
  renderResourceUsage();
}

function recordCpuSample(instances, { render = true } = {}) {
  const now = Date.now();
  const byName = new Map(instances.map((i) => [i.name, i.cpu || 0]));
  if (prevCpuSample && dashboardHealth && dashboardHealth.cpuThreads > 0) {
    const elapsedMs = now - prevCpuSample.t;
    if (elapsedMs > 250) {
      const elapsedNs = elapsedMs * 1e6;
      let usedNs = 0;
      for (const inst of instances) {
        const prev = prevCpuSample.byName.get(inst.name);
        if (prev == null || inst.cpu < prev) { instanceCpuPct.delete(inst.name); continue; }
        const deltaNs = inst.cpu - prev;
        const pct = (deltaNs / elapsedNs) * 100;
        instanceCpuPct.set(inst.name, pct);
        const history = drawerCpuHistory.get(inst.name) || [];
        history.push(pct); if (history.length > 60) history.shift(); drawerCpuHistory.set(inst.name, history);
        usedNs += deltaNs;
      }
      const coresUsed = usedNs / elapsedNs;
      pushSample(cpuHistory, Math.min(100, (coresUsed / dashboardHealth.cpuThreads) * 100));
      if (render) renderResourceUsage();
      if (render && selectedInstance) {
        const fresh = instances.find((item) => item.name === selectedInstance.name);
        if (fresh) selectedInstance = fresh;
        renderDrawerMetrics();
      }
    }
  }
  prevCpuSample = { t: now, byName };
}

function recordHealthSample(health) {
  if (!health) return;
  const memPct = health.memoryTotal > 0 ? (health.memoryUsed / health.memoryTotal) * 100 : 0;
  const totalStorage = (health.pools || []).reduce((sum, pool) => sum + (pool.total || 0), 0);
  const usedStorage = (health.pools || []).reduce((sum, pool) => sum + (pool.used || 0), 0);
  const storagePct = totalStorage > 0 ? (usedStorage / totalStorage) * 100 : 0;
  pushSample(memHistory, memPct);
  pushSample(storageHistory, storagePct);
}

function shouldPollDashboard() {
  const main = document.querySelector('.workspace main');
  if (!currentServer || !main) return false;
  if (['fleet-mode', 'cluster-mode', 'recovery-mode', 'jarvis-mode', 'center-mode'].some((mode) => main.classList.contains(mode))) return false;
  const readingDetail = document.body.classList.contains('drawer-open') && (selectedDrawerTab === 'logs' || selectedDrawerTab === 'snapshots');
  return !readingDetail;
}

const dashboardPoller = createDashboardPoller({
  refresh: loadDashboardSnapshot,
  shouldPoll: shouldPollDashboard,
  isHidden: () => document.hidden,
  schedule: (fn, delay) => setTimeout(fn, delay),
  cancel: (handle) => clearTimeout(handle),
  now: () => Date.now(),
});

function refreshForServerChange() {
  dashboardPoller.restart({ force: true });
}

let alertTimer = null;
function startAlertPolling() {
  loadAlerts();
  if (!alertTimer) alertTimer = setInterval(loadAlerts, 10_000);
}
function stopAlertPolling() {
  if (!alertTimer) return;
  clearInterval(alertTimer);
  alertTimer = null;
}

function sparklinePoints(values, w, h) {
  const n = values.length;
  if (n < 2) return '';
  const stepX = w / (n - 1);
  return values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${(i * stepX).toFixed(1)},${(h - Math.max(0, Math.min(100, v)) / 100 * h).toFixed(1)}`).join(' ');
}
function drawSpark(svgEl, values, color) {
  if (!svgEl) return;
  svgEl.innerHTML = '';
  if (values.length < 2) return;
  const w = 300, h = 60;
  const linePath = sparklinePoints(values, w, h);
  const areaPath = `${linePath} L ${w},${h} L 0,${h} Z`;
  const ns = 'http://www.w3.org/2000/svg';
  const area = document.createElementNS(ns, 'path');
  area.setAttribute('d', areaPath);
  area.setAttribute('style', `fill:${color};opacity:.14;stroke:none`);
  const line = document.createElementNS(ns, 'path');
  line.setAttribute('d', linePath);
  line.setAttribute('style', `fill:none;stroke:${color};stroke-width:2`);
  svgEl.append(area, line);
}

function renderResourceUsage() {
  const cpuVal = cpuHistory.length ? cpuHistory[cpuHistory.length - 1] : null;
  const memVal = memHistory.length ? memHistory[memHistory.length - 1] : null;
  const stoVal = storageHistory.length ? storageHistory[storageHistory.length - 1] : null;
  $('#ru-cpu-value').textContent = cpuVal == null ? '–' : `${cpuVal.toFixed(1)}%`;
  $('#ru-memory-value').textContent = memVal == null ? '–' : `${memVal.toFixed(1)}%`;
  $('#ru-storage-value').textContent = stoVal == null ? '–' : `${stoVal.toFixed(1)}%`;
  drawSpark($('#ru-cpu-spark'), cpuHistory, 'var(--primary)');
  drawSpark($('#ru-memory-spark'), memHistory, 'var(--vm-accent)');
  drawSpark($('#ru-storage-spark'), storageHistory, 'var(--success)');
}

function renderStatus() {
  const list = $('#status-list');
  if (!list) return;
  list.innerHTML = '';
  const row = (key, val, dot) => {
    const r = document.createElement('div'); r.className = 'status-row';
    const k = document.createElement('span'); k.className = 'status-key';
    if (dot) { const d = document.createElement('span'); d.className = `status-dot ${dot === 'offline' ? 'offline' : ''}`; k.append(d); }
    k.append(document.createTextNode(key));
    const v = document.createElement('span'); v.className = 'status-val'; v.textContent = val;
    r.append(k, v);
    return r;
  };
  const serverName = servers.find((s) => s.id === currentServer)?.name || '—';
  list.append(row(serverName, currentServer ? (serverOnline ? 'Online' : 'Offline') : '—', currentServer ? (serverOnline ? 'online' : 'offline') : null));
  list.append(row('Incus Version', (dashboardHealth && dashboardHealth.version) || '—'));
  list.append(row('Total Instances', String(currentInstances.length)));
  list.append(row('Running', String(currentInstances.filter((i) => i.status === 'Running').length)));
  list.append(row('Stopped', String(currentInstances.filter((i) => i.status !== 'Running').length)));
  list.append(row('Total Images', String(localImagesCount)));
  list.append(row('Networks', String(dashboardResourcesCount.networks)));
  list.append(row('Storage Pools', String(dashboardResourcesCount.pools)));
}

let resourcesData = { networks: [], pools: [], profiles: [] };
let rtab = 'networks';
async function openResources(tab = 'networks') {
  if (!currentServer) { alertDialog('Select a server first.'); return; }
  rtab = tab; setRtab();
  $('#resources-dialog').showModal();
  $('#resources-status').textContent = 'Loading…';
  try { resourcesData = await api('GET', `/api/servers/${currentServer}/resources`); $('#resources-status').textContent = ''; }
  catch (e) { $('#resources-status').textContent = `Error: ${e.message}`; resourcesData = { networks: [], pools: [], profiles: [] }; }
  renderResources();
}
function setRtab() { for (const t of ['networks', 'storage', 'profiles']) $(`#rtab-${t}`).classList.toggle('active', rtab === t); }

function typeForTab(t) { return t === 'storage' ? 'storage-pools' : t; }
const TYPE_LABEL = { profiles: 'profile', networks: 'network', 'storage-pools': 'pool' };
const RESOURCE_TEMPLATES = {
  profiles: { name: '', description: '', config: {}, devices: {} },
  networks: { name: '', type: 'bridge', description: '', config: { 'ipv4.address': 'auto', 'ipv4.nat': 'true' } },
  'storage-pools': { name: '', driver: 'dir', description: '', config: {} },
};

let poolSchemas = null;              // { drivers, schemas }
let poolEditState = null;            // { mode, name, driver, existing }
let poolClusterMembers = [];         // member names when clustered

async function ensurePoolSchemas() {
  if (!poolSchemas) poolSchemas = await api('GET', '/api/storage-pool-schemas');
  return poolSchemas;
}

async function openPoolEditor(mode, name = null) {
  await ensurePoolSchemas();
  poolClusterMembers = [];
  try { const cl = await api('GET', `/api/servers/${currentServer}/cluster`); if (cl.enabled) poolClusterMembers = (cl.members || []).map((m) => m.name); } catch { /* standalone */ }
  let existing = null; let driver = poolSchemas.drivers[0];
  let perMemberExisting = {};
  if (mode === 'edit') {
    existing = await api('GET', `/api/servers/${currentServer}/storage-pools/${encodeURIComponent(name)}`);
    driver = existing.driver || driver;
    const schema = poolSchemas.schemas[driver];
    // Only fetched when there's actually a resizable per-member field to show — the
    // cluster-wide GET above has no `size`/`source` in its merged view (those can differ
    // per member), so editing size on a clustered pool needs each member's OWN config.
    if (poolClusterMembers.length && schema && schema.perMember.includes('size')) {
      const entries = await Promise.all(poolClusterMembers.map(async (m) => {
        try { return [m, await api('GET', `/api/servers/${currentServer}/storage-pools/${encodeURIComponent(name)}?target=${encodeURIComponent(m)}`)]; }
        catch { return [m, null]; }
      }));
      perMemberExisting = Object.fromEntries(entries);
    }
  }
  poolEditState = { mode, name, driver, existing, perMemberExisting };
  $('#pool-ed-title').textContent = mode === 'edit' ? `Edit pool ${name}` : 'New storage pool';
  const sel = $('#pool-ed-driver');
  sel.innerHTML = poolSchemas.drivers.map((d) => `<option value="${d}">${d}</option>`).join('');
  sel.value = driver; sel.disabled = mode === 'edit';           // driver immutable on edit
  $('#pool-ed-name').value = mode === 'edit' ? name : '';
  $('#pool-ed-name').disabled = mode === 'edit';                // name immutable
  $('#pool-ed-desc').value = existing ? (existing.description || '') : '';
  $('#pool-ed-raw').value = '';
  $('#pool-ed-error').textContent = '';
  renderPoolFields();
  $('#pool-editor-dialog').showModal();
}

function renderPoolFields() {
  const { mode, existing } = poolEditState;
  const driver = $('#pool-ed-driver').value;
  poolEditState.driver = driver;
  const schema = poolSchemas.schemas[driver];
  const cfg = (existing && existing.config) || {};
  const clustered = poolClusterMembers.length > 0 && schema.perMember.length > 0;
  const shared = schema.fields.filter((f) => !(clustered && f.perMember));
  $('#pool-ed-fields').innerHTML = shared.map((f) => {
    const val = cfg[f.key] ?? (f.default ?? '');
    const locked = mode === 'edit' && f.immutable ? 'disabled' : '';
    if (f.type === 'bool') return `<label class="pool-f"><input type="checkbox" data-pk="${f.key}" ${String(val) === 'true' ? 'checked' : ''} ${locked}/> ${escapeHtml(f.label)}</label>`;
    return `<label class="pool-f"><span>${escapeHtml(f.label)}${f.required ? ' *' : ''}</span><input data-pk="${f.key}" type="${f.type === 'number' ? 'number' : 'text'}" value="${String(val).replace(/"/g, '&quot;')}" placeholder="${(f.help || '').replace(/"/g, '&quot;')}" ${locked}/></label>`;
  }).join('');
  const pm = $('#pool-ed-permember');
  if (clustered && mode !== 'edit') {
    pm.innerHTML = `<h4>Per-member (${schema.perMember.join(', ')})</h4>` + poolClusterMembers.map((m) => `<div class="snap-row pm-row" data-member="${escapeHtml(m)}"><strong>${escapeHtml(m)}</strong>` + schema.perMember.map((k) => `<label>${k} <input data-pm="${k}" /></label>`).join('') + `</div>`).join('');
  } else if (clustered && mode === 'edit' && schema.perMember.includes('size')) {
    // Source is intentionally NOT editable here (stays immutable everywhere) — this
    // block exists purely to grow each member's size, one member at a time, since a
    // pool's size (like source) can differ per member and Incus can only grow it, never
    // shrink it.
    const existingByMember = poolEditState.perMemberExisting || {};
    pm.innerHTML = `<h4>Per-member size</h4><p class="muted pm-size-note">Incus can only grow a loop-backed pool's size, never shrink it. A member with no size reported has a real device/dataset with no Incus-managed size to grow.</p>` + poolClusterMembers.map((m) => {
      const mCfg = (existingByMember[m] && existingByMember[m].config) || {};
      // `source` is populated by Incus for EVERY pool, loop-file or real device — it's
      // literally the loop file's own path (e.g. /var/lib/incus/disks/default.img) when
      // the pool IS loop-backed, so its presence can't be used to tell the two apart.
      // `size` is the real signal: Incus only reports/accepts it for loop-backed pools.
      const curSize = mCfg.size || '';
      const resizable = !!curSize;
      const disabled = resizable ? '' : 'disabled';
      const help = resizable ? `current: ${escapeHtml(curSize)}` : `${mCfg.source ? `source: ${escapeHtml(mCfg.source)} — ` : ''}no Incus-managed size to grow`;
      return `<div class="snap-row pm-row" data-member="${escapeHtml(m)}" data-current-size="${escapeHtml(curSize)}"><strong>${escapeHtml(m)}</strong><label>Size <input data-pm-size value="${escapeHtml(curSize)}" placeholder="e.g. 50GiB" ${disabled}/></label><span class="muted pm-size-help">${help}</span></div>`;
    }).join('');
  } else { pm.innerHTML = ''; }
}

async function savePool() {
  const { mode, name } = poolEditState;
  const driver = $('#pool-ed-driver').value;
  const values = {};
  document.querySelectorAll('#pool-ed-fields [data-pk]').forEach((el) => { values[el.dataset.pk] = el.type === 'checkbox' ? el.checked : el.value; });
  const description = $('#pool-ed-desc').value;
  // Destructive-device guard: a source under /dev/ makes Incus ERASE and reformat that
  // device. Only relevant on create (source is immutable/locked on edit).
  if (mode !== 'edit') {
    const devs = [];
    if (typeof values.source === 'string' && values.source.trim().startsWith('/dev/')) devs.push(`shared: ${values.source.trim()}`);
    document.querySelectorAll('#pool-ed-permember .pm-row').forEach((row) => {
      const el = row.querySelector('[data-pm="source"]');
      const v = el && el.value.trim();
      if (v && v.startsWith('/dev/')) devs.push(`${row.dataset.member}: ${v}`);
    });
    if (devs.length && !(await confirmDialog(`This will ERASE and reformat these block devices — all data on them will be lost:\n\n${devs.join('\n')}\n\nContinue?`))) return;
  }
  try {
    if (mode === 'edit') {
      // Only send the members whose size input actually changed from what was loaded —
      // an unchanged input is a no-op the server would accept anyway, but there's no
      // reason to issue an extra Incus call for it.
      const perMemberSize = {};
      document.querySelectorAll('#pool-ed-permember .pm-row').forEach((row) => {
        const input = row.querySelector('[data-pm-size]');
        if (!input || input.disabled) return;
        const newSize = input.value.trim();
        if (newSize && newSize !== (row.dataset.currentSize || '')) perMemberSize[row.dataset.member] = newSize;
      });
      await api('PUT', `/api/servers/${currentServer}/storage-pools/${encodeURIComponent(name)}`, { driver, description, values, perMemberSize });
    } else {
      // In a cluster, EVERY driver needs the per-member "pending" step first — even ceph,
      // which has no per-member fields. So when clustered, send one perMember entry per
      // member (carrying any per-member row values; empty for ceph). Non-cluster → [].
      const rows = {};
      document.querySelectorAll('#pool-ed-permember .pm-row').forEach((row) => {
        const mv = {}; row.querySelectorAll('[data-pm]').forEach((el) => { mv[el.dataset.pm] = el.value; });
        rows[row.dataset.member] = mv;
      });
      const perMember = poolClusterMembers.map((m) => ({ target: m, values: rows[m] || {} }));
      await api('POST', `/api/servers/${currentServer}/storage-pools`, { driver, name: $('#pool-ed-name').value, description, values, perMember });
    }
    $('#pool-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#pool-ed-error').textContent = e.message; }
}

let netSchemas = null;
let netEditState = null;
let netClusterMembers = [];

async function ensureNetSchemas() { if (!netSchemas) netSchemas = await api('GET', '/api/network-schemas'); return netSchemas; }

async function openNetworkEditor(mode, name = null) {
  await ensureNetSchemas();
  netClusterMembers = [];
  try { const cl = await api('GET', `/api/servers/${currentServer}/cluster`); if (cl.enabled) netClusterMembers = (cl.members || []).map((m) => m.name); } catch { /* standalone */ }
  let existing = null; let type = netSchemas.types[0];
  if (mode === 'edit') { existing = await api('GET', `/api/servers/${currentServer}/networks/${encodeURIComponent(name)}`); type = existing.type || type; }
  netEditState = { mode, name, type, existing };
  $('#net-ed-title').textContent = mode === 'edit' ? `Edit network ${name}` : 'New network';
  const sel = $('#net-ed-type');
  sel.innerHTML = netSchemas.types.map((t) => `<option value="${t}">${t}</option>`).join('');
  sel.value = type; sel.disabled = mode === 'edit';
  $('#net-ed-name').value = mode === 'edit' ? name : ''; $('#net-ed-name').disabled = mode === 'edit';
  $('#net-ed-desc').value = existing ? (existing.description || '') : '';
  $('#net-ed-error').textContent = '';
  renderNetworkFields();
  $('#network-editor-dialog').showModal();
}

function renderNetworkFields() {
  const { mode, existing } = netEditState;
  const type = $('#net-ed-type').value; netEditState.type = type;
  const schema = netSchemas.schemas[type];
  const cfg = (existing && existing.config) || {};
  const clustered = netClusterMembers.length > 0 && schema.perMember.length > 0;
  const shared = schema.fields.filter((f) => !(clustered && f.perMember));
  $('#net-ed-fields').innerHTML = shared.map((f) => {
    const val = cfg[f.key] ?? (f.default ?? '');
    const locked = mode === 'edit' && f.immutable ? 'disabled' : '';
    if (f.type === 'bool') return `<label class="pool-f"><input type="checkbox" data-nk="${f.key}" ${String(val) === 'true' ? 'checked' : ''} ${locked}/> ${escapeHtml(f.label)}</label>`;
    return `<label class="pool-f"><span>${escapeHtml(f.label)}${f.required ? ' *' : ''}</span><input data-nk="${f.key}" type="${f.type === 'number' ? 'number' : 'text'}" value="${String(val).replace(/"/g, '&quot;')}" placeholder="${(f.help || '').replace(/"/g, '&quot;')}" ${locked}/></label>`;
  }).join('');
  const pm = $('#net-ed-permember');
  if (clustered && mode !== 'edit') {
    pm.innerHTML = `<h4>Per-member (${schema.perMember.join(', ')})</h4>` + netClusterMembers.map((m) => `<div class="snap-row pm-row" data-member="${escapeHtml(m)}"><strong>${escapeHtml(m)}</strong>` + schema.perMember.map((k) => `<label>${k} <input data-pm="${k}" /></label>`).join('') + `</div>`).join('');
  } else { pm.innerHTML = ''; }
}

async function saveNetwork() {
  const { mode, name } = netEditState;
  const type = $('#net-ed-type').value;
  const values = {};
  document.querySelectorAll('#net-ed-fields [data-nk]').forEach((el) => { values[el.dataset.nk] = el.type === 'checkbox' ? el.checked : el.value; });
  const description = $('#net-ed-desc').value;
  try {
    if (mode === 'edit') {
      await api('PUT', `/api/servers/${currentServer}/networks/${encodeURIComponent(name)}`, { type, description, values });
    } else {
      const rows = {};
      document.querySelectorAll('#net-ed-permember .pm-row').forEach((row) => { const mv = {}; row.querySelectorAll('[data-pm]').forEach((el) => { mv[el.dataset.pm] = el.value; }); rows[row.dataset.member] = mv; });
      const perMember = netClusterMembers.map((m) => ({ target: m, values: rows[m] || {} }));
      await api('POST', `/api/servers/${currentServer}/networks`, { type, name: $('#net-ed-name').value, description, values, perMember });
    }
    $('#network-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#net-ed-error').textContent = e.message; }
}

let profileSchema = null;
let profEditState = null;
let profResourceOptions = { pools: [], networks: [] }; // installed pools/networks for device dropdowns

async function ensureProfileSchema() { if (!profileSchema) profileSchema = await api('GET', '/api/profile-schema'); return profileSchema; }
function profDeviceTypeKnown(t) { return profileSchema.deviceTypes.includes(t); }

function kvRow(k = '', v = '') {
  return `<div class="snap-row kv-row"><input class="kv-k" placeholder="key" value="${String(k).replace(/"/g, '&quot;')}"/><input class="kv-v" placeholder="value" value="${String(v).replace(/"/g, '&quot;')}"/><button type="button" class="ghost compact kv-del">✕</button></div>`;
}

function renderDeviceCard(name = '', type = 'nic', values = {}) {
  const schema = profileSchema.deviceSchemas[type];
  const typeOpts = [...profileSchema.deviceTypes, 'raw'].map((t) => `<option value="${t}" ${t === type ? 'selected' : ''}>${t}</option>`).join('');
  let fieldsHtml;
  if (schema) {
    fieldsHtml = schema.fields.map((f) => {
      const val = values[f.key] ?? '';
      if (f.optionsFrom) {
        // dropdown of installed resources (pools/networks); keep the current value even if it's gone
        const names = profResourceOptions[f.optionsFrom] || [];
        const all = [...new Set(['', ...names, ...(val ? [String(val)] : [])])];
        return `<label>${escapeHtml(f.label)}${f.required ? ' *' : ''}<select data-dk="${f.key}">${all.map((o) => `<option value="${escapeHtml(o)}" ${String(val) === o ? 'selected' : ''}>${escapeHtml(o) || '—'}</option>`).join('')}</select></label>`;
      }
      if (f.type === 'select') return `<label>${escapeHtml(f.label)}<select data-dk="${f.key}">${(f.options || []).map((o) => `<option value="${o}" ${String(val) === o ? 'selected' : ''}>${o || '—'}</option>`).join('')}</select></label>`;
      return `<label>${escapeHtml(f.label)}${f.required ? ' *' : ''}<input data-dk="${f.key}" value="${String(val).replace(/"/g, '&quot;')}" placeholder="${(f.help || '').replace(/"/g, '&quot;')}"/></label>`;
    }).join('');
  } else {
    const raw = Object.entries(values).filter(([k]) => k !== 'type');
    fieldsHtml = `<label>Device type <input data-draw-type value="${escapeHtml(type === 'raw' ? '' : type)}" placeholder="e.g. unix-char"/></label><div class="draw-kv">${(raw.length ? raw.map(([k, v]) => kvRow(k, v)) : [kvRow()]).join('')}</div><button type="button" class="ghost compact draw-add">+ key</button>`;
  }
  return `<div class="device-card" data-dtype="${type}"><div class="snap-row"><label>Name <input class="dev-name" value="${String(name).replace(/"/g, '&quot;')}" placeholder="e.g. eth0, root"/></label><label>Type <select class="dev-type">${typeOpts}</select></label><button type="button" class="ghost compact danger dev-del">Remove</button></div><div class="dev-fields">${fieldsHtml}</div></div>`;
}

async function openProfileEditor(mode, name = null) {
  await ensureProfileSchema();
  try {
    const r = await api('GET', `/api/servers/${currentServer}/resources`);
    profResourceOptions = { pools: (r.pools || []).map((p) => p.name), networks: (r.networks || []).map((n) => n.name) };
  } catch { profResourceOptions = { pools: [], networks: [] }; }
  let existing = null;
  if (mode === 'edit') existing = await api('GET', `/api/servers/${currentServer}/profiles/${encodeURIComponent(name)}`);
  profEditState = { mode, name };
  $('#prof-ed-title').textContent = mode === 'edit' ? `Edit profile ${name}` : 'New profile';
  $('#prof-ed-name').value = mode === 'edit' ? name : ''; $('#prof-ed-name').disabled = mode === 'edit';
  $('#prof-ed-desc').value = existing?.description || '';
  const cfg = existing?.config || {};
  $('#prof-ed-cpu').value = cfg['limits.cpu'] || '';
  $('#prof-ed-mem').value = cfg['limits.memory'] || '';
  $('#prof-ed-ci-userdata').value = cfg['cloud-init.user-data'] || '';
  $('#prof-ed-ci-vendordata').value = cfg['cloud-init.vendor-data'] || '';
  $('#prof-ed-ci-networkconfig').value = cfg['cloud-init.network-config'] || '';
  const curated = profileSchema.config.curated; const prot = profileSchema.config.protectedPrefixes;
  const adv = Object.entries(cfg).filter(([k]) => !curated.includes(k) && !prot.some((p) => k.startsWith(p)));
  $('#prof-ed-config').innerHTML = adv.map(([k, v]) => kvRow(k, v)).join('');
  $('#prof-ed-devices').innerHTML = Object.entries(existing?.devices || {}).map(([dn, d]) => renderDeviceCard(dn, profDeviceTypeKnown(d.type) ? d.type : 'raw', d)).join('');
  $('#prof-ed-error').textContent = '';
  $('#profile-editor-dialog').showModal();
}

function collectDevices() {
  const list = [];
  document.querySelectorAll('#prof-ed-devices .device-card').forEach((card) => {
    const dname = card.querySelector('.dev-name').value.trim();
    let type = card.querySelector('.dev-type').value;
    const values = {};
    card.querySelectorAll('[data-dk]').forEach((el) => { if (el.value !== '') values[el.dataset.dk] = el.value; });
    const rawType = card.querySelector('[data-draw-type]');
    if (rawType) { type = rawType.value.trim() || 'none'; card.querySelectorAll('.draw-kv .kv-row').forEach((r) => { const k = r.querySelector('.kv-k').value.trim(); const v = r.querySelector('.kv-v').value; if (k) values[k] = v; }); }
    list.push({ name: dname, type, values });
  });
  return list;
}

async function saveProfile() {
  const { mode, name } = profEditState;
  const config = {};
  document.querySelectorAll('#prof-ed-config .kv-row').forEach((r) => { const k = r.querySelector('.kv-k').value.trim(); const v = r.querySelector('.kv-v').value; if (k) config[k] = v; });
  const body = {
    description: $('#prof-ed-desc').value, cpu: $('#prof-ed-cpu').value, memory: $('#prof-ed-mem').value,
    cloudInitUserData: $('#prof-ed-ci-userdata').value, cloudInitVendorData: $('#prof-ed-ci-vendordata').value, cloudInitNetworkConfig: $('#prof-ed-ci-networkconfig').value,
    config, devices: collectDevices(),
  };
  try {
    if (mode === 'edit') await api('PUT', `/api/servers/${currentServer}/profiles/${encodeURIComponent(name)}`, body);
    else await api('POST', `/api/servers/${currentServer}/profiles`, { name: $('#prof-ed-name').value, ...body });
    $('#profile-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#prof-ed-error').textContent = e.message; }
}

let editorState = null; // { type, mode:'new'|'edit', name }
function openResourceEditor(type, mode, name, obj) {
  editorState = { type, mode, name };
  $('#reditor-title').textContent = `${mode === 'new' ? 'New' : 'Edit'} ${TYPE_LABEL[type]}`;
  $('#reditor-json').value = JSON.stringify(obj, null, 2);
  $('#reditor-error').textContent = '';
  $('#resource-editor-dialog').showModal();
}
function newResource() {
  if (rtab === 'storage') return openPoolEditor('new');
  if (rtab === 'networks') return openNetworkEditor('new');
  if (rtab === 'profiles') return openProfileEditor('new');
  const type = typeForTab(rtab); openResourceEditor(type, 'new', null, RESOURCE_TEMPLATES[type]);
}
async function editResource(type, name) {
  if (type === 'storage-pools') return openPoolEditor('edit', name);
  if (type === 'networks') return openNetworkEditor('edit', name);
  if (type === 'profiles') return openProfileEditor('edit', name);
  let obj;
  try { obj = await api('GET', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`); }
  catch (e) { await alertDialog(e.message); return; }
  const edit = { description: obj.description || '', config: obj.config || {} };
  if (type === 'profiles') edit.devices = obj.devices || {};
  openResourceEditor(type, 'edit', name, edit);
}
async function saveResource() {
  let body;
  try { body = JSON.parse($('#reditor-json').value); }
  catch (e) { $('#reditor-error').textContent = `Invalid JSON: ${e.message}`; return; }
  const { type, mode, name } = editorState;
  try {
    if (mode === 'new') await api('POST', `/api/servers/${currentServer}/${type}`, body);
    else await api('PUT', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`, body);
    $('#resource-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#reditor-error').textContent = e.message; }
}
async function deleteResource(type, name) {
  if (!(await confirmDialog(`Delete ${TYPE_LABEL[type]} "${name}"? This cannot be undone.`))) return;
  try { await api('DELETE', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`); await reloadResources(); }
  catch (e) { await alertDialog(e.message); }
}
async function reloadResources() {
  try { resourcesData = await api('GET', `/api/servers/${currentServer}/resources`); }
  catch (e) { $('#resources-status').textContent = e.message; }
  renderResources();
  if (['networks', 'storage', 'profiles'].includes(activeCenter)) await loadResourceCenter(activeCenter);
}

function renderResources() {
  const type = typeForTab(rtab);
  $('#resources-new').textContent = `New ${TYPE_LABEL[type]}`;
  const thead = $('#resources-table thead'), tbody = $('#resources-table tbody');
  tbody.innerHTML = '';
  const actionCell = (canEdit, name) => {
    const td = document.createElement('td'); td.className = 'admin-only';
    if (canEdit) { td.append(useBtn('Edit', () => editResource(type, name))); td.append(useBtn('Delete', () => deleteResource(type, name))); }
    return td;
  };
  if (rtab === 'networks') {
    thead.innerHTML = '<tr><th>Name</th><th>Type</th><th>Managed</th><th class="admin-only"></th></tr>';
    for (const n of resourcesData.networks) { const tr = document.createElement('tr'); tr.append(cell(n.name), cell(n.type), cell(n.managed ? 'yes' : '')); tr.append(actionCell(n.managed, n.name)); tbody.append(tr); }
  } else if (rtab === 'storage') {
    thead.innerHTML = '<tr><th>Name</th><th>Driver</th><th>Usage</th><th class="admin-only"></th></tr>';
    for (const p of resourcesData.pools) { const tr = document.createElement('tr'); const u = document.createElement('td'); u.append(barEl('', p.used, p.total)); tr.append(cell(p.name), cell(p.driver)); tr.append(u); tr.append(actionCell(true, p.name)); tbody.append(tr); }
  } else {
    thead.innerHTML = '<tr><th>Name</th><th>Description</th><th>Used by</th><th class="admin-only"></th></tr>';
    for (const p of resourcesData.profiles) { const tr = document.createElement('tr'); tr.append(cell(p.name), cell(p.description), cell(String(p.usedBy))); tr.append(actionCell(true, p.name)); tbody.append(tr); }
  }
}

function fmtDate(iso) { if (!iso) return ''; const d = new Date(iso); return isNaN(d.getTime()) ? iso : d.toLocaleString(); }

function cell(text) { const td = document.createElement('td'); td.textContent = text || ''; return td; }
function useBtn(label, fn) { const b = document.createElement('button'); b.className = 'act'; b.textContent = label; b.onclick = fn; return b; }

// --- OCI port mappings (create dialog) -----------------------------------
function portRow() {
  const row = document.createElement('div');
  row.className = 'port-row';

  const host = document.createElement('input');
  host.type = 'number'; host.min = '1'; host.max = '65535'; host.placeholder = 'host';
  host.className = 'port-host';

  const container = document.createElement('input');
  container.type = 'number'; container.min = '1'; container.max = '65535'; container.placeholder = 'container';
  container.className = 'port-container';
  // Convenience: filling container auto-fills an empty host port.
  container.addEventListener('input', () => { if (!host.value) host.value = container.value; });

  const proto = document.createElement('select');
  proto.className = 'port-proto';
  for (const p of ['tcp', 'udp']) {
    const o = document.createElement('option');
    o.value = p; o.textContent = p.toUpperCase();
    proto.append(o);
  }

  const remove = document.createElement('button');
  remove.type = 'button'; remove.textContent = '×'; remove.title = 'Remove';
  remove.addEventListener('click', () => row.remove());

  row.append(host, container, proto, remove);
  return row;
}

function collectPorts() {
  const rows = [];
  for (const row of document.querySelectorAll('#c-ports .port-row')) {
    const host = row.querySelector('.port-host').value.trim();
    const container = row.querySelector('.port-container').value.trim();
    if (host === '' && container === '') continue; // skip empty rows
    rows.push({ host, container, protocol: row.querySelector('.port-proto').value });
  }
  return rows;
}

const createImageSelector = createImagePicker({
  document,
  load: server => api('GET', `/api/servers/${server}/images/remote`),
  context: () => ({ server: currentServer, type: $('#c-type').value, oci: $('#c-source').value === 'oci', local: selectedImage?.kind === 'local', alias: $('#c-image').value }),
  onSelect: () => {
    if (selectedImage?.kind === 'remote') selectedImage = null;
    $('#create-source-card').classList.add('hidden');
    updateCreateReview();
    applySuggestedCreateName();
  },
});

function applySourceMode() {
  const oci = $('#c-source').value === 'oci';
  $('#c-registry-row').classList.toggle('hidden', !oci);
  $('#c-ports-section').classList.toggle('hidden', !oci);
  if (!oci) $('#c-ports').replaceChildren(); // don't submit hidden rows
  $('#c-image').placeholder = oci ? 'e.g. nginx or nginx:alpine' : 'e.g. debian/12';
  const type = $('#c-type');
  if (oci) { type.value = 'container'; type.disabled = true; } else { type.disabled = selectedImage?.kind === 'local'; }
  createImageSelector.refresh();
}

// --- Users management (admin only) ---------------------------------------
const ROLE_OPTIONS = [['admin', 'Admin'], ['operator', 'Lab'], ['viewer', 'View only']];

function roleSelect(current) {
  const sel = document.createElement('select');
  for (const [value, label] of ROLE_OPTIONS) {
    const o = document.createElement('option');
    o.value = value; o.textContent = label;
    if (value === current) o.selected = true;
    sel.append(o);
  }
  return sel;
}

async function openUsers() {
  $('#users-error').textContent = '';
  $('#nu-name').value = '';
  $('#nu-pass').value = '';
  $('#nu-role').value = 'operator';
  $('#users-dialog').showModal();
  await loadUsers();
}

async function loadUsers() {
  const tbody = $('#users-table tbody');
  tbody.replaceChildren();
  let users;
  try { users = await api('GET', '/api/users'); }
  catch (e) { $('#users-error').textContent = e.message; return; }
  for (const u of users) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    nameTd.textContent = u.username;
    tr.append(nameTd);

    const roleTd = document.createElement('td');
    const sel = roleSelect(u.role);
    sel.addEventListener('change', () => changeUserRole(u.id, sel.value));
    roleTd.append(sel);
    tr.append(roleTd);

    const actTd = document.createElement('td');
    const reset = document.createElement('button');
    reset.type = 'button'; reset.textContent = 'Reset password';
    reset.addEventListener('click', () => resetUserPassword(u.id, u.username));
    const delBtn = document.createElement('button');
    delBtn.type = 'button'; delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => deleteUser(u.id, u.username));
    actTd.append(reset, delBtn);
    tr.append(actTd);

    tbody.append(tr);
  }
}

async function createUser(e) {
  e.preventDefault();
  const body = {
    username: $('#nu-name').value.trim(),
    password: $('#nu-pass').value,
    role: $('#nu-role').value,
  };
  try {
    await api('POST', '/api/users', body);
    $('#nu-name').value = ''; $('#nu-pass').value = ''; $('#nu-role').value = 'operator';
    $('#users-error').textContent = '';
    await loadUsers();
  } catch (err) {
    $('#users-error').textContent = err.message;
  }
}

async function changeUserRole(id, role) {
  try { await api('PUT', `/api/users/${id}`, { role }); }
  catch (e) { await alertDialog(e.message); }
  await loadUsers(); // reflect truth (snaps select back on failure)
}

async function resetUserPassword(id, username) {
  const pw = await promptDialog(`New password for "${username}":`, { type: 'password' });
  if (!pw) return;
  try { await api('PUT', `/api/users/${id}`, { password: pw }); await alertDialog('Password reset.'); }
  catch (e) { await alertDialog(e.message); }
}

async function deleteUser(id, username) {
  if (!(await confirmDialog(`Delete user "${username}"? This cannot be undone.`))) return;
  try { await api('DELETE', `/api/users/${id}`); await loadUsers(); }
  catch (e) { await alertDialog(e.message); }
}

// --- Port mappings manager (operator) ------------------------------------
let portsInstance = null;

async function openPorts(name) {
  portsInstance = name;
  $('#ports-title').textContent = `Ports — ${name}`;
  $('#ports-error').textContent = '';
  $('#pm-host').value = ''; $('#pm-container').value = ''; $('#pm-proto').value = 'tcp';
  $('#ports-dialog').showModal();
  await loadPorts();
}

async function loadPorts() {
  const tbody = $('#ports-table tbody');
  tbody.replaceChildren();
  let ports;
  try { ports = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(portsInstance)}/ports`); }
  catch (e) { $('#ports-error').textContent = e.message; return; }
  if (!ports.length) {
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = 4; td.className = 'muted'; td.textContent = 'No port mappings.';
    tr.append(td); tbody.append(tr); return;
  }
  for (const p of ports) {
    const tr = document.createElement('tr');
    for (const v of [p.host, p.container, (p.protocol || '').toUpperCase()]) {
      const td = document.createElement('td'); td.textContent = v; tr.append(td);
    }
    const atd = document.createElement('td');
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'act'; rm.textContent = 'Remove';
    rm.addEventListener('click', () => removePort(p.key));
    atd.append(rm); tr.append(atd);
    tbody.append(tr);
  }
}

async function addPort(e) {
  e.preventDefault();
  const body = { host: $('#pm-host').value.trim(), container: $('#pm-container').value.trim(), protocol: $('#pm-proto').value };
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(portsInstance)}/ports`, body);
    $('#pm-host').value = ''; $('#pm-container').value = ''; $('#pm-proto').value = 'tcp'; $('#ports-error').textContent = '';
    await loadPorts();
    await dashboardPoller.poke({ force: true });
  } catch (err) { $('#ports-error').textContent = err.message; }
}

async function removePort(key) {
  if (!(await confirmDialog(`Remove port mapping "${key}"?`))) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(portsInstance)}/ports/${encodeURIComponent(key)}`);
    await loadPorts();
    await dashboardPoller.poke({ force: true });
  } catch (e) { await alertDialog(e.message); }
}

// --- Logs viewer (operator) ----------------------------------------------
let logsInstance = null;
let logsTabs = [];
let logsActiveSource = 'console';
let logsAccum = ''; // Incus drains the console ring buffer on each read, so we accumulate reads for the console source
let logsWs = null;
let followConnecting = false;
// eslint-disable-next-line no-control-regex -- strips ANSI escape codes from log output
const cleanLog = (s) => String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n');

// Shared by the main Logs dialog and the drawer's compact log view, so both
// present the same contextual, per-instance-type tabs.
function pickDefaultLogTab(tabs, status) {
  if (!Array.isArray(tabs) || tabs.length <= 1) return (tabs && tabs[0] && tabs[0].source) || 'console';
  const isFailureState = status === 'Stopped' || status === 'Error';
  if (isFailureState) {
    const nonConsole = tabs.find((t) => t.source !== 'console');
    if (nonConsole) return nonConsole.source;
  }
  return 'console';
}

function renderLogTabs(container, tabs, activeSource, onSelect) {
  container.replaceChildren();
  for (const t of tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tab${t.source === activeSource ? ' active' : ''}`;
    btn.textContent = t.label;
    btn.dataset.source = t.source;
    btn.addEventListener('click', () => onSelect(t.source));
    container.append(btn);
  }
}

async function openLogs(inst) {
  const name = inst.name;
  logsInstance = name;
  logsAccum = '';
  $('#logs-title').textContent = `Logs — ${name}`;
  $('#logs-content').textContent = 'Loading…';
  $('#logs-explain').classList.toggle('hidden', !assistantEnabled);
  $('#logs-explain-note').classList.toggle('hidden', !assistantEnabled);
  $('#logs-explanation').classList.add('hidden');
  $('#logs-dialog').showModal();
  logsTabs = [{ source: 'console', label: 'Console output' }];
  try {
    const r = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/logs`);
    if (Array.isArray(r.tabs) && r.tabs.length) logsTabs = r.tabs;
  } catch { /* fall back to the single console tab */ }
  logsActiveSource = pickDefaultLogTab(logsTabs, inst.status);
  renderLogTabs($('#logs-tabs'), logsTabs, logsActiveSource, selectLogTab);
  await loadLogs();
}

// Switching tabs starts a fresh view (console accumulation resets).
function selectLogTab(source) {
  logsActiveSource = source;
  renderLogTabs($('#logs-tabs'), logsTabs, logsActiveSource, selectLogTab);
  stopFollow();
  logsAccum = '';
  loadLogs();
}

async function loadLogs() {
  const source = logsActiveSource || 'console';
  const el = $('#logs-content');
  try {
    const r = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(logsInstance)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(r.content || '');
    if (source === 'console') {
      // The console read drains Incus's ring buffer; accumulate so Refresh appends new output instead of blanking.
      if (text.trim()) logsAccum += text;
      el.textContent = logsAccum.trim()
        ? logsAccum
        : '(no buffered console output — new output from a running instance appears here; click Refresh. Stopped instances keep no console buffer.)';
    } else {
      el.textContent = text.trim() ? text : '(empty)';
    }
    el.scrollTop = el.scrollHeight;
  } catch (e) { el.textContent = `Error: ${e.message}`; }
  $('#logs-follow-btn').classList.toggle('hidden', source !== 'console');
}

function stopFollow() {
  if (logsWs) { try { logsWs.close(); } catch { /* ignore */ } logsWs = null; }
  const btn = $('#logs-follow-btn');
  if (btn) btn.textContent = 'Follow (live)';
}

async function toggleFollow() {
  if (logsWs) { stopFollow(); return; }
  if (followConnecting) return;
  followConnecting = true;
  let ticket;
  try { ({ ticket } = await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(logsInstance)}/logs/follow`)); }
  catch (e) { followConnecting = false; await alertDialog(e.message); return; }
  if (!$('#logs-dialog').open) { followConnecting = false; return; } // dialog closed during the await
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/logs-follow?ticket=${ticket}`);
  ws.binaryType = 'arraybuffer';
  logsWs = ws;
  followConnecting = false;
  $('#logs-follow-btn').textContent = 'Stop';
  const dec = new TextDecoder();
  ws.onmessage = (e) => {
    if (logsWs !== ws) return; // stale socket
    logsAccum += cleanLog(dec.decode(new Uint8Array(e.data)));
    const el = $('#logs-content');
    el.textContent = logsAccum;
    el.scrollTop = el.scrollHeight;
  };
  ws.onclose = () => { if (logsWs === ws) { logsWs = null; $('#logs-follow-btn').textContent = 'Follow (live)'; } };
  ws.onerror = () => { /* onclose fires next */ };
}

// --- Instance config: profiles + network interfaces (operator) ------------
let configInstance = null;

async function openConfig(name) {
  configInstance = name;
  $('#config-title').textContent = `Config — ${name}`;
  $('#cfg-prof-error').textContent = ''; $('#cfg-nic-error').textContent = '';
  $('#config-dialog').showModal();
  // Populate resource limits + advanced config from the live instance.
  // A failed load must not leave a blank dialog that could be saved over live config.
  $('#cfg-config-error').textContent = '';
  $('#cfg-restart-note').hidden = true;
  let inst;
  try {
    inst = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}`);
  } catch (e) {
    $('#cfg-config-error').textContent = `Could not load configuration: ${e.message}`;
    $('#cfg-save-config').disabled = true;
    $('#cfg-cpu').value = ''; $('#cfg-memory').value = ''; $('#cfg-desc').value = '';
    $('#cfg-ci-userdata').value = ''; $('#cfg-ci-vendordata').value = ''; $('#cfg-ci-networkconfig').value = '';
    renderConfigRows({});
    await loadConfig();
    return;
  }
  $('#cfg-save-config').disabled = false;
  const cfg = (inst && inst.config) || {};
  $('#cfg-cpu').value = cfg['limits.cpu'] || '';
  $('#cfg-memory').value = cfg['limits.memory'] || '';
  // Root device may be inherited from a profile — read the EFFECTIVE size (expanded_devices),
  // same source the Disk % column reads, so the field shows what's actually in force.
  const rootDevice = (inst && inst.expanded_devices && inst.expanded_devices.root) || (inst && inst.devices && inst.devices.root) || {};
  $('#cfg-disk').value = rootDevice.size || '';
  $('#cfg-desc').value = (inst && inst.description) || '';
  $('#cfg-ci-userdata').value = cfg['cloud-init.user-data'] || '';
  $('#cfg-ci-vendordata').value = cfg['cloud-init.vendor-data'] || '';
  $('#cfg-ci-networkconfig').value = cfg['cloud-init.network-config'] || '';
  renderConfigRows(cfg);
  await loadConfig();
}

function attachableNets(networks) { return (networks || []).filter((n) => n.managed || n.type === 'bridge'); }

async function loadConfig() {
  const [resources, cfg] = await Promise.all([
    api('GET', `/api/servers/${currentServer}/resources`).catch(() => ({ profiles: [], networks: [] })),
    api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/net-config`).catch((e) => { $('#cfg-prof-error').textContent = e.message; return { profiles: [], nics: [] }; }),
  ]);
  const current = new Set(cfg.profiles || []);
  const pb = $('#cfg-profiles'); pb.replaceChildren();
  for (const p of (resources.profiles || [])) {
    const label = document.createElement('label'); label.className = 'c-prof';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = p.name; if (current.has(p.name)) cb.checked = true;
    label.append(cb, document.createTextNode(' ' + p.name)); pb.append(label);
  }
  const ns = $('#cfg-nic-net'); ns.replaceChildren();
  for (const n of attachableNets(resources.networks)) { const o = document.createElement('option'); o.value = n.name; o.textContent = n.name; ns.append(o); }
  const tb = $('#cfg-nics tbody'); tb.replaceChildren();
  if (!(cfg.nics || []).length) {
    const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 3; td.className = 'muted'; td.textContent = 'No network interfaces.'; tr.append(td); tb.append(tr);
  }
  for (const nic of (cfg.nics || [])) {
    const tr = document.createElement('tr');
    for (const v of [nic.name, nic.network]) { const td = document.createElement('td'); td.textContent = v; tr.append(td); }
    const atd = document.createElement('td');
    if (nic.inherited) { atd.className = 'muted'; atd.textContent = '(profile)'; }
    else { const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'act'; rm.textContent = 'Remove'; rm.addEventListener('click', () => removeNic(nic.key)); atd.append(rm); }
    tr.append(atd); tb.append(tr);
  }
}

async function saveProfiles() {
  const profiles = [...document.querySelectorAll('#cfg-profiles input:checked')].map((c) => c.value);
  try {
    await api('PUT', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/profiles`, { profiles });
    $('#cfg-prof-error').textContent = '';
    await loadConfig(); await dashboardPoller.poke({ force: true });
  } catch (e) { $('#cfg-prof-error').textContent = e.message; }
}

// Advanced config keys the editor manages = instance config minus curated + Incus-managed keys.
const CFG_CURATED = ['limits.cpu', 'limits.memory', 'cloud-init.user-data', 'cloud-init.vendor-data', 'cloud-init.network-config'];
const CFG_PROTECTED = ['volatile.', 'image.'];
function isEditableCfgKey(k) {
  return !CFG_CURATED.includes(k) && !CFG_PROTECTED.some((p) => k.startsWith(p));
}
function addConfigRow(key = '', value = '') {
  const tr = document.createElement('tr');
  const kTd = document.createElement('td');
  const kIn = document.createElement('input'); kIn.className = 'cfg-k'; kIn.value = key; kIn.placeholder = 'key';
  kTd.append(kIn);
  const vTd = document.createElement('td');
  const vIn = document.createElement('input'); vIn.className = 'cfg-v'; vIn.value = value; vIn.placeholder = 'value';
  vTd.append(vIn);
  const xTd = document.createElement('td');
  const x = document.createElement('button'); x.type = 'button'; x.textContent = '✕';
  x.addEventListener('click', () => tr.remove());
  xTd.append(x);
  tr.append(kTd, vTd, xTd);
  $('#cfg-config').append(tr);
}
function renderConfigRows(config) {
  $('#cfg-config').innerHTML = '';
  Object.keys(config).filter(isEditableCfgKey).sort().forEach((k) => addConfigRow(k, config[k]));
}
function collectConfigRows() {
  const out = {};
  $('#cfg-config').querySelectorAll('tr').forEach((tr) => {
    const k = tr.querySelector('.cfg-k').value.trim();
    const v = tr.querySelector('.cfg-v').value;
    if (k) out[k] = v;
  });
  return out;
}
async function saveConfig() {
  const err = $('#cfg-config-error'); err.textContent = '';
  const body = {
    description: $('#cfg-desc').value,
    cpu: $('#cfg-cpu').value.trim(),
    memory: $('#cfg-memory').value.trim(),
    cloudInitUserData: $('#cfg-ci-userdata').value.trim(),
    cloudInitVendorData: $('#cfg-ci-vendordata').value.trim(),
    cloudInitNetworkConfig: $('#cfg-ci-networkconfig').value.trim(),
    config: collectConfigRows(),
  };
  try {
    const res = await api('PUT', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/config`, body);
    // Root disk quota is a device field, not an instance config key, so it goes through its
    // own endpoint (same reason storage-pool per-member size is a separate PUT) — but it's
    // saved in the same click since it's shown right next to CPU/Memory in this dialog.
    await api('PUT', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/disk`, { size: $('#cfg-disk').value.trim() });
    toast('Configuration saved.', 'success');
    const note = $('#cfg-restart-note');
    if (res && res.restartRequired) {
      note.textContent = `Saved. Restart ${configInstance} for the new limits to take full effect.`;
      note.hidden = false;
    } else note.hidden = true;
    await dashboardPoller.poke({ force: true });
  } catch (e) { err.textContent = e.message; }
}

async function addNic(e) {
  e.preventDefault();
  const body = { network: $('#cfg-nic-net').value, name: $('#cfg-nic-name').value.trim() || undefined };
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/nics`, body);
    $('#cfg-nic-name').value = ''; $('#cfg-nic-error').textContent = '';
    await loadConfig(); await dashboardPoller.poke({ force: true });
  } catch (e2) { $('#cfg-nic-error').textContent = e2.message; }
}

async function removeNic(key) {
  if (!(await confirmDialog(`Remove interface "${key}"?`))) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/nics/${encodeURIComponent(key)}`);
    await loadConfig(); await dashboardPoller.poke({ force: true });
  } catch (e) { await alertDialog(e.message); }
}


let globalRecoveryRows = [];

function recoveryAttentionClass(health) {
  if (health.score >= 80) return 'protected';
  if (health.score >= 45) return 'attention';
  return 'risk';
}

function renderGlobalRecoveryRows() {
  const list = $('#global-recovery-list');
  if (!list) return;
  const query = ($('#global-recovery-search')?.value || '').trim().toLowerCase();
  const filter = $('#global-recovery-filter')?.value || 'all';
  const rows = globalRecoveryRows.filter((row) => {
    const state = recoveryAttentionClass(row.health);
    return (!query || row.instance.name.toLowerCase().includes(query)) && (filter === 'all' || filter === state);
  });
  list.innerHTML = '';
  if (!rows.length) {
    list.innerHTML = '<p class="events-empty">No instances match this recovery view.</p>';
    return;
  }
  for (const row of rows) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'fleet-recovery-card';
    card.dataset.health = row.health.score >= 80 ? 'good' : row.health.score >= 45 ? 'warn' : 'risk';
    card.title = `Open ${row.instance.name} recovery timeline`;

    const score = document.createElement('span');
    score.className = 'fleet-recovery-score';
    score.textContent = row.health.score;

    const main = document.createElement('span');
    main.className = 'fleet-recovery-main';
    const name = document.createElement('strong'); name.textContent = row.instance.name;
    const detail = document.createElement('span'); detail.textContent = row.health.detail;
    const confidence = document.createElement('span'); confidence.className = 'fleet-confidence'; confidence.textContent = `Confidence ${row.confidence.score}/100 · ${row.confidence.label}`;
    main.append(name, detail, confidence);

    const meta = document.createElement('span');
    meta.className = 'fleet-recovery-meta';
    const status = document.createElement('strong'); status.textContent = row.health.state;
    const last = document.createElement('span'); last.textContent = row.health.newest ? `Last: ${relativeRecoveryTime(row.health.newest)}` : 'No recovery point';
    meta.append(status, last);
    card.append(score, main, meta);
    card.addEventListener('click', () => {
      openInstanceDrawer(row.instance);
      setDrawerTab('snapshots');
    });
    list.append(card);
  }
}

function renderRecoveryRecommendations() {
  const target = $('#global-recovery-recommendations');
  if (!target) return;
  const recommendations = [];
  for (const row of globalRecoveryRows) {
    const newestAgeDays = row.health.newest ? (Date.now() - row.health.newest) / 86400000 : Infinity;
    if (!row.snapshots.length) recommendations.push({ row, icon: '🛡', title: `${row.instance.name} has no recovery point`, copy: 'Create a known place to return to before the next significant change.' });
    else if (newestAgeDays > 14) recommendations.push({ row, icon: '⏱', title: `${row.instance.name} is stale`, copy: `The latest recovery point is ${Math.floor(newestAgeDays)} days old.` });
    else if (!row.schedule?.schedule) recommendations.push({ row, icon: '↻', title: `${row.instance.name} has no automatic protection`, copy: 'A schedule can provide a dependable baseline between manual milestones.' });
    if (row.snapshots.length > 30) recommendations.push({ row, icon: '▥', title: `${row.instance.name} has ${row.snapshots.length} recovery points`, copy: 'Review retention to avoid unnecessary storage growth.' });
    if (row.confidence.score < 55 && row.snapshots.length) recommendations.push({ row, icon: '★', title: `${row.instance.name} needs a known-good milestone`, copy: 'Promote an important state with a clear label and recovery notes.' });
  }
  recommendations.sort((a, b) => a.row.health.score - b.row.health.score);
  target.innerHTML = '';
  if (!recommendations.length) { target.innerHTML = '<p class="events-empty">No urgent recommendations. This environment has clear, recent recovery coverage.</p>'; return; }
  for (const rec of recommendations.slice(0, 6)) {
    const item = document.createElement('article'); item.className = 'recovery-recommendation';
    const icon = document.createElement('span'); icon.className = 'rec-icon'; icon.textContent = rec.icon;
    const copy = document.createElement('div'); const title = document.createElement('strong'); title.textContent = rec.title; const text = document.createElement('span'); text.textContent = rec.copy; copy.append(title, text);
    const open = document.createElement('button'); open.type = 'button'; open.className = 'ghost'; open.textContent = 'Review'; open.addEventListener('click', () => { openInstanceDrawer(rec.row.instance); setDrawerTab('snapshots'); });
    item.append(icon, copy, open); target.append(item);
  }
}

function renderGlobalRecoverySummary() {
  const total = globalRecoveryRows.length;
  const protectedCount = globalRecoveryRows.filter((row) => row.health.score >= 80).length;
  const attentionCount = total - protectedCount;
  const points = globalRecoveryRows.reduce((sum, row) => sum + row.snapshots.length, 0);
  const average = total ? Math.round(globalRecoveryRows.reduce((sum, row) => sum + row.health.score, 0) / total) : 0;
  const confidenceAverage = total ? Math.round(globalRecoveryRows.reduce((sum, row) => sum + row.confidence.score, 0) / total) : 0;

  $('#global-recovery-score').textContent = average;
  $('#global-recovery-score-label').textContent = average >= 80 ? 'Fleet is protected' : average >= 45 ? 'Protection needs attention' : 'Recovery risk detected';
  $('#global-recovery-confidence').textContent = confidenceAverage;
  $('#global-recovery-protected').textContent = protectedCount;
  $('#global-recovery-attention').textContent = attentionCount;
  $('#global-recovery-points').textContent = points;

  const badge = $('#recovery-nav-badge');
  if (badge) {
    badge.classList.remove('hidden', 'ok');
    badge.textContent = attentionCount ? String(attentionCount) : '✓';
    badge.classList.toggle('ok', attentionCount === 0);
    badge.title = attentionCount ? `${attentionCount} instance${attentionCount === 1 ? '' : 's'} need recovery attention` : 'All instances protected';
  }
  const protectionStatus = $('#nav-protection-status');
  if (protectionStatus) {
    protectionStatus.classList.remove('ok', 'warning', 'danger');
    protectionStatus.classList.add(attentionCount === 0 ? 'ok' : attentionCount >= 3 ? 'danger' : 'warning');
    protectionStatus.title = attentionCount === 0 ? 'All evaluated instances are protected' : `${attentionCount} instance${attentionCount === 1 ? '' : 's'} need recovery attention`;
  }
}

async function loadGlobalRecoveryCenter() {
  const list = $('#global-recovery-list');
  if (!list || !currentServer) return;
  const requestedInstances = [...currentInstances];
  list.innerHTML = '<p class="events-empty">Checking recovery health across this environment…</p>';
  return dashboardState.runForSelection(
    (requestedServer) => Promise.allSettled(requestedInstances.map(async (instance) => {
      const data = await api('GET', `/api/servers/${requestedServer}/instances/${encodeURIComponent(instance.name)}/snapshots`);
      const snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
      return { instance, snapshots, schedule: data.schedule || {}, health: recoveryHealth(snapshots, data.schedule || {}), confidence: recoveryConfidence(snapshots, data.schedule || {}) };
    })),
    (results) => {
      globalRecoveryRows = results.map((result, index) => result.status === 'fulfilled'
        ? result.value
        : { instance: requestedInstances[index], snapshots: [], schedule: {}, health: { score: 0, state: 'Unavailable', detail: 'Recovery information could not be loaded.', newest: null }, confidence: { score: 0, label: 'Unavailable' } });

      recoveryHealthByInstance.clear();
      globalRecoveryRows.forEach((row) => recoveryHealthByInstance.set(row.instance.name, row.health));

      renderGlobalRecoverySummary();
      renderRecoveryRecommendations();
      renderGlobalRecoveryRows();
      renderInstances();
      renderTodaysFocus();
    },
  );
}

function openGlobalRecoveryCenter() {
  if (!currentServer) { alertDialog('Select a server first.'); return; }
  activeCenter = 'recovery';
  const main = document.querySelector('.workspace main');
  main.classList.remove('workload-mode', 'center-mode', 'fleet-mode', 'cluster-mode', 'jarvis-mode');
  main.classList.add('recovery-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#recovery-center')?.classList.remove('hidden');
  $('#workload-hero')?.classList.add('hidden');
  $('#workload-center-insights')?.classList.add('hidden');
  $('.topbar .eyebrow').textContent = 'Protection workspace';
  $('.topbar h1').textContent = 'Recovery Center';
  setActiveNav('nav-recovery');
  loadGlobalRecoveryCenter().catch((error) => {
    $('#global-recovery-list').innerHTML = `<p class="events-empty">${escapeHtml(error.message)}</p>`;
  });
  dashboardPoller.poke();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/login', { username: $('#login-user').value, password: $('#login-pass').value });
    boot();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { dashboardPoller.stop(); stopAlertPolling(); await api('POST', '/logout'); location.reload(); });

$('#instance-search').addEventListener('input', () => { $('#global-search').value = $('#instance-search').value; renderInstances(); });
$('#global-search').addEventListener('input', () => { $('#instance-search').value = $('#global-search').value; renderInstances(); });
$('#global-search').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  const query = event.target.value.trim().toLowerCase();
  if (!query) return;
  const match = currentInstances.find((inst) => inst.name.toLowerCase() === query)
    || currentInstances.find((inst) => inst.name.toLowerCase().includes(query));
  if (!match) return;
  event.preventDefault();
  openInstanceDrawer(match);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
  const typing = event.target?.closest?.('input, textarea, select, [contenteditable="true"]');
  if (typing) return;
  event.preventDefault();
  $('#global-search')?.focus();
});
$('#attention-filter')?.addEventListener('click', () => setAttentionFilter(!attentionOnly));
$('#workload-attention-card')?.addEventListener('click', () => setAttentionFilter(!attentionOnly));
$('#workload-show-attention')?.addEventListener('click', () => setAttentionFilter(true));
document.querySelectorAll('#column-picker input[data-col]').forEach((input) => {
  input.addEventListener('change', () => {
    const cols = [...document.querySelectorAll('#column-picker input[data-col]:checked')].map((el) => el.dataset.col);
    document.body.dataset.cols = cols.join(' ');
    storageSet(`incus-control.columns.${currentColumnView()}`, cols.join(' '));
  });
});
$('#strip-confidence-btn')?.addEventListener('click', () => $('#infrastructure-confidence')?.classList.toggle('reveal-briefing'));
$('#strip-storage-btn')?.addEventListener('click', () => openResources('storage'));
$('#strip-alerts-btn')?.addEventListener('click', openAlerts);

function applySavedColumns() {
  applyColumnsForView(document.body.dataset.workload || 'dashboard');
}
applySavedColumns();
$('#instance-status-filter').addEventListener('change', renderInstances);
$('#instance-sort').addEventListener('change', renderInstances);
$('#select-all-instances')?.addEventListener('change', (e) => {
  const on = e.target.checked;
  document.querySelectorAll('#instances-tbody tr[data-instance-name]').forEach((tr) => {
    const name = tr.dataset.instanceName; const box = tr.querySelector('.row-check');
    if (box) box.checked = on;
    if (on) selectedInstances.add(name); else selectedInstances.delete(name);
  });
  updateBulkBar();
});
$('#bulk-clear')?.addEventListener('click', () => {
  selectedInstances.clear();
  document.querySelectorAll('#instances-tbody .row-check').forEach((box) => { box.checked = false; });
  const sa = $('#select-all-instances'); if (sa) sa.checked = false;
  updateBulkBar();
});
document.querySelectorAll('#bulk-bar [data-bulk]').forEach((b) => b.addEventListener('click', () => runBulk(b.dataset.bulk)));
$('#refresh-instances').addEventListener('click', () => dashboardPoller.poke({ force: true }));
$('#today-focus-refresh')?.addEventListener('click', () => dashboardPoller.poke({ force: true }));
document.querySelectorAll('#cat-tabs .tab').forEach((b) => b.addEventListener('click', () => setCategoryFilter(b.dataset.cat)));
document.querySelectorAll('.nav-subitem').forEach((b) => b.addEventListener('click', () => setCategoryFilter(b.dataset.cat)));

function initializeNavigationGroups() {
  document.querySelectorAll('.nav-group').forEach((group) => {
    const name = group.dataset.navGroup;
    const toggle = group.querySelector('.nav-group-toggle');
    const saved = storageGet(`incus-control.nav.${name}`);
    const open = saved === null ? group.dataset.open !== 'false' : saved !== 'false';
    group.dataset.open = String(open);
    toggle?.setAttribute('aria-expanded', String(open));
    toggle?.addEventListener('click', () => {
      const next = group.dataset.open === 'false';
      group.dataset.open = String(next);
      toggle.setAttribute('aria-expanded', String(next));
      storageSet(`incus-control.nav.${name}`, String(next));
    });
  });
}

initializeNavigationGroups();


// --- Alpha 12: full operational workspaces ---------------------------------
let activeCenter = null;
const centerMeta = {
  images: { title: 'Image Center', eyebrow: 'Infrastructure workspace', description: 'Discover, evaluate, and launch trusted workload images.' },
  networks: { title: 'Network Center', eyebrow: 'Connectivity workspace', description: 'Understand managed networks, connectivity, and configuration at a glance.' },
  storage: { title: 'Storage Center', eyebrow: 'Capacity workspace', description: 'Review pools, utilization, capacity risk, and storage actions.' },
  profiles: { title: 'Profile Center', eyebrow: 'Blueprint workspace', description: 'Manage reusable workload blueprints and understand where they are assigned.' },
  health: { title: 'Host Health Center', eyebrow: 'Host workspace', description: 'Monitor compute, memory, and storage health for the selected environment.' },
  operations: { title: 'Operations Center', eyebrow: 'Operational workspace', description: 'Review meaningful activity, prioritized recommendations, and the next best actions.' },
  audit: { title: 'Audit Center', eyebrow: 'Administration workspace', description: 'Review recorded events across the environment — who did what, and the outcome.' },
  updates: { title: 'Updates Center', eyebrow: 'Fleet workspace', description: 'Track Incus daemon versions and cluster-member consistency across every server.' },
  gitops: { title: 'GitOps Center', eyebrow: 'Declarative workspace', description: 'Declare instances and profiles in a git repo, and review drift before it\'s applied.' },
};
function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function setActiveNav(id) {
  const wasJarvis = document.getElementById('nav-jarvis')?.classList.contains('active');
  document.querySelectorAll('.side-nav .nav-item').forEach((el) => el.classList.toggle('active', el.id === id));
  if (wasJarvis && id !== 'nav-jarvis') restoreJarvisPanel();
}
function showDashboard() {
  activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode', 'fleet-mode', 'cluster-mode', 'jarvis-mode');
  [...main.children].forEach((el) => el.classList.toggle('hidden', el.id === 'operations-center' || el.id === 'dashboard-loading' || el.id === 'fleet-view' || el.id === 'cluster-view'));
  $('#workload-hero').classList.add('hidden');
  $('#workload-center-insights')?.classList.add('hidden');
  $('#operations-center').classList.add('hidden');
  $('#recovery-center')?.classList.add('hidden');
  $('#fleet-view')?.classList.add('hidden');
  $('#cluster-view')?.classList.add('hidden');
  $('.topbar .eyebrow').textContent = 'Infrastructure overview';
  $('.topbar h1').textContent = 'Dashboard';
  setActiveNav('nav-dashboard');
  categoryFilter = 'all';
  applyColumnsForView('dashboard');
  dashboardPoller.poke();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

let clusterMembers = [];
function showCluster() {
  if (!currentServer) { alertDialog('Select a server first.'); return; }
  activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode', 'fleet-mode', 'jarvis-mode');
  main.classList.add('cluster-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#cluster-view').classList.remove('hidden');
  $('.topbar .eyebrow').textContent = 'Infrastructure workspace';
  $('.topbar h1').textContent = 'Cluster';
  setActiveNav('nav-cluster');
  dashboardPoller.poke();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadCluster();
}

const CLUSTER_WARNING = '<div class="cluster-warning" role="note">⚠️ <strong>Destructive operations.</strong> Enabling clustering, joining a host, and removing a member all reconfigure real Incus hosts and can cause data loss. Back up and test on non-production hosts first.</div>';

async function loadCluster() {
  const view = $('#cluster-view');
  view.innerHTML = '<p class="muted">Loading cluster…</p>';
  let data;
  try { data = await api('GET', `/api/servers/${currentServer}/cluster`); }
  catch (e) {
    const isAdmin = document.body.dataset.role === 'admin';
    view.innerHTML = `${CLUSTER_WARNING}<div class="cluster-head"><h2>Cluster</h2></div><p class="error">Could not reach this environment: ${escapeHtml(e.message)}</p>${isAdmin ? '<button class="ghost" id="cluster-refresh-fp" type="button">Refresh fingerprint</button><p class="muted">If you just enabled clustering or the host certificate changed, refresh the pinned fingerprint.</p>' : ''}<button class="ghost" id="cluster-recovery-link" type="button">See recovery steps</button>`;
    $('#cluster-refresh-fp')?.addEventListener('click', refreshFingerprint);
    $('#cluster-recovery-link')?.addEventListener('click', openClusterRecovery);
    return;
  }
  if (!data.enabled) {
    clusterMembers = [];
    const isAdmin = document.body.dataset.role === 'admin';
    view.innerHTML = `${CLUSTER_WARNING}<div class="cluster-head"><h2>Cluster</h2></div><p class="muted">This server is a standalone Incus host (clustering is not enabled).</p>${isAdmin ? '<button class="primary" id="cluster-enable-btn" type="button">Enable clustering…</button>' : ''}`;
    $('#cluster-enable-btn')?.addEventListener('click', openEnableCluster);
    return;
  }
  clusterMembers = data.members || [];
  const isAdmin = document.body.dataset.role === 'admin';
  const counts = {};
  for (const inst of currentInstances) { const h = inst.host || ''; counts[h] = (counts[h] || 0) + 1; }
  const clusterMemberHost = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
  // Fixed 85/95 bands mirroring the member pressure alert rules' own defaults (lib/alertRules.js
  // memberMemoryPressure/memberStoragePressure), so a card's color matches what would actually
  // fire an alert — this is a glance-level visual cue, not a live read of a server's own
  // (possibly customized) threshold, which would need an extra API call per card render.
  const pctSeverity = (pct) => (pct >= 95 ? 'risk' : pct >= 85 ? 'warn' : 'good');
  const cards = clusterMembers.map((m) => {
    const memPct = m.memoryTotal ? Math.round((m.memoryUsed / m.memoryTotal) * 100) : 0;
    const storagePct = m.storageTotal ? Math.round((m.storageUsed / m.storageTotal) * 100) : null;
    const online = m.status === 'Online';
    const actions = isAdmin
      ? `<div class="cluster-actions"><button class="ghost compact" data-evac="${escapeHtml(m.name)}">Evacuate</button><button class="ghost compact" data-restore="${escapeHtml(m.name)}">Restore</button><button class="ghost compact danger" data-remove="${escapeHtml(m.name)}">Remove</button></div>`
      : '';
    const cpuRow = m.cpuModel ? `<div><span>CPU</span><strong>${escapeHtml(m.cpuModel)}</strong></div>` : '';
    const storageRow = storagePct == null ? '' : `<div><span>Storage</span><strong class="${pctSeverity(storagePct)}">${storagePct}%</strong></div>`;
    return `<article class="cluster-card"><header><h3>${escapeHtml(m.name)}</h3><span class="fleet-dot ${online ? 'good' : 'risk'}"></span></header><div class="fleet-metrics"><div><span>Status</span><strong>${escapeHtml(m.status)}</strong></div><div><span>Roles</span><strong>${escapeHtml(m.roles.join(', ') || '—')}</strong></div><div><span>Instances</span><strong>${Number(counts[m.name] || 0)}</strong></div><div><span>CPU threads</span><strong>${Number(m.cpuThreads)}</strong></div>${cpuRow}<div><span>Memory</span><strong class="${pctSeverity(memPct)}">${memPct}%</strong></div>${storageRow}<div><span>Incus version</span><strong>${escapeHtml(m.incusVersion || 'unknown')}</strong></div><div><span>IP address</span><strong>${escapeHtml(clusterMemberHost(m.url) || 'unknown')}</strong></div></div>${actions}</article>`;
  }).join('');
  view.innerHTML = `${CLUSTER_WARNING}<div class="cluster-head"><div><p class="eyebrow">Infrastructure workspace</p><h2>Cluster · ${clusterMembers.length} members</h2></div>${isAdmin ? '<button class="ghost" id="cluster-add-member" type="button">+ Add member</button><button class="ghost" id="cluster-refresh-fp" type="button">Refresh fingerprint</button>' : ''}<button class="ghost" id="cluster-recovery-btn" type="button">Cluster recovery</button><button class="ghost" id="cluster-refresh" type="button">↻ Refresh</button></div><div class="fleet-grid">${cards}</div>`;
  $('#cluster-refresh')?.addEventListener('click', loadCluster);
  $('#cluster-add-member')?.addEventListener('click', openAddMember);
  $('#cluster-refresh-fp')?.addEventListener('click', refreshFingerprint);
  $('#cluster-recovery-btn')?.addEventListener('click', openClusterRecovery);
  document.querySelectorAll('[data-evac]').forEach((b) => b.addEventListener('click', () => memberAction(b.dataset.evac, 'evacuate')));
  document.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', () => memberAction(b.dataset.restore, 'restore')));
  document.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => removeMember(b.dataset.remove)));
}

async function memberAction(member, action) {
  if (action === 'evacuate' && isLastAvailableMember(member)) {
    if (!(await confirmEvacuateLastMember(member))) return;
  } else if (!(await confirmDialog(`${action === 'evacuate' ? 'Evacuate' : 'Restore'} member ${member}?`))) {
    return;
  }
  try { await api('POST', `/api/servers/${currentServer}/cluster/members/${encodeURIComponent(member)}/${action}`); toast(`${member} ${action} requested.`, 'success'); await loadCluster(); }
  catch (e) { toast(e.message, 'error'); }
}

// Evacuating the last available member strands the cluster (nothing to migrate to and
// the panel may lose contact until it is restored) — require a typed confirmation.
function isLastAvailableMember(member) {
  const available = clusterMembers.filter((m) => m.available);
  return available.length <= 1 && available.some((m) => m.name === member);
}

function confirmEvacuateLastMember(member) {
  const dialog = $('#evac-guard-dialog');
  const input = $('#evac-guard-input');
  const confirmBtn = $('#evac-guard-confirm');
  $('#evac-guard-copy').textContent = `This stops every instance on '${member}'. There is no other member to migrate them to, and the panel may lose contact with this environment until you restore it.`;
  input.value = '';
  confirmBtn.disabled = true;
  const onInput = () => { confirmBtn.disabled = input.value.trim() !== member; };
  input.addEventListener('input', onInput);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      input.removeEventListener('input', onInput);
      resolve(dialog.returnValue === 'confirm' && input.value.trim() === member);
    }, { once: true });
    dialog.showModal();
  });
}

function openClusterRecovery() { $('#cluster-recovery-dialog')?.showModal(); }

$('#cluster-recovery-dialog')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-copy-target]');
  if (!btn) return;
  const pre = document.getElementById(btn.dataset.copyTarget);
  if (!pre) return;
  if (!navigator.clipboard) { toast('Your browser blocked clipboard access — select and copy manually.', 'error'); return; }
  navigator.clipboard.writeText(pre.textContent).then(() => toast('Copied', 'success')).catch(() => toast('Your browser blocked clipboard access — select and copy manually.', 'error'));
});

function openEnableCluster() {
  $('#cluster-enable-name').value = ''; $('#cluster-enable-addr').value = ''; $('#cluster-enable-confirm').value = '';
  $('#cluster-enable-error').textContent = '';
  const go = $('#cluster-enable-go'); go.disabled = true;
  $('#cluster-enable-confirm').oninput = (e) => { go.disabled = e.target.value.trim() !== 'enable'; };
  go.onclick = doEnableCluster;
  $('#cluster-enable-cancel').onclick = () => $('#cluster-enable-dialog').close();
  $('#cluster-enable-dialog').showModal();
}
async function doEnableCluster() {
  const serverName = $('#cluster-enable-name').value.trim();
  const httpsAddress = $('#cluster-enable-addr').value.trim();
  try {
    const res = await api('POST', `/api/servers/${currentServer}/cluster/enable`, { serverName, httpsAddress });
    $('#cluster-enable-dialog').close();
    if (res.fingerprintError) toast(`Clustering enabled, but the new certificate could not be read (${res.fingerprintError}). Use “Refresh fingerprint” once the cluster is reachable.`, 'error');
    else toast('Clustering enabled — this environment was updated automatically.', 'success');
    await loadServers(currentServer); // pick up the updated apiUrl/fingerprint
    await loadCluster();
  } catch (e) { $('#cluster-enable-error').textContent = e.message; }
}

async function refreshFingerprint() {
  if (!(await confirmDialog('Re-read this environment’s certificate fingerprint and update the pinned value? Only do this if you trust the current network path to the host.'))) return;
  try {
    const r = await api('POST', `/api/servers/${currentServer}/refresh-fingerprint`);
    toast(`Fingerprint refreshed (${r.fingerprint.slice(0, 12)}…).`, 'success');
    await loadServers(currentServer);
    await loadCluster();
  } catch (e) { toast(e.message, 'error'); }
}
async function openAddMember() {
  const name = await promptDialog('New member name (the host that will join):');
  if (!name) return;
  doAddMember(name.trim());
}
async function doAddMember(name) {
  try {
    const res = await api('POST', `/api/servers/${currentServer}/cluster/members`, { serverName: name });
    const token = typeof res.token === 'string' ? res.token : JSON.stringify(res.token, null, 2);
    $('#cluster-join-token').value = token;
    $('#cluster-join-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(token); toast('Token copied.', 'success'); }
      catch { toast('Your browser blocked clipboard access — select and copy the token manually.', 'error'); }
    };
    $('#cluster-join-close').onclick = () => $('#cluster-join-dialog').close();
    $('#cluster-join-dialog').showModal();
  } catch (e) { toast(e.message, 'error'); }
}
async function removeMember(member, force = false) {
  const message = force
    ? `Force-remove member ${member}? This does NOT evacuate its instances and can lose data on that member.`
    : `Remove member ${member} from the cluster? Evacuate it first if it still runs instances.`;
  if (!(await confirmDialog(message))) return;
  const url = `/api/servers/${currentServer}/cluster/members/${encodeURIComponent(member)}${force ? '?force=1' : ''}`;
  try { await api('DELETE', url); toast(`${member} removed.`, 'success'); await loadCluster(); }
  catch (e) {
    if (!force && (await confirmDialog(`${e.message}\n\nForce-remove ${member} anyway? (skips evacuation)`))) return removeMember(member, true);
    toast(e.message, 'error');
  }
}

// Migrate one or more instances to a chosen cluster member — the row menu's "Move…" calls
// this with a single-item array, the bulk-action bar's "Migrate" button with however many
// instances are checked; both share the same dialog, target-member picker, and per-item
// move logic below.
async function openMove(names) {
  $('#move-title').textContent = names.length > 1 ? `Migrate ${names.length} instances` : 'Migrate instance';
  const list = $('#move-list'); list.innerHTML = '';
  names.forEach((n) => { const li = document.createElement('li'); li.textContent = n; list.append(li); });
  const sel = $('#move-target'); sel.innerHTML = '';
  // Fetched directly here (not from the shared clusterMembers global) so the picker works
  // even if the human opens this without having visited the Cluster view first — and so the
  // load/CPU info is as fresh as possible at decision time, same reasoning as the
  // create-instance target picker.
  let members = [];
  try { const cluster = await api('GET', `/api/servers/${currentServer}/cluster`); members = cluster.enabled ? (cluster.members || []) : []; } catch { members = []; }
  for (const m of members) {
    const o = document.createElement('option'); o.value = m.name;
    // Storage %, not just CPU model: a migration target that's out of space fails with a
    // cryptic Incus "no space left on device" error at move time — showing it here lets a
    // human catch that before triggering the move, not after.
    const storagePct = m.storageTotal ? Math.round((m.storageUsed / m.storageTotal) * 100) : null;
    const bits = [m.cpuModel, storagePct == null ? '' : `${storagePct}% storage`].filter(Boolean);
    o.textContent = bits.length ? `${m.name} — ${bits.join(', ')}` : m.name;
    sel.append(o);
  }
  const verb = names.length > 1 ? 'Stopped instances relocate; running instances attempt live migration.' : 'Stopped instances relocate; a running instance attempts live migration.';
  $('#move-msg').textContent = verb;
  $('#move-go').disabled = !members.length;
  if (!members.length) $('#move-msg').textContent = 'This server has no other cluster members to migrate to.';
  let health = null;
  try { health = await api('GET', `/api/servers/${currentServer}/ceph/health`); } catch { health = null; }
  const block = cephMigrationBlock(health);
  if (block.blocked) {
    $('#move-go').disabled = true;
    $('#move-msg').textContent = block.reason;
  }
  $('#move-go').onclick = () => doMove(names);
  $('#move-cancel').onclick = () => $('#move-dialog').close();
  $('#move-dialog').showModal();
}
async function doMove(names) {
  const target = $('#move-target').value;
  $('#move-dialog').close();
  const results = [];
  for (const name of names) {
    try { await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/move`, { target }); results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, error: e.message }); logEvent(`Migrate ${name} to ${target} failed: ${e.message}`, 'error'); }
  }
  const summary = summarizeBulkResults(results);
  toast(`Migrate to ${target}: ${summary.message}`, summary.failed ? 'error' : 'success', 'Migration');
  logEvent(`Migrate to ${target}: ${summary.message}`, summary.failed ? 'error' : 'success');
  if (names.length > 1) {
    selectedInstances.clear();
    const selectAll = $('#select-all-instances'); if (selectAll) selectAll.checked = false;
    updateBulkBar();
  }
  await dashboardPoller.poke({ force: true });
}

function showFleet() {
  activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode', 'cluster-mode', 'jarvis-mode');
  main.classList.add('fleet-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#fleet-view').classList.remove('hidden');
  $('.topbar .eyebrow').textContent = 'Fleet overview';
  $('.topbar h1').textContent = 'Fleet Overview';
  setActiveNav('nav-fleet');
  dashboardPoller.poke();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadFleet();
}

function showJarvisView() {
  activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode', 'fleet-mode', 'cluster-mode');
  main.classList.add('jarvis-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#jarvis-view').classList.remove('hidden');
  const panel = $('#jarvis-panel');
  panel.classList.add('embedded', 'open');
  $('#jarvis-view').appendChild(panel);
  $('.topbar .eyebrow').textContent = 'Ask Jarvis';
  $('.topbar h1').textContent = 'Jarvis';
  setActiveNav('nav-jarvis');
  dashboardPoller.poke();
  $('#jarvis-launcher')?.classList.add('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  $('#jarvis-input')?.focus();
}

// Fleet-wide totals rendered as its own card, styled identically to the per-server
// fleet-card entries (same header/fleet-metrics structure) rather than the Dashboard's
// center-card/bar style, so it reads as one more card in the grid, not a different widget.
// No "CPU used" figure exists — Incus never exposes live host CPU utilization, only
// thread/core counts — so CPU is a plain capacity number, not a used/total pair like
// memory and storage.
function fleetCapacityCardHtml(t) {
  const memPct = t.memoryTotal ? Math.round((t.memoryUsed / t.memoryTotal) * 100) : 0;
  const storPct = t.storageTotal ? Math.round((t.storageUsed / t.storageTotal) * 100) : 0;
  return `<article class="fleet-card fleet-capacity-card"><header><h3>Total Fleet Capacity</h3><span class="fleet-dot good"></span></header><div class="fleet-metrics"><div><span>Memory</span><strong>${fmtBytes(t.memoryUsed || 0)} / ${fmtBytes(t.memoryTotal || 0)} (${memPct}%)</strong></div><div><span>Storage</span><strong>${fmtBytes(t.storageUsed || 0)} / ${fmtBytes(t.storageTotal || 0)} (${storPct}%)</strong></div><div><span>CPU threads</span><strong>${Number(t.cpuThreads || 0)} available</strong></div></div></article>`;
}
function fleetHealthCardHtml(t) {
  const alerts = t.alerts || { total: 0, critical: 0, warning: 0 };
  const alertsText = alerts.total ? `${alerts.total} active${alerts.critical ? ` (${alerts.critical} critical)` : ''}` : 'None active';
  const dotClass = alerts.critical ? 'risk' : alerts.warning ? 'warn' : 'good';
  const conf = t.confidence;
  const confText = conf == null ? '—' : `${conf.score}% (${escapeHtml(conf.label || '')})`;
  const outdated = Number(t.outdatedServers || 0);
  const updatesText = outdated ? `${outdated} server${outdated === 1 ? '' : 's'} outdated` : 'All up to date';
  return `<article class="fleet-card fleet-health-card"><header><h3>Fleet Health</h3><span class="fleet-dot ${dotClass}"></span></header><div class="fleet-metrics"><div><span>Active alerts</span><strong>${escapeHtml(alertsText)}</strong></div><div><span>Confidence</span><strong>${confText}</strong></div><div><span>Updates</span><strong>${escapeHtml(updatesText)}</strong></div></div></article>`;
}
// Read-only — Anvilonix Backups is the source of truth and the place to
// actually create/restore/manage backups now (Phase 6 of that project
// retired this dashboard's own backup UI in favor of linking out there).
function backupStatusSectionHtml(status) {
  // publicUrl is static config, present even when Anvilonix is unreachable —
  // exactly when a human most wants a link to go look directly, rather than
  // only appearing once everything's already working.
  const openLink = status && status.publicUrl
    ? `<a class="ghost" href="${escapeHtml(status.publicUrl)}" target="_blank" rel="noopener">Open Anvilonix Backups →</a>`
    : '';
  if (!status || !status.reachable) {
    return `<div class="fleet-head"><div><p class="eyebrow">Backup Server</p><h2>Anvilonix Backups</h2></div>${openLink}</div><p class="muted">Anvilonix Backups is not reachable or not configured.</p>`;
  }
  const storage = status.storage || { bytesUsed: 0, backupCount: 0 };
  const cards = (status.resources || []).map((r) => {
    const last = r.lastRun;
    const dotClass = last ? (last.status === 'success' ? 'good' : 'risk') : 'warn';
    const lastText = last ? `${last.status} · ${new Date(last.finishedAt || last.startedAt).toLocaleString()}` : 'No scheduled run yet';
    const nextText = r.schedule && r.schedule.enabled && r.schedule.nextDueAt ? new Date(r.schedule.nextDueAt).toLocaleString() : 'Not scheduled';
    const label = r.serverName ? `${r.serverName} / ${r.instance}` : `${r.sourceName} / ${r.instance}`;
    const latest = r.latestBackup || {};
    return `<article class="fleet-card" data-backup-source="${escapeHtml(r.sourceId)}"><header><h3>${escapeHtml(label)}</h3><span class="fleet-dot ${dotClass}"></span></header><div class="fleet-metrics"><div><span>Latest backup</span><strong>${fmtBytes(latest.bytes || 0)} · ${latest.createdAt ? new Date(latest.createdAt).toLocaleString() : '—'}</strong></div><div><span>Backups kept</span><strong>${Number(r.backupCount || 0)}</strong></div><div><span>Last scheduled run</span><strong>${escapeHtml(lastText)}</strong></div><div><span>Next scheduled</span><strong>${escapeHtml(nextText)}</strong></div></div></article>`;
  }).join('');
  const grid = cards || '<p class="muted">No backups yet.</p>';
  return `<div class="fleet-head"><div><p class="eyebrow">Backup Server</p><h2>Anvilonix Backups</h2></div><div class="fleet-totals"><span>${fmtBytes(storage.bytesUsed)} used</span><span>${Number(storage.backupCount || 0)} backups</span></div>${openLink}</div><div class="fleet-grid">${grid}</div>`;
}

async function loadFleet() {
  const view = $('#fleet-view');
  view.innerHTML = '<p class="muted">Loading fleet…</p>';
  let data;
  try { data = await api('GET', '/api/overview'); }
  catch (e) { view.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`; return; }
  let backupStatus = null;
  try { backupStatus = await api('GET', '/api/backup-status'); } catch { backupStatus = null; }
  const t = data.totals || { servers: 0, instances: 0, running: 0, cpuThreads: 0, memoryUsed: 0, memoryTotal: 0, storageUsed: 0, storageTotal: 0 };
  const capacityCard = (data.servers || []).length ? fleetCapacityCardHtml(t) + fleetHealthCardHtml(t) : '';
  const cards = (data.servers || []).map((s) => {
    if (!s.reachable) {
      return `<article class="fleet-card unreachable" data-fleet-server="${escapeHtml(s.id)}"><header><h3>${escapeHtml(s.name)}</h3><span class="fleet-dot risk"></span></header><p class="muted">Unreachable</p></article>`;
    }
    const memPct = s.memoryTotal ? Math.round((s.memoryUsed / s.memoryTotal) * 100) : 0;
    const conf = s.confidence || {};
    const cluster = s.cluster?.enabled
      ? `<div><span>Cluster</span><strong>${s.cluster.availableCount}/${s.cluster.memberCount} members${s.cluster.worstMemberMemoryPct == null ? '' : ` · worst ${s.cluster.worstMemberMemoryPct}% mem`}</strong></div>`
      : '';
    return `<article class="fleet-card" data-fleet-server="${escapeHtml(s.id)}"><header><h3>${escapeHtml(s.name)}</h3><span class="fleet-dot good"></span></header><div class="fleet-metrics"><div><span>Instances</span><strong>${s.instances.total} / ${s.instances.running} running</strong></div><div><span>CPU threads</span><strong>${escapeHtml(String(s.cpuThreads ?? '—'))}</strong></div><div><span>Memory</span><strong>${memPct}%</strong></div><div><span>Worst pool</span><strong>${s.worstPoolPct == null ? '—' : `${s.worstPoolPct}%`}</strong></div><div><span>Confidence</span><strong>${conf.score == null ? '—' : `${conf.score}% (${escapeHtml(conf.label || '')})`}</strong></div>${cluster}</div></article>`;
  }).join('');
  const grid = capacityCard || cards ? `${capacityCard}${cards}` : '<p class="muted">No servers registered.</p>';
  view.innerHTML = `<div class="fleet-head"><div><p class="eyebrow">Infrastructure workspace</p><h2>Fleet Overview</h2></div><div class="fleet-totals"><span>${Number(t.servers)} servers</span><span>${Number(t.instances)} instances</span><span>${Number(t.running)} running</span>${t.clusters ? `<span>${Number(t.clusters)} clustered</span>` : ''}</div><button class="ghost" id="fleet-refresh" type="button">↻ Refresh</button></div><div class="fleet-grid">${grid}</div><div class="fleet-backup-section">${backupStatusSectionHtml(backupStatus)}</div>`;
  const refresh = $('#fleet-refresh'); if (refresh) refresh.addEventListener('click', loadFleet);
  document.querySelectorAll('[data-fleet-server]').forEach((card) => card.addEventListener('click', () => selectFleetServer(card.dataset.fleetServer)));
}

async function selectFleetServer(id) {
  if (!id) return;
  switchDashboardServer(id);
  const sel = $('#server-select'); if (sel) sel.value = id;
  showDashboard();
  refreshForServerChange();
  await loadRecommendationStates();
}

async function openCenter(kind) {
  if (kind !== 'audit' && kind !== 'updates' && kind !== 'gitops' && !currentServer) { alertDialog('Select a server first.'); return; }
  activeCenter = kind;
  const meta = centerMeta[kind];
  const main = document.querySelector('.workspace main');
  // Centers are focused operational workspaces. Dashboard workload summaries and
  // the instance table must never remain visible behind a Center.
  main.classList.remove('workload-mode', 'recovery-mode', 'fleet-mode', 'cluster-mode', 'jarvis-mode');
  main.classList.add('center-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#operations-center').classList.remove('hidden');
  $('#center-title').textContent = meta.title; $('#center-eyebrow').textContent = meta.eyebrow; $('#center-description').textContent = meta.description;
  $('.topbar .eyebrow').textContent = meta.eyebrow; $('.topbar h1').textContent = meta.title;
  const navId = kind === 'images' ? 'browse-images' : kind === 'health' ? 'health-btn' : `nav-${kind}`; setActiveNav(navId);
  setCenterTab('overview');
  $('#tab-jarvis').classList.toggle('hidden', kind !== 'operations');
  $('#tab-gitops-audit').classList.toggle('hidden', kind !== 'gitops');
  ['center-overview','center-health','center-resources','center-activity','center-actions','center-jarvis','center-gitops-audit'].forEach((id) => { $('#'+id).innerHTML = '<div class="center-empty">Loading workspace…</div>'; });
  $('#center-health-label').textContent = 'Evaluating'; $('#center-health-score').textContent = '—';
  $('#center-recommendation-title').textContent = 'Reviewing this workspace'; $('#center-recommendation-text').textContent = 'Anvilonix is evaluating the available information.';
  $('#center-primary-action').classList.add('hidden');
  dashboardPoller.poke();
  try {
    if (kind === 'operations') await renderOperationsCenter();
    else if (kind === 'images') await loadImageCenter();
    else if (kind === 'health') await loadHealthCenter();
    else if (kind === 'audit') await loadAuditCenter();
    else if (kind === 'updates') await loadUpdatesCenter();
    else if (kind === 'gitops') await loadGitopsCenter();
    else await loadResourceCenter(kind);
  } catch (e) {
    ['center-overview','center-health','center-resources','center-jarvis'].forEach((id) => $('#'+id).innerHTML = `<div class="center-empty">Unable to load this workspace: ${escapeHtml(e.message)}</div>`);
    $('#center-health-label').textContent = 'Unavailable'; $('#center-health-score').textContent = '!';
  }
  if (kind !== 'operations') renderCenterActivity();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function setCenterTab(tab) {
  document.querySelectorAll('[data-center-tab]').forEach((b) => b.classList.toggle('active', b.dataset.centerTab === tab));
  document.querySelectorAll('.center-panel').forEach((p) => p.classList.toggle('active', p.id === `center-${tab}`));
}
function centerMetric(label, value, note='') { return `<article class="center-card"><span class="muted">${escapeHtml(label)}</span><strong class="big">${escapeHtml(value)}</strong><p>${escapeHtml(note)}</p></article>`; }
function cephHealthCardHtml(h) {
  if (!h || !h.configured) return '';
  if (!h.reachable) {
    return `<article class="center-card center-wide"><h3>Ceph cluster health</h3><p class="error">Ceph endpoint unreachable: ${escapeHtml(h.error || 'unknown error')}</p></article>`;
  }
  const cls = h.overallStatus === 'HEALTH_OK' ? 'good' : h.overallStatus === 'HEALTH_WARN' ? 'warn' : 'risk';
  const poolRows = (h.pools || []).map((p) =>
    `<div class="status-row"><span class="status-key">${escapeHtml(p.name)}</span><span class="status-val">${fmtBytes(p.usedBytes)} / ${fmtBytes(p.totalBytes)} · ${p.pgNum} PGs</span></div>`
  ).join('') || '<p class="muted">No pools reported.</p>';
  return `<article class="center-card center-wide">
    <h3><span class="fleet-dot ${cls}"></span> Ceph cluster health — ${escapeHtml(h.overallStatus)}</h3>
    <div class="center-grid">${centerMetric('OSDs up', `${h.osds.up}/${h.osds.total}`, `${h.osds.in} in the cluster`)}${centerMetric('Placement groups', String(h.pgs.total), `${h.pgs.activeClean} active+clean`)}</div>
    <div class="status-list">${poolRows}</div>
  </article>`;
}
const JARVIS_ACTION_LABELS = [
  ['create_instance', 'Create instance'],
  ['recreate_instance', 'Recreate instance (destructive)'],
  ['create_backup', 'Create backup'],
  ['create_snapshot', 'Create snapshot'],
  ['delete_snapshot', 'Delete snapshot'],
  ['restore_snapshot', 'Restore snapshot'],
  ['start_instance', 'Start instance'],
  ['stop_instance', 'Stop instance'],
  ['restart_instance', 'Restart instance'],
  ['delete_instance', 'Delete instance'],
  ['set_instance_profiles', 'Change instance profiles'],
  ['update_instance_config', 'Update instance configuration'],
  ['create_network', 'Create network'],
  ['create_storage_pool', 'Create storage pool'],
  ['create_profile', 'Create profile'],
  ['move_instance', 'Move instance'],
  ['evacuate_member', 'Evacuate cluster member'],
  ['restore_member', 'Restore cluster member'],
];
function jarvisBaseUrlPlaceholder(provider) {
  return provider === 'openai' ? 'https://api.groq.com/openai/v1' : 'http://ollama.local:11434';
}
async function renderJarvisTab() {
  const isAdmin = document.body.dataset.role === 'admin';
  let status = { enabled: false };
  try { status = await api('GET', '/api/assistant/status'); } catch (_e) { /* leave default */ }
  let cfg = null;
  if (isAdmin) {
    try { cfg = await api('GET', '/api/assistant/config'); } catch (_e) { cfg = null; }
  }
  const statusLine = status.enabled
    ? `<p class="eyebrow">Jarvis AI</p><h3>Enabled${cfg?.provider ? ` — ${escapeHtml(cfg.provider)}` : ''}</h3>`
    : `<p class="eyebrow">Jarvis AI</p><h3>Not configured</h3>`;
  if (!isAdmin) {
    $('#center-jarvis').innerHTML = `<div class="center-grid"><article class="center-card center-wide">${statusLine}<p>Log and error explanations are available wherever this indicator shows Enabled. Ask an administrator to configure a provider.</p></article></div>`;
    return;
  }
  const providerOptions = ['', 'anthropic', 'openai', 'gemini', 'ollama', 'openrouter']
    .map((p) => `<option value="${p}" ${cfg?.provider === p ? 'selected' : ''}>${p === '' ? 'Not configured' : p}</option>`).join('');
  const needsKey = cfg && ['anthropic', 'openai', 'gemini', 'openrouter'].includes(cfg.provider);
  // "openai" isn't just OpenAI itself — it's this app's generic OpenAI-compatible-API
  // provider (the same adapter Ollama already rides on via a custom baseUrl below), so
  // a custom base URL lets it target any OpenAI-compatible endpoint, e.g. a free-tier
  // host like Groq (https://api.groq.com/openai/v1) or Cerebras, with the user's own
  // key from that service — no separate provider entry needed.
  const needsBaseUrl = cfg && ['ollama', 'openai'].includes(cfg.provider);
  $('#center-jarvis').innerHTML = `<div class="center-grid">
    <article class="center-card center-wide">
      ${statusLine}
      <form id="jarvis-config-form" class="jarvis-form">
        <label>Provider<select id="jarvis-provider">${providerOptions}</select></label>
        <label id="jarvis-key-row" class="${needsKey ? '' : 'hidden'}">API key<input id="jarvis-apikey" type="password" placeholder="${cfg?.hasCredential ? '(unchanged — leave blank to keep)' : ''}" autocomplete="off" /></label>
        <label id="jarvis-baseurl-row" class="${needsBaseUrl ? '' : 'hidden'}">Base URL (optional)<input id="jarvis-baseurl" type="text" value="${escapeHtml(cfg?.baseUrl || '')}" placeholder="${jarvisBaseUrlPlaceholder(cfg?.provider)}" /><small class="muted">For "openai", point this at any OpenAI-compatible endpoint (e.g. a free-tier host like Groq — include the full path, such as https://api.groq.com/openai/v1) with that service's own API key above. Leave blank for the real OpenAI API.</small></label>
        <label>Model override (optional)<input id="jarvis-model" type="text" value="${escapeHtml(cfg?.model || '')}" placeholder="provider default" /></label>
        <label>$ per 1M input tokens (optional)<input id="jarvis-price-input" type="number" min="0" step="0.01" value="${cfg?.pricePerMillionInputTokens ?? ''}" placeholder="e.g. 3.00" /></label>
        <label>$ per 1M output tokens (optional)<input id="jarvis-price-output" type="number" min="0" step="0.01" value="${cfg?.pricePerMillionOutputTokens ?? ''}" placeholder="e.g. 15.00" /></label>
        <div class="jarvis-actions">
          <button class="primary" type="submit">Save</button>
          <button class="ghost" type="button" id="jarvis-test">Test connection</button>
          <button class="ghost" type="button" id="jarvis-clear">Clear</button>
        </div>
        <p id="jarvis-result" class="muted"></p>
      </form>
    </article>
    <article class="center-card center-wide">
      <p class="eyebrow">Jarvis AI</p>
      <h3>Allowed actions</h3>
      <p class="muted">Jarvis always proposes an action for a human to approve — it never executes anything on its own. Uncheck an action here to stop Jarvis from proposing it at all; approval of an already-issued proposal is also blocked if policy changes before it's approved.</p>
      <form id="jarvis-policy-form" class="jarvis-policy-form">
        ${JARVIS_ACTION_LABELS.map(([kind, label]) => `<label class="jarvis-policy-row"><input type="checkbox" data-action-kind="${kind}" ${cfg?.disabledActions?.includes(kind) ? '' : 'checked'} /> ${escapeHtml(label)}</label>`).join('')}
        <div class="jarvis-actions">
          <button class="primary" type="submit">Save allowed actions</button>
        </div>
        <p id="jarvis-policy-result" class="muted"></p>
      </form>
    </article>
    <article class="center-card center-wide">
      <p class="eyebrow">Jarvis AI</p>
      <h3>Usage</h3>
      <div id="jarvis-usage-body"><p class="muted">Loading…</p></div>
      <div class="jarvis-actions">
        <button class="ghost" type="button" id="jarvis-usage-reset">Reset usage</button>
      </div>
      <p id="jarvis-usage-result" class="muted"></p>
    </article>
  </div>`;
  const providerSel = $('#jarvis-provider');
  providerSel.addEventListener('change', () => {
    const p = providerSel.value;
    $('#jarvis-key-row').classList.toggle('hidden', !['anthropic', 'openai', 'gemini', 'openrouter'].includes(p));
    $('#jarvis-baseurl-row').classList.toggle('hidden', !['ollama', 'openai'].includes(p));
    $('#jarvis-baseurl').placeholder = jarvisBaseUrlPlaceholder(p);
  });
  $('#jarvis-config-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inPrice = $('#jarvis-price-input').value.trim();
    const outPrice = $('#jarvis-price-output').value.trim();
    const body = {
      provider: providerSel.value, baseUrl: $('#jarvis-baseurl').value.trim(), model: $('#jarvis-model').value.trim(),
      pricePerMillionInputTokens: inPrice === '' ? null : Number(inPrice),
      pricePerMillionOutputTokens: outPrice === '' ? null : Number(outPrice),
    };
    const key = $('#jarvis-apikey').value;
    if (key) body.apiKey = key;
    try { await api('PUT', '/api/assistant/config', body); $('#jarvis-result').textContent = 'Saved.'; await renderJarvisTab(); }
    catch (err) { $('#jarvis-result').textContent = `Save failed: ${err.message}`; }
  });
  $('#jarvis-policy-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const disabledActions = [...document.querySelectorAll('#jarvis-policy-form input[data-action-kind]')]
      .filter((el) => !el.checked)
      .map((el) => el.dataset.actionKind);
    try { await api('PUT', '/api/assistant/policy', { disabledActions }); $('#jarvis-policy-result').textContent = 'Saved.'; }
    catch (err) { $('#jarvis-policy-result').textContent = `Save failed: ${err.message}`; }
  });
  $('#jarvis-test').addEventListener('click', async () => {
    const body = { provider: providerSel.value, baseUrl: $('#jarvis-baseurl').value.trim(), model: $('#jarvis-model').value.trim() };
    const key = $('#jarvis-apikey').value;
    if (key) body.apiKey = key;
    $('#jarvis-result').textContent = 'Testing…';
    try {
      const res = await api('POST', '/api/assistant/config/test', body);
      $('#jarvis-result').textContent = res.ok ? 'Connection succeeded.' : `Connection failed: ${res.error}`;
    } catch (err) { $('#jarvis-result').textContent = `Test failed: ${err.message}`; }
  });
  $('#jarvis-clear').addEventListener('click', async () => {
    if (!(await confirmDialog('Clear the configured Jarvis AI provider?'))) return;
    try { await api('DELETE', '/api/assistant/config'); await renderJarvisTab(); }
    catch (err) { $('#jarvis-result').textContent = `Clear failed: ${err.message}`; }
  });
  $('#jarvis-usage-reset').addEventListener('click', async () => {
    if (!(await confirmDialog('Reset all recorded Jarvis token usage?'))) return;
    try { await api('POST', '/api/assistant/usage/reset'); $('#jarvis-usage-result').textContent = 'Reset.'; await loadJarvisUsage(); }
    catch (err) { $('#jarvis-usage-result').textContent = `Reset failed: ${err.message}`; }
  });
  await loadJarvisUsage();
}

async function loadJarvisUsage() {
  const body = $('#jarvis-usage-body');
  if (!body) return;
  let usage;
  try { usage = await api('GET', '/api/assistant/usage'); }
  catch (e) { body.innerHTML = `<p class="muted">Unable to load usage: ${escapeHtml(e.message)}</p>`; return; }
  const fmtCost = (c) => (c == null ? '—' : `$${c.toFixed(2)}`);
  // Cache tokens only ever come from the Anthropic provider (see lib/assistantProviders/
  // anthropic.js) — every other provider's totals carry 0 for both, so this fragment is
  // silently omitted for them rather than cluttering the row with "0 cached".
  const cacheFragment = (t) => (t.cacheWriteTokens || t.cacheReadTokens)
    ? ` (${t.cacheWriteTokens.toLocaleString()} cache-write, ${t.cacheReadTokens.toLocaleString()} cache-read)`
    : '';
  const providerRows = Object.entries(usage.byProvider)
    .map(([p, t]) => `<div><span>${escapeHtml(p)}</span><strong>${t.inputTokens.toLocaleString()} in${cacheFragment(t)} / ${t.outputTokens.toLocaleString()} out · ${t.turns} turn${t.turns === 1 ? '' : 's'} · ${fmtCost(t.estimatedCostUsd)}</strong></div>`)
    .join('');
  body.innerHTML = `<div class="fleet-metrics">
    <div><span>Total</span><strong>${usage.totals.inputTokens.toLocaleString()} in / ${usage.totals.outputTokens.toLocaleString()} out · ${usage.totals.turns} turn${usage.totals.turns === 1 ? '' : 's'}</strong></div>
    <div><span>Estimated cost</span><strong>${usage.totals.estimatedCostUsd == null ? 'Set pricing above to estimate cost' : fmtCost(usage.totals.estimatedCostUsd)}</strong></div>
    ${providerRows}
  </div>`;
}
async function refreshOperationsCenter() {
  try { await dashboardPoller.poke({ force: true }); await renderOperationsCenter(); }
  catch (error) { toast(error.message, 'error'); }
}
async function renderOperationsCenter() {
  const infrastructure = confidenceData.infrastructure;
  const recommendations = infrastructure?.recommendations || [];
  const score = infrastructure?.score;
  $('#center-health-score').textContent = Number.isFinite(score) ? String(score) : '—';
  $('#center-health-label').textContent = infrastructure?.label || 'Not evaluated';
  $('#center-overview').innerHTML = `<div class="center-grid">
    ${centerMetric('Infrastructure confidence', Number.isFinite(score) ? `${score}%` : '—', infrastructure?.label || 'Awaiting operational signals')}
    ${centerMetric('Workloads evaluated', infrastructure?.workloadCount ?? 0, 'Explainable workload confidence results')}
    ${centerMetric('Recommended actions', recommendations.length, recommendations.length ? 'Prioritized by urgency and confidence gain' : 'No immediate actions identified')}
    ${centerMetric('Session activity', eventsLog.length, 'Meaningful actions recorded during this session')}
  </div>`;
  $('#center-health').innerHTML = `<div class="center-grid">${Object.entries(infrastructure?.categories || {}).map(([key, value]) => centerMetric(key.replace(/^./, (c) => c.toUpperCase()), `${value}%`, 'Category confidence')).join('') || '<div class="center-empty center-wide">Confidence categories are not available.</div>'}</div>`;
  $('#center-resources').innerHTML = `<div class="recommendation-list">${recommendations.map((rec) => `<article class="recommendation-card"><header><div><p class="eyebrow priority-${escapeHtml(rec.priority || 'medium')}">${escapeHtml(rec.priority || 'medium')} priority</p><h3>${escapeHtml(rec.title || rec.category)}</h3></div><strong>+${rec.potentialGain}</strong></header><p><b>${escapeHtml(rec.workload)}:</b> ${escapeHtml(rec.text)}</p><div class="recommendation-meta"><span>${escapeHtml(rec.category)}</span><span>≈ ${Number(rec.estimatedMinutes || 5)} min</span><span>Potential confidence gain +${rec.potentialGain}</span></div></article>`).join('') || '<div class="center-empty">No immediate confidence improvements were identified.</div>'}</div>`;
  const timeline = eventsLog.map((event) => `<article class="operations-event ${escapeHtml(event.kind)}"><span class="operations-event-icon">${event.kind === 'error' ? '!' : event.kind === 'success' ? '✓' : '•'}</span><div><strong>${escapeHtml(event.text)}</strong><p>${event.kind === 'error' ? 'Action requires review.' : event.kind === 'success' ? 'Operation completed successfully.' : 'Operational activity recorded.'}</p></div><time>${new Date(event.ts).toLocaleString()}</time></article>`).join('');
  $('#center-activity').innerHTML = `<div class="operations-timeline">${timeline || '<div class="center-empty">No operational activity has been recorded in this session.</div>'}</div>`;
  $('#center-actions').innerHTML = `<div class="center-grid"><article class="center-card center-wide"><p class="eyebrow">Operating principle</p><h3>Observe → Understand → Prioritize → Act → Verify</h3><p>Use recommendations to address the highest-value issue, then refresh confidence to verify improvement.</p><button class="primary" type="button" id="operations-refresh">↻ Refresh operational picture</button></article></div>`;
  $('#operations-refresh')?.addEventListener('click', refreshOperationsCenter);
  const top = recommendations[0];
  $('#center-recommendation-title').textContent = top ? `${top.workload}: ${top.title || top.category}` : 'No urgent action identified';
  $('#center-recommendation-text').textContent = top ? `${top.text} Estimated time ${top.estimatedMinutes || 5} minutes; potential confidence gain +${top.potentialGain}.` : 'The evaluated operational signals do not currently identify a high-value next action.';
  try { await renderJarvisTab(); } catch (_e) { $('#center-jarvis').innerHTML = '<div class="center-empty">Unable to load Jarvis AI status.</div>'; }
}
const AUDIT_TYPES = ['auth', 'server', 'user', 'instance', 'snapshot', 'resource', 'recommendation', 'api'];
async function loadAuditCenter() {
  $('#center-health-label').textContent = 'Recorded'; $('#center-health-score').textContent = '✓';
  $('#center-recommendation-title').textContent = 'Audit history';
  $('#center-recommendation-text').textContent = 'Every change, login, and denied attempt is recorded here.';
  ['center-health', 'center-resources', 'center-actions'].forEach((id) => { $('#' + id).innerHTML = '<div class="center-empty">The audit history is shown in the Overview tab.</div>'; });
  const typeOpts = ['<option value="">All types</option>', ...AUDIT_TYPES.map((t) => `<option value="${t}">${t}</option>`)].join('');
  $('#center-overview').innerHTML = `
    <div class="audit-filters">
      <select id="audit-type">${typeOpts}</select>
      <input id="audit-user" placeholder="user" />
      <select id="audit-outcome"><option value="">Any outcome</option><option value="success">success</option><option value="failure">failure</option></select>
      <button type="button" id="audit-refresh">Refresh</button>
    </div>
    ${assistantEnabled ? '<p class="muted">Explanations are generated by the configured AI provider\'s API — the selected audit entry is sent for processing.</p>' : ''}
    <div class="center-table-wrap">
      <table><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th><th>Resource</th><th>Result</th><th></th></tr></thead><tbody id="audit-rows"></tbody></table>
    </div>`;
  $('#audit-refresh').addEventListener('click', refreshAudit);
  $('#audit-type').addEventListener('change', refreshAudit);
  $('#audit-outcome').addEventListener('change', refreshAudit);
  $('#audit-user').addEventListener('keydown', (e) => { if (e.key === 'Enter') refreshAudit(); });
  await refreshAudit();
}
async function refreshAudit() {
  const type = $('#audit-type').value, username = $('#audit-user').value.trim(), outcome = $('#audit-outcome').value;
  const qs = new URLSearchParams({ limit: '500' });
  if (type) qs.set('type', type);
  if (username) qs.set('username', username);
  if (outcome) qs.set('outcome', outcome);
  let rows;
  try { rows = await api('GET', `/api/operations/audit?${qs.toString()}`); }
  catch (e) { $('#audit-rows').innerHTML = `<tr><td colspan="7" class="center-empty">${escapeHtml(e.message)}</td></tr>`; return; }
  lastAuditRows = Array.isArray(rows) ? rows : [];
  $('#audit-rows').innerHTML = renderAuditRows(lastAuditRows);
  $('#audit-rows').querySelectorAll('[data-explain-audit]').forEach((b) => b.addEventListener('click', () => {
    const entry = lastAuditRows[Number(b.dataset.explainAudit)];
    if (entry) openExplainDialog(formatAuditEntryForExplain(entry), 'audit', entry.action);
  }));
}

// Shared <tr> template for an audit row — used by both the general Audit Center
// (refreshAudit) and the GitOps Center's per-server audit tab (loadGitopsAuditTab), so the
// audit-fail styling and Explain-button wiring only exist in one place. The caller is
// responsible for indexing its own row array by the same position for the Explain click
// handler (data-explain-audit="i"), since the two tabs show different row sets.
function renderAuditRows(rows) {
  return rows.map((e, i) => `<tr class="${e.outcome === 'failure' ? 'audit-fail' : ''}"><td>${escapeHtml(new Date(e.timestamp).toLocaleString())}</td><td>${escapeHtml(e.username)}</td><td>${escapeHtml(e.role || '')}</td><td>${escapeHtml(e.action)}</td><td>${escapeHtml(e.resource || '')}</td><td>${escapeHtml(e.outcome)} (${escapeHtml(String(e.status))})</td><td>${e.outcome === 'failure' && assistantEnabled ? `<button class="ghost compact" data-explain-audit="${i}" type="button">Explain</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="center-empty">No audit events match.</td></tr>';
}

function formatAuditEntryForExplain(e) {
  return `Action: ${e.action}\nUser: ${e.username} (${e.role || 'unknown role'})\nResource: ${e.resource || 'n/a'}\nOutcome: ${e.outcome} (status ${e.status})\nTime: ${new Date(e.timestamp).toLocaleString()}`;
}
async function loadUpdatesCenter() {
  let data;
  try { data = await api('GET', '/api/updates'); }
  catch (e) {
    $('#center-overview').innerHTML = `<div class="center-empty">Unable to load update status: ${escapeHtml(e.message)}</div>`;
    ['center-resources', 'center-health', 'center-actions'].forEach((id) => { $('#' + id).innerHTML = '<div class="center-empty">Unable to load update status.</div>'; });
    return;
  }
  const daemonEntries = Object.entries(data.daemon || {});
  lastDaemonEntries = daemonEntries;
  const outdatedCount = daemonEntries.filter(([, d]) => d.outdated).length;
  const mismatchedCount = daemonEntries.filter(([, d]) => d.mismatched).length;
  const latest = data.latestIncusVersion ? data.latestIncusVersion.version : 'unknown';
  const imageRows = [];
  Object.entries(data.images || {}).forEach(([serverId, byInstance]) => {
    Object.entries(byInstance || {}).forEach(([instanceName, img]) => {
      imageRows.push({ serverId, instanceName, currentSerial: img.currentSerial, latestSerial: img.latestSerial, outdated: img.outdated });
    });
  });
  lastImageRows = imageRows;
  const outdatedImageCount = imageRows.filter((r) => r.outdated === true).length;
  imageFreshnessCache = {};
  for (const [serverId, byInstance] of Object.entries(data.images || {})) {
    for (const [instanceName, entry] of Object.entries(byInstance)) {
      imageFreshnessCache[`${serverId}:${instanceName}`] = entry;
    }
  }
  const guestUpdateRows = [];
  Object.entries(data.guestUpdates || {}).forEach(([serverId, byInstance]) => {
    Object.entries(byInstance || {}).forEach(([instanceName, entry]) => {
      guestUpdateRows.push({ serverId, instanceName, available: entry.available, pending: entry.pending, packageManager: entry.os });
    });
  });
  lastGuestUpdateRows = guestUpdateRows;
  const pendingGuestUpdateCount = guestUpdateRows.filter((r) => r.available && r.pending > 0).length;
  $('#center-health-label').textContent = (outdatedCount || mismatchedCount) ? 'Attention' : 'Current';
  $('#center-health-score').textContent = (outdatedCount || mismatchedCount) ? `${outdatedCount + mismatchedCount} flagged` : 'Up to date';
  $('#center-recommendation-title').textContent = (outdatedCount || mismatchedCount) ? 'Some servers need attention' : 'Everything is current';
  $('#center-recommendation-text').textContent = `Latest known Incus release: ${latest}.`;
  const canRescan = ['operator', 'admin'].includes(document.body.dataset.role);
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Latest Incus release', latest, 'From GitHub, checked daily')}${centerMetric('Servers outdated', String(outdatedCount), 'Behind the latest release')}${centerMetric('Version mismatches', String(mismatchedCount), 'Cluster members disagree')}${centerMetric('Images outdated', String(outdatedImageCount), 'Instances running a stale build')}${centerMetric('Instances with pending updates', String(pendingGuestUpdateCount), 'Guest package updates available')}</div>${canRescan ? `<div class="snap-row"><button type="button" id="updates-rescan" class="ghost compact">Rescan now</button><span id="updates-rescan-msg" class="metric-note"></span></div>` : ''}${assistantEnabled ? '<p class="muted">Explanations are generated by the configured AI provider\'s API — the selected row is sent for processing.</p>' : ''}`;
  $('#updates-rescan')?.addEventListener('click', async () => {
    const btn = $('#updates-rescan'); const msg = $('#updates-rescan-msg');
    if (msg) msg.textContent = 'Scanning…';
    btn.disabled = true;
    try {
      await api('POST', '/api/updates/rescan');
      toast('Update scan refreshed.', 'success');
      await loadUpdatesCenter();
    } catch (e) {
      if (msg) msg.textContent = e.message; else await alertDialog(e.message);
    } finally {
      const stillThere = $('#updates-rescan'); if (stillThere) stillThere.disabled = false;
    }
  });
  const rows = daemonEntries.map(([serverId, d], i) => {
    const name = (servers.find((s) => s.id === serverId) || {}).name || serverId;
    const flags = [d.outdated ? 'outdated' : '', d.mismatched ? 'mismatched' : ''].filter(Boolean).join(', ') || 'current';
    const explain = (d.outdated || d.mismatched) && assistantEnabled ? `<button class="ghost compact" data-explain-daemon="${i}" type="button">Explain</button><button class="ghost compact" data-fix-daemon="${i}" type="button">Suggest a fix</button>` : '';
    return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(d.version || 'unknown')}</td><td>${escapeHtml(flags)}</td><td>${explain}</td></tr>`;
  }).join('');
  $('#center-resources').innerHTML = `<div class="center-table-wrap"><table><thead><tr><th>Server</th><th>Version</th><th>Status</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="center-empty">No servers scanned yet.</td></tr>'}</tbody></table></div>`;
  $('#center-resources').querySelectorAll('[data-explain-daemon]').forEach((b) => b.addEventListener('click', () => {
    const entry = lastDaemonEntries[Number(b.dataset.explainDaemon)];
    if (!entry) return;
    const [serverId, d] = entry;
    const name = (servers.find((s) => s.id === serverId) || {}).name || serverId;
    openExplainDialog(formatUpdateRowForExplain('daemon', { name, ...d, latest }), 'update', name);
  }));
  $('#center-resources').querySelectorAll('[data-fix-daemon]').forEach((b) => b.addEventListener('click', () => {
    const entry = lastDaemonEntries[Number(b.dataset.fixDaemon)];
    if (!entry) return;
    const [serverId, d] = entry;
    const name = (servers.find((s) => s.id === serverId) || {}).name || serverId;
    askJarvisAbout(`Suggest how to address this:\n${formatUpdateRowForExplain('daemon', { name, ...d, latest })}`);
  }));
  const imageTableRows = imageRows.map((r, i) => {
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    const status = r.outdated ? 'outdated' : 'current';
    const explain = r.outdated && assistantEnabled ? `<button class="ghost compact" data-explain-image="${i}" type="button">Explain</button><button class="ghost compact" data-fix-image="${i}" type="button">Suggest a fix</button>` : '';
    return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(r.instanceName)}</td><td>${escapeHtml(r.currentSerial ?? 'unknown')}</td><td>${escapeHtml(r.latestSerial ?? 'unknown')}</td><td>${escapeHtml(status)}</td><td>${explain}</td></tr>`;
  }).join('');
  $('#center-health').innerHTML = `<div class="center-table-wrap"><table><thead><tr><th>Server</th><th>Instance</th><th>Current build</th><th>Available build</th><th>Status</th><th></th></tr></thead><tbody>${imageTableRows || '<tr><td colspan="6" class="center-empty">No instances scanned yet.</td></tr>'}</tbody></table></div>`;
  $('#center-health').querySelectorAll('[data-explain-image]').forEach((b) => b.addEventListener('click', () => {
    const r = lastImageRows[Number(b.dataset.explainImage)];
    if (!r) return;
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    openExplainDialog(formatUpdateRowForExplain('image', { name, ...r }), 'update', `${name} / ${r.instanceName}`);
  }));
  $('#center-health').querySelectorAll('[data-fix-image]').forEach((b) => b.addEventListener('click', () => {
    const r = lastImageRows[Number(b.dataset.fixImage)];
    if (!r) return;
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    askJarvisAbout(`Suggest how to address this:\n${formatUpdateRowForExplain('image', { name, ...r })}`);
  }));
  const guestUpdateTableRows = guestUpdateRows.map((r, i) => {
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    const status = !r.available ? 'unavailable' : r.pending > 0 ? 'outdated' : 'current';
    const explain = r.available && r.pending > 0 && assistantEnabled ? `<button class="ghost compact" data-explain-guest="${i}" type="button">Explain</button><button class="ghost compact" data-fix-guest="${i}" type="button">Suggest a fix</button>` : '';
    return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(r.instanceName)}</td><td>${escapeHtml(r.packageManager || 'unknown')}</td><td>${escapeHtml(r.pending ?? 'unknown')}</td><td>${escapeHtml(status)}</td><td>${explain}</td></tr>`;
  }).join('');
  $('#center-actions').innerHTML = `<div class="center-table-wrap"><table><thead><tr><th>Server</th><th>Instance</th><th>Package manager</th><th>Pending</th><th>Status</th><th></th></tr></thead><tbody>${guestUpdateTableRows || '<tr><td colspan="6" class="center-empty">No instances scanned yet.</td></tr>'}</tbody></table></div>`;
  $('#center-actions').querySelectorAll('[data-explain-guest]').forEach((b) => b.addEventListener('click', () => {
    const r = lastGuestUpdateRows[Number(b.dataset.explainGuest)];
    if (!r) return;
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    openExplainDialog(formatUpdateRowForExplain('guest', { name, ...r }), 'update', `${name} / ${r.instanceName}`);
  }));
  $('#center-actions').querySelectorAll('[data-fix-guest]').forEach((b) => b.addEventListener('click', () => {
    const r = lastGuestUpdateRows[Number(b.dataset.fixGuest)];
    if (!r) return;
    const name = (servers.find((s) => s.id === r.serverId) || {}).name || r.serverId;
    askJarvisAbout(`Suggest how to address this:\n${formatUpdateRowForExplain('guest', { name, ...r })}`);
  }));
}

async function loadGitopsCenter() {
  const role = document.body.dataset.role;
  const isAdmin = role === 'admin';
  const canOperate = ['operator', 'admin'].includes(role);
  let driftData;
  try { driftData = await api('GET', '/api/gitops/drift'); }
  catch (e) {
    $('#center-overview').innerHTML = `<div class="center-empty">Unable to load GitOps drift: ${escapeHtml(e.message)}</div>`;
    $('#center-resources').innerHTML = '<div class="center-empty">Unable to load GitOps drift.</div>';
    return;
  }
  const drift = driftData.drift || [];
  const actionable = drift.filter((d) => d.status !== 'not-actionable');
  const informational = drift.filter((d) => d.status === 'not-actionable');
  $('#center-health-label').textContent = actionable.length ? 'Attention' : 'In sync';
  $('#center-health-score').textContent = actionable.length ? `${actionable.length} proposed` : 'No drift';
  $('#center-recommendation-title').textContent = actionable.length ? 'Review proposed changes' : 'Everything matches its declared state';
  $('#center-recommendation-text').textContent = informational.length ? `${informational.length} item(s) need manual attention (no automated path yet).` : 'No manual follow-up needed.';

  let configSection = '<p class="muted">Select a server to configure its GitOps repo.</p>';
  let filesSection = '';
  if (currentServer && isAdmin) {
    let cfg = null;
    try { cfg = (await api('GET', `/api/gitops/config/${currentServer}`)).config; } catch (_e) { cfg = null; }
    configSection = `<form id="gitops-config-form" class="jarvis-form">
      <label>Repo URL<input id="gitops-url" type="text" value="${escapeHtml(cfg?.url || '')}" placeholder="https://example.com/org/repo.git" /></label>
      <label>Branch<input id="gitops-branch" type="text" value="${escapeHtml(cfg?.branch || 'main')}" /></label>
      <label>Path (optional)<input id="gitops-path" type="text" value="${escapeHtml(cfg?.path || '')}" placeholder="servers/${escapeHtml((servers.find((s) => s.id === currentServer) || {}).name || '')}" /></label>
      <label>Access token (optional)<input id="gitops-token" type="password" placeholder="${cfg?.tokenConfigured ? '(unchanged — leave blank to keep)' : ''}" autocomplete="off" /></label>
      <label>Sync every <input id="gitops-interval" type="number" min="1" value="${cfg?.intervalMinutes ?? 10}" style="width:5rem" /> minutes</label>
      <label><input type="checkbox" id="gitops-enabled" ${cfg?.enabled ? 'checked' : ''} /> Enabled</label>
      <label><input type="checkbox" id="gitops-auto-apply" ${cfg?.autoApplyInstanceConfig ? 'checked' : ''} /> Auto-apply instance config changes (cpu/memory/cloud-init) without manual approval</label>
      <div class="jarvis-actions">
        <button class="primary" type="submit">Save</button>
        ${canOperate ? '<button class="ghost" type="button" id="gitops-sync-now">Sync now</button>' : ''}
      </div>
      <p id="gitops-config-result" class="muted"></p>
    </form>`;
    if (cfg?.url) {
      let files = [];
      try { files = (await api('GET', `/api/gitops/config/${currentServer}/files`)).files || []; } catch (_e) { files = []; }
      const fileRows = files.map((f) => `<tr><td>${escapeHtml(f.kind)}</td><td>${escapeHtml(f.name)}</td><td>${escapeHtml(f.path)}</td><td><button class="ghost compact" type="button" data-gitops-edit-file="${escapeHtml(f.kind)}::${escapeHtml(f.name)}">Edit</button> <button class="ghost compact" type="button" data-gitops-revert-file="${escapeHtml(f.kind)}::${escapeHtml(f.name)}">Revert</button> <button class="ghost compact" type="button" data-gitops-delete-file="${escapeHtml(f.kind)}::${escapeHtml(f.name)}">Delete</button></td></tr>`).join('');
      filesSection = `<h3>Declared files</h3>
        <div class="jarvis-actions">
          <button class="ghost compact" type="button" id="gitops-new-instance">New instance file</button>
          <button class="ghost compact" type="button" id="gitops-new-profile">New profile file</button>
          <button class="ghost compact" type="button" id="gitops-new-network">New network file</button>
          <button class="ghost compact" type="button" id="gitops-new-storage-pool">New storage pool file</button>
        </div>
        <div class="center-table-wrap"><table><thead><tr><th>Kind</th><th>Name</th><th>Path</th><th></th></tr></thead><tbody>${fileRows || '<tr><td colspan="4" class="center-empty">Nothing declared yet.</td></tr>'}</tbody></table></div>`;
    }
  }
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Proposed changes', String(actionable.length), 'Awaiting approval')}${centerMetric('Needs manual attention', String(informational.length), 'No automated path yet')}</div><h3>Repo configuration</h3>${configSection}${filesSection}`;

  $('#gitops-config-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      url: $('#gitops-url').value.trim(), branch: $('#gitops-branch').value.trim(), path: $('#gitops-path').value.trim(),
      enabled: $('#gitops-enabled').checked, intervalMinutes: Number($('#gitops-interval').value) || 10,
      autoApplyInstanceConfig: $('#gitops-auto-apply').checked,
    };
    const token = $('#gitops-token').value;
    if (token) body.token = token;
    try { await api('PUT', `/api/gitops/config/${currentServer}`, body); $('#gitops-config-result').textContent = 'Saved.'; await loadGitopsCenter(); }
    catch (err) { $('#gitops-config-result').textContent = `Save failed: ${err.message}`; }
  });
  $('#gitops-sync-now')?.addEventListener('click', async () => {
    const btn = $('#gitops-sync-now'); btn.disabled = true;
    try { await api('POST', `/api/gitops/config/${currentServer}/sync-now`); toast('GitOps sync complete.', 'success'); await loadGitopsCenter(); }
    catch (err) { toast(`Sync failed: ${err.message}`, 'error'); }
    finally { const stillThere = $('#gitops-sync-now'); if (stillThere) stillThere.disabled = false; }
  });
  $('#gitops-new-instance')?.addEventListener('click', () => newGitopsFile('instance'));
  $('#gitops-new-profile')?.addEventListener('click', () => newGitopsFile('profile'));
  $('#gitops-new-network')?.addEventListener('click', () => newGitopsFile('network'));
  $('#gitops-new-storage-pool')?.addEventListener('click', () => newGitopsFile('storage-pool'));
  $('#center-overview').querySelectorAll('[data-gitops-edit-file]').forEach((b) => b.addEventListener('click', () => {
    const [kind, name] = b.dataset.gitopsEditFile.split('::');
    editGitopsFile(kind, name);
  }));
  $('#center-overview').querySelectorAll('[data-gitops-revert-file]').forEach((b) => b.addEventListener('click', () => {
    const [kind, name] = b.dataset.gitopsRevertFile.split('::');
    revertGitopsFile(kind, name, b);
  }));
  $('#center-overview').querySelectorAll('[data-gitops-delete-file]').forEach((b) => b.addEventListener('click', () => {
    const [kind, name] = b.dataset.gitopsDeleteFile.split('::');
    deleteGitopsFile(kind, name, b);
  }));

  const rowHtml = (d) => {
    const serverName = (servers.find((s) => s.id === d.serverId) || {}).name || d.serverId;
    const actions = d.status === 'not-actionable'
      ? '<span class="muted">No automated action</span>'
      : (canOperate ? `<button class="ghost compact" data-gitops-approve="${d.id}" type="button">Approve</button><button class="ghost compact" data-gitops-reject="${d.id}" type="button">Reject</button>` : '');
    // Captured once, at detection time, in the same reconciler tick that already had live
    // config in hand — same staleness tradeoff the description text next to it already has,
    // and self-corrects within one poll cycle. Approval always re-fetches live state fresh
    // regardless of what this preview showed (see executeApprovedAction.js).
    const diffHtml = Array.isArray(d.diff) && d.diff.length
      ? `<details><summary>Show changes (${d.diff.length})</summary><table><thead><tr><th>Field</th><th>Current</th><th>Declared</th></tr></thead><tbody>${d.diff.map((f) => `<tr><td>${escapeHtml(f.field)}</td><td><code>${escapeHtml(f.oldValue || '(empty)')}</code></td><td><code>${escapeHtml(f.newValue || '(empty)')}</code></td></tr>`).join('')}</tbody></table></details>`
      : '';
    return `<tr><td>${escapeHtml(serverName)}</td><td>${escapeHtml(d.kind)}</td><td>${escapeHtml(d.resourceName || '')}</td><td>${escapeHtml(d.description || '')}${diffHtml}</td><td>${actions}</td></tr>`;
  };
  $('#center-resources').innerHTML = `<div class="center-table-wrap"><table><thead><tr><th>Server</th><th>Kind</th><th>Resource</th><th>Description</th><th></th></tr></thead><tbody>${drift.map(rowHtml).join('') || '<tr><td colspan="5" class="center-empty">No drift detected.</td></tr>'}</tbody></table></div>`;
  $('#center-resources').querySelectorAll('[data-gitops-approve]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await api('POST', `/api/gitops/drift/${b.dataset.gitopsApprove}/approve`); toast('Approved and applied.', 'success'); await loadGitopsCenter(); }
    catch (err) { toast(`Approve failed: ${err.message}`, 'error'); b.disabled = false; }
  }));
  $('#center-resources').querySelectorAll('[data-gitops-reject]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await api('POST', `/api/gitops/drift/${b.dataset.gitopsReject}/reject`); toast('Rejected.', 'success'); await loadGitopsCenter(); }
    catch (err) { toast(`Reject failed: ${err.message}`, 'error'); b.disabled = false; }
  }));

  const kindCounts = {};
  for (const d of drift) kindCounts[d.kind] = (kindCounts[d.kind] || 0) + 1;
  const kindLabels = { recreate_instance: 'Recreate instance', create_instance: 'Create instance', create_profile: 'Create profile', update_instance_config: 'Update instance config', delete_instance: 'Delete instance', create_network: 'Create network', create_storage_pool: 'Create storage pool' };
  $('#center-health').innerHTML = `<div class="center-grid">${Object.entries(kindCounts).map(([kind, count]) => centerMetric(kindLabels[kind] || kind, String(count), 'Detected on last sync')).join('') || '<div class="center-empty center-wide">No drift detected — nothing to break down.</div>'}</div>`;

  const manualHtml = informational.map((d) => {
    const serverName = (servers.find((s) => s.id === d.serverId) || {}).name || d.serverId;
    return `<article class="center-card"><strong>${escapeHtml(d.resourceName || d.kind)}</strong><p>${escapeHtml(serverName)} — ${escapeHtml(d.description || d.kind)}</p></article>`;
  }).join('');
  $('#center-actions').innerHTML = `<div class="center-grid">${manualHtml || '<div class="center-empty center-wide">No items need manual attention.</div>'}</div>`;

  await loadGitopsAuditTab();
}

// Scoped to whichever server is currently selected — shows only the GitOps-attributable
// audit rows for that server (a drift approval's .viaGitOps action, or a file editor
// edit/revert's gitops.* action), distinct from the general Audit Center's everything-view.
async function loadGitopsAuditTab() {
  if (!currentServer) { $('#center-gitops-audit').innerHTML = '<div class="center-empty">Select a server to see its GitOps audit trail.</div>'; return; }
  let rows;
  try { rows = await api('GET', `/api/operations/audit?${new URLSearchParams({ limit: '200', serverId: currentServer })}`); }
  catch (e) { $('#center-gitops-audit').innerHTML = `<div class="center-empty">${escapeHtml(e.message)}</div>`; return; }
  lastGitopsAuditRows = (Array.isArray(rows) ? rows : []).filter((e) => e.action && (e.action.includes('.viaGitOps') || e.action.includes('.autoGitOps') || e.action.startsWith('gitops.')));
  $('#center-gitops-audit').innerHTML = lastGitopsAuditRows.length
    ? `<div class="center-table-wrap"><table><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th><th>Resource</th><th>Result</th><th></th></tr></thead><tbody id="gitops-audit-rows">${renderAuditRows(lastGitopsAuditRows)}</tbody></table></div>`
    : '<div class="center-empty">No GitOps activity recorded yet for this server.</div>';
  $('#gitops-audit-rows')?.querySelectorAll('[data-explain-audit]').forEach((b) => b.addEventListener('click', () => {
    const entry = lastGitopsAuditRows[Number(b.dataset.explainAudit)];
    if (entry) openExplainDialog(formatAuditEntryForExplain(entry), 'audit', entry.action);
  }));
}

// image uses the bare alias for a cloud-init-capable variant (no "images:" CLI-remote prefix —
// that shorthand isn't valid once the source server is pinned explicitly, and the plain
// (non-"/cloud") variant of most linuxcontainers.org images doesn't ship cloud-init at all).
// The devices example on both templates is commented out — uncomment and fill in real
// network/pool names (see "Available resources" below) only if this instance/profile should
// actually attach a NIC and/or a disk; left as-is, it's just documentation and won't create
// anything. An instance's devices are create-time only, same as its cloud-init — there's no way
// to add/change them after the fact through GitOps.
// The nic example uses nictype/parent (for an unmanaged bridge, e.g. a plain host bridge like
// br0) rather than a bare `network:` field, because `network:` only works for an Incus-MANAGED
// network — pointing it at an unmanaged bridge fails at create time with "Network not found"
// (confirmed against a real cluster). The "Available resources" panel below labels each network
// with whichever form actually applies to it.
const GITOPS_FILE_TEMPLATES = {
  instance: 'type: container\nimage: debian/12/cloud\ncpu: "2"\nmemory: "1GiB"\n# devices:\n#   - name: eth0\n#     type: nic\n#     values:\n#       nictype: bridged\n#       parent: br0\n#   - name: data\n#     type: disk\n#     values:\n#       pool: default\n#       path: /data\n',
  profile: 'description: \ncpu: "2"\nmemory: "1GiB"\n# devices:\n#   - name: eth0\n#     type: nic\n#     values:\n#       nictype: bridged\n#       parent: br0\n#   - name: root\n#     type: disk\n#     values:\n#       pool: default\n#       path: /\n',
  // Networks/pools are create-only in GitOps (see routes/gitops.js) — an already-existing
  // resource with this name just gets flagged as informational drift, never auto-corrected.
  network: 'type: bridge\ndescription: \nvalues:\n  ipv4.address: auto\n  ipv4.nat: "true"\n# perMember:\n#   node1:\n#     parent: eth0\n',
  'storage-pool': 'driver: dir\ndescription: \nvalues: {}\n# perMember:\n#   node1:\n#     source: /mnt/data\n',
};
let gitopsFileState = null; // { kind, name, isNew }
// Read-only reference list of what already exists on the target server, so an admin authoring
// GitOps YAML can see real profile/network/storage-pool names to reference without leaving the
// dialog. Fetched fresh each time the dialog opens, same no-caching convention every other
// consumer of this endpoint (openResources, reloadResources, loadResourceCenter) already uses.
// Inserts text at the textarea's current cursor position (replacing any active selection),
// then restores focus with the cursor placed right after the inserted text.
function insertAtCursor(textarea, text) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  textarea.value = textarea.value.slice(0, start) + text + textarea.value.slice(end);
  const pos = start + text.length;
  textarea.focus();
  textarea.setSelectionRange(pos, pos);
}
async function loadGitopsResourcePanel() {
  if (!currentServer) { $('#gitops-ed-resources').innerHTML = '<p class="muted">Select a server to see its available resources.</p>'; return; }
  const resources = await api('GET', `/api/servers/${currentServer}/resources`).catch(() => null);
  if (!resources) { $('#gitops-ed-resources').innerHTML = '<p class="muted">Unable to load available resources.</p>'; return; }
  const rows = (items, extraCol) => items.map((i) => `<tr><td><button type="button" class="ghost compact" data-gitops-insert="${escapeHtml(i.name)}"><code>${escapeHtml(i.name)}</code></button></td>${extraCol ? extraCol(i) : ''}</tr>`).join('') || '<tr><td class="center-empty">None</td></tr>';
  // Mirrors lib/nic.js's nicDeviceFor() exactly: a managed network goes in a nic device's
  // `network:` field; an unmanaged (bridge-type) network needs `nictype: bridged` + `parent:`
  // instead — pointing `network:` at an unmanaged bridge fails at create time with "Network not
  // found" (confirmed against a real cluster). Physical/loopback interfaces are neither.
  const nicFieldHintFor = (n) => {
    if (n.managed) return '<span class="muted">use in a nic device\'s <code>network:</code> field</span>';
    if (n.type === 'bridge') return '<span class="muted">unmanaged bridge — use <code>nictype: bridged</code> + <code>parent:</code></span>';
    return '<span class="muted">not attachable as a NIC device</span>';
  };
  $('#gitops-ed-resources').innerHTML = `
    <p class="muted">Click a name to insert it into the YAML at your cursor.</p>
    <div class="center-table-wrap"><strong>Profiles</strong><table><tbody>${rows(resources.profiles || [])}</tbody></table></div>
    <div class="center-table-wrap"><strong>Networks</strong><table><tbody>${rows(resources.networks || [], (n) => `<td>${nicFieldHintFor(n)}</td>`)}</tbody></table></div>
    <div class="center-table-wrap"><strong>Storage pools</strong><table><tbody>${rows(resources.pools || [])}</tbody></table></div>
  `;
  $('#gitops-ed-resources').querySelectorAll('[data-gitops-insert]').forEach((b) => b.addEventListener('click', () => insertAtCursor($('#gitops-ed-yaml'), b.dataset.gitopsInsert)));
}
function newGitopsFile(kind) {
  gitopsFileState = { kind, name: null, isNew: true };
  $('#gitops-ed-title').textContent = `New ${kind} file`;
  $('#gitops-ed-name').value = '';
  $('#gitops-ed-name').disabled = false;
  $('#gitops-ed-yaml').value = GITOPS_FILE_TEMPLATES[kind];
  $('#gitops-ed-error').textContent = '';
  $('#gitops-file-editor-dialog').showModal();
  loadGitopsResourcePanel();
}
async function editGitopsFile(kind, name) {
  gitopsFileState = { kind, name, isNew: false };
  $('#gitops-ed-title').textContent = `Edit ${kind} file`;
  $('#gitops-ed-name').value = name;
  $('#gitops-ed-name').disabled = true; // renaming a declared file isn't supported through this dialog
  $('#gitops-ed-yaml').value = '';
  $('#gitops-ed-error').textContent = '';
  $('#gitops-file-editor-dialog').showModal();
  loadGitopsResourcePanel();
  try {
    const { content } = await api('GET', `/api/gitops/config/${currentServer}/file?kind=${kind}&name=${encodeURIComponent(name)}`);
    $('#gitops-ed-yaml').value = content;
  } catch (e) { $('#gitops-ed-error').textContent = e.message; }
}
async function saveGitopsFile() {
  const { kind } = gitopsFileState;
  const name = $('#gitops-ed-name').value.trim();
  if (!name) { $('#gitops-ed-error').textContent = 'A name is required.'; return; }
  let content = $('#gitops-ed-yaml').value;
  // The YAML's own top-level "name:" field must match — inject it if the user hasn't set one,
  // so a brand-new file started from the template doesn't need it typed twice.
  if (!/^name:\s*\S/m.test(content)) content = `name: ${name}\n${content}`;
  const saveBtn = $('#gitops-ed-save'); saveBtn.disabled = true;
  try {
    await api('PUT', `/api/gitops/config/${currentServer}/file`, { kind, name, content });
    $('#gitops-file-editor-dialog').close();
    toast('Pushed — click "Sync now" to see it as proposed drift.', 'success');
    await loadGitopsCenter();
  } catch (e) {
    $('#gitops-ed-error').textContent = e.message;
  } finally {
    saveBtn.disabled = false;
  }
}

async function revertGitopsFile(kind, name, btn) {
  if (!(await confirmDialog(`Revert "${name}" (${kind}) to its previous committed version? This pushes a new commit undoing only this one file's last change — nothing else in the repo is touched. Click "Sync now" afterward to see it as proposed drift.`))) return;
  btn.disabled = true;
  try {
    await api('POST', `/api/gitops/config/${currentServer}/file/revert`, { kind, name });
    toast('Reverted — click "Sync now" to see it as proposed drift.', 'success');
    await loadGitopsCenter();
  } catch (e) {
    toast(`Revert failed: ${e.message}`, 'error');
    btn.disabled = false;
  }
}

async function deleteGitopsFile(kind, name, btn) {
  const serverName = (servers.find((s) => s.id === currentServer) || {}).name || 'the server';
  if (!(await confirmDialog(`Delete the declared ${kind} file "${name}"? This only removes it from the GitOps repo — it does NOT delete anything from ${serverName} itself. If this resource is still live, the next sync may propose removing it too, depending on its kind.`))) return;
  btn.disabled = true;
  try {
    await api('DELETE', `/api/gitops/config/${currentServer}/file?kind=${kind}&name=${encodeURIComponent(name)}`);
    toast('Deleted from the repo.', 'success');
    await loadGitopsCenter();
  } catch (e) {
    toast(`Delete failed: ${e.message}`, 'error');
    btn.disabled = false;
  }
}

function formatUpdateRowForExplain(type, row) {
  if (type === 'daemon') return `Server: ${row.name}\nCurrent Incus version: ${row.version || 'unknown'}\nLatest known release: ${row.latest}\nOutdated: ${row.outdated ? 'yes' : 'no'}\nVersion mismatch across cluster members: ${row.mismatched ? 'yes' : 'no'}`;
  if (type === 'image') return `Server: ${row.name}\nInstance: ${row.instanceName}\nCurrent image build (serial): ${row.currentSerial ?? 'unknown'}\nAvailable image build (serial): ${row.latestSerial ?? 'unknown'}`;
  return `Server: ${row.name}\nInstance: ${row.instanceName}\nPackage manager: ${row.packageManager || 'unknown'}\nPending guest OS package updates: ${row.pending ?? 'unknown'}`;
}

function renderCenterActivity() {
  const rows = eventsLog.slice(0,8).map((e) => `<article class="center-card"><strong>${escapeHtml(e.text)}</strong><p>${new Date(e.ts).toLocaleString()}</p></article>`).join('');
  $('#center-activity').innerHTML = `<div class="center-grid">${rows || '<div class="center-empty center-wide">No recent activity in this session.</div>'}</div>`;
}
async function loadResourceCenter(kind) {
  resourcesData = await api('GET', `/api/servers/${currentServer}/resources`);
  const list = kind === 'networks' ? resourcesData.networks : kind === 'storage' ? resourcesData.pools : resourcesData.profiles;
  if (kind === 'networks') {
    const managed = list.filter((n) => n.managed).length;
    $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Networks',list.length,'Available network definitions')}${centerMetric('Managed',managed,'Editable through Incus')}${centerMetric('Unmanaged',list.length-managed,'Host-provided connectivity')}<article class="center-card center-wide"><h3>Connectivity overview</h3><p>${list.length ? 'Network definitions are available and ready for workload attachment.' : 'No networks were returned by this environment.'}</p></article></div>`;
    $('#center-health-label').textContent = list.length ? 'Healthy' : 'Attention'; $('#center-health-score').textContent = list.length ? 'Good' : 'Review';
    $('#center-recommendation-title').textContent = list.length ? 'Connectivity is available' : 'No networks detected'; $('#center-recommendation-text').textContent = list.length ? `${managed} of ${list.length} networks are managed and can be configured here.` : 'Create or expose a network before launching connected workloads.';
    $('#center-health').innerHTML = `<div class="center-grid">${centerMetric('Managed coverage',`${list.length ? Math.round(managed/list.length*100) : 0}%`,'Managed networks can be inspected and edited')}${centerMetric('Network types',new Set(list.map(n=>n.type)).size,'Distinct connectivity models')}</div>`;
    $('#center-resources').innerHTML = resourceTable(kind,list);
  } else if (kind === 'storage') {
    const total = list.reduce((a,p)=>a+(Number(p.total)||0),0), used=list.reduce((a,p)=>a+(Number(p.used)||0),0), pct=total?Math.round(used/total*100):0;
    let cephHtml = '';
    try { cephHtml = cephHealthCardHtml(await api('GET', `/api/servers/${currentServer}/ceph/health`)); } catch { /* no Ceph panel this refresh */ }
    $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Storage pools',list.length,'Available to workloads')}${centerMetric('Utilization',`${pct}%`,total?`${fmtBytes(used)} of ${fmtBytes(total)}`:'Capacity not reported')}${centerMetric('Free capacity',total?fmtBytes(Math.max(0,total-used)):'—','Across reported pools')}<article class="center-card center-wide"><h3>Capacity outlook</h3><p>${pct >= 85 ? 'Storage utilization is approaching a critical threshold. Plan expansion or cleanup soon.' : pct >= 70 ? 'Capacity is healthy, but growth should be watched.' : 'Storage capacity is within a comfortable operating range.'}</p></article>${cephHtml}</div>`;
    $('#center-health-label').textContent = pct>=85?'At risk':pct>=70?'Watch':'Healthy'; $('#center-health-score').textContent = total?`${100-pct}% free`:'Unknown';
    $('#center-recommendation-title').textContent = pct>=85?'Plan storage expansion':pct>=70?'Monitor capacity growth':'No immediate storage action'; $('#center-recommendation-text').textContent = pct>=85?'Reduce usage or expand the affected pool before it reaches full capacity.':pct>=70?'Review growth regularly and identify volumes that can be cleaned up.':'Current reported utilization does not require intervention.';
    $('#center-health').innerHTML = `<div class="center-grid">${list.map(p=>centerMetric(p.name, p.total?`${Math.round((p.used||0)/p.total*100)}% used`:'Usage unknown',p.driver||'storage pool')).join('') || '<div class="center-empty center-wide">No storage pools found.</div>'}</div>`;
    $('#center-resources').innerHTML = resourceTable(kind,list);
  } else {
    const assigned=list.reduce((a,p)=>a+(Number(p.usedBy)||0),0);
    $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Profiles',list.length,'Reusable workload blueprints')}${centerMetric('Assignments',assigned,'Instances using profiles')}${centerMetric('Unused',list.filter(p=>!p.usedBy).length,'Candidates for review')}<article class="center-card center-wide"><h3>Blueprint clarity</h3><p>Profiles centralize repeatable configuration so new workloads can start from a known, consistent baseline.</p></article></div>`;
    $('#center-health-label').textContent = 'Healthy'; $('#center-health-score').textContent = `${list.length} ready`;
    $('#center-recommendation-title').textContent = list.some(p=>!p.usedBy)?'Review unused profiles':'Profile assignments look intentional'; $('#center-recommendation-text').textContent = list.some(p=>!p.usedBy)?'Unused profiles may be old experiments or future templates. Review before removing them.':'Every profile currently has at least one assignment.';
    $('#center-health').innerHTML = `<div class="center-grid">${centerMetric('Assignment coverage',list.length?`${Math.round(list.filter(p=>p.usedBy).length/list.length*100)}%`:'—','Profiles currently used by workloads')}${centerMetric('Average assignments',list.length?(assigned/list.length).toFixed(1):'0','Instances per profile')}</div>`;
    $('#center-resources').innerHTML = resourceTable(kind,list);
  }
  const resourceLabel = kind === 'storage' ? 'pool' : kind === 'networks' ? 'network' : 'profile';
  $('#center-actions').innerHTML = `<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="primary admin-only" type="button" id="center-create-resource" data-resource-kind="${kind}">Create ${resourceLabel}</button><button class="ghost" type="button" id="center-refresh-resource" data-resource-kind="${kind}">Refresh workspace</button></div><p>Creation and editing remain focused dialogs so the operational workspace stays visible.</p></div>`;
}
function resourceTable(kind,list) {
  // Rows are clickable (view/edit); Edit/Delete buttons are admin-only, matching the
  // existing Resources dialog's own gating (networks: managed only; storage/profiles: always).
  const rowHtml = (name, canEdit, cells) => {
    const tds = cells.map((c) => `<td>${escapeHtml(c)}</td>`).join('');
    const actions = `<td class="admin-only">${canEdit ? `<button type="button" class="ghost compact" data-center-edit="${escapeHtml(name)}">Edit</button><button type="button" class="ghost compact danger" data-center-delete="${escapeHtml(name)}">Delete</button>` : ''}</td>`;
    return `<tr class="center-resource-row" data-center-view="${escapeHtml(name)}">${tds}${actions}</tr>`;
  };
  let head='', rows='';
  if(kind==='networks'){head='<th>Name</th><th>Type</th><th>Managed</th>';rows=list.map(n=>rowHtml(n.name, !!n.managed, [n.name, n.type, n.managed?'Yes':'No'])).join('');}
  else if(kind==='storage'){head='<th>Name</th><th>Driver</th><th>Used</th><th>Total</th>';rows=list.map(p=>rowHtml(p.name, true, [p.name, p.driver, fmtBytes(p.used||0), p.total?fmtBytes(p.total):'—'])).join('');}
  else{head='<th>Name</th><th>Description</th><th>Used by</th>';rows=list.map(p=>rowHtml(p.name, true, [p.name, p.description||'—', String(p.usedBy)])).join('');}
  head += '<th class="admin-only"></th>';
  return `<div class="center-table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows || '<tr><td colspan="4" class="center-empty">No resources found.</td></tr>'}</tbody></table></div>`;
}
function newCenterResource(kind){ rtab=kind; newResource(); }

// Row click in a resource center: admins reach the full editor (read-only for
// unmanaged networks, which Incus won't let anyone edit); everyone else gets a
// lightweight quick view built from data already visible in the table (no extra
// fetch, so it can't leak anything the admin-only detail endpoint protects).
async function viewOrEditResource(kind, name) {
  const type = typeForTab(kind);
  const isAdmin = document.body.dataset.role === 'admin';
  const listArr = kind === 'networks' ? resourcesData.networks : kind === 'storage' ? resourcesData.pools : resourcesData.profiles;
  const item = (listArr || []).find((x) => x.name === name);
  const canEdit = isAdmin && (kind !== 'networks' || (item && item.managed));
  if (canEdit) return editResource(type, name);
  if (isAdmin) return viewResourceReadOnly(type, name);
  return openResourceQuickView(item);
}

function makeDialogReadOnly(dialogSel, keepId) {
  $(dialogSel).querySelectorAll('input,select,textarea,button').forEach((el) => { if (el.id !== keepId) el.disabled = true; });
}

async function viewResourceReadOnly(type, name) {
  if (type === 'storage-pools') { await openPoolEditor('edit', name); makeDialogReadOnly('#pool-editor-dialog', 'pool-ed-cancel'); $('#pool-ed-title').textContent += ' (view only)'; return; }
  if (type === 'networks') { await openNetworkEditor('edit', name); makeDialogReadOnly('#network-editor-dialog', 'net-ed-cancel'); $('#net-ed-title').textContent += ' (view only)'; return; }
  await openProfileEditor('edit', name); makeDialogReadOnly('#profile-editor-dialog', 'prof-ed-cancel'); $('#prof-ed-title').textContent += ' (view only)';
}

function openResourceQuickView(item) {
  if (!item) return;
  $('#rqv-title').textContent = item.name;
  const rowsHtml = Object.entries(item).filter(([k]) => k !== 'name').map(([k, v]) =>
    `<div class="status-row"><span class="status-key">${escapeHtml(k)}</span><span class="status-val">${escapeHtml(String(v))}</span></div>`).join('');
  $('#rqv-body').innerHTML = rowsHtml || '<p class="muted">No details available.</p>';
  $('#rqv-note').textContent = 'Sign in as an admin to see full configuration and make changes.';
  $('#resource-quickview-dialog').showModal();
}
async function loadImageCenter() {
  const [remote,local] = await Promise.all([api('GET',`/api/servers/${currentServer}/images/remote`),api('GET',`/api/servers/${currentServer}/images/local`)]);
  imagesCache={remote:Array.isArray(remote)?remote:[],local:Array.isArray(local)?local:[]};
  const remoteContainers=imagesCache.remote.filter(i=>i.container).length;
  const remoteVms=imagesCache.remote.filter(i=>i.vm).length;
  const localContainers=imagesCache.local.filter(i=>i.type==='container').length;
  const localVms=imagesCache.local.filter(i=>i.type==='virtual-machine').length;
  $('#center-overview').innerHTML=`<div class="center-grid">${centerMetric('Container images',remoteContainers,`${localContainers} available locally`)}${centerMetric('Virtual machine images',remoteVms,`${localVms} available locally`)}${centerMetric('Operating systems',new Set(imagesCache.remote.map(i=>i.os).filter(Boolean)).size,'Represented in the remote catalog')}<article class="center-card center-wide"><h3>Purpose-built image catalogs</h3><p>Container and virtual machine images remain separate so administrators always know which workload type they are preparing to launch.</p></article></div>`;
  $('#center-health-label').textContent='Healthy'; $('#center-health-score').textContent=`${imagesCache.local.length} local`;
  $('#center-recommendation-title').textContent=imagesCache.local.length?'Local images are ready to launch':'Build a local image baseline'; $('#center-recommendation-text').textContent=imagesCache.local.length?'Review older cached images periodically to keep both catalogs intentional.':'Choose a trusted remote image when creating your first workload.';
  $('#center-health').innerHTML=`<div class="center-grid">${centerMetric('Container catalog',remoteContainers,'Remote container images')}${centerMetric('Virtual machine catalog',remoteVms,'Remote VM images')}${centerMetric('Local containers',localContainers,'Cached container images')}${centerMetric('Local virtual machines',localVms,'Cached VM images')}</div>`;
  imageCatalogSource='remote'; imageCatalogWorkload='container';
  renderImageCatalog();
  $('#center-actions').innerHTML='<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="primary op-only" id="center-new-instance">Launch an instance</button><button class="ghost" id="center-refresh-images">Refresh catalog</button></div><p>Launching opens the focused creation workflow while keeping the selected image catalog as your operational context.</p></div>';
  $('#center-new-instance').onclick=()=>$('#new-instance').click(); $('#center-refresh-images').onclick=()=>openCenter('images');
}
function imageMatchesWorkload(image, source, workload) {
  if (source === 'remote') return workload === 'container' ? Boolean(image.container) : Boolean(image.vm);
  return workload === 'container' ? image.type === 'container' : image.type === 'virtual-machine';
}
function renderImageCatalog() {
  const isLocal = imageCatalogSource === 'local';
  const isAdmin = document.body.dataset.role === 'admin';
  const list = (imagesCache[imageCatalogSource] || []).filter((i) => imageMatchesWorkload(i, imageCatalogSource, imageCatalogWorkload));
  const workloadType = imageCatalogWorkload === 'container' ? 'container' : 'virtual-machine';
  const actionLabel = imageCatalogWorkload === 'container' ? 'Launch container' : 'Launch VM';
  const workloadLabel = imageCatalogWorkload === 'container' ? 'Container images' : 'Virtual machine images';
  const rows = list.slice(0, 200).map((i, index) => {
    const launch = `<button class="primary compact op-only" data-launch-image="${index}">${actionLabel}</button>`;
    if (!isLocal) {
      return `<tr><td>${escapeHtml(i.alias || i.fingerprint?.slice(0, 12) || '—')}</td><td>${escapeHtml(i.os || '—')}</td><td>${escapeHtml(i.release || '—')}</td><td>${escapeHtml(i.variant || i.type || '—')}</td><td class="catalog-action">${launch}</td></tr>`;
    }
    const del = isAdmin ? `<button class="ghost compact admin-only" data-delete-image="${escapeHtml(i.fingerprint)}">Delete</button>` : '';
    return `<tr><td>${escapeHtml(i.alias || i.fingerprint?.slice(0, 12) || '—')}</td><td>${escapeHtml(i.os || '—')}</td><td>${escapeHtml(i.release || '—')}</td><td>${escapeHtml(i.type || '—')}</td><td>${escapeHtml(fmtBytes(i.size))}</td><td>${escapeHtml(i.lastUsedAt ? fmtDate(i.lastUsedAt) : 'never')}</td><td class="catalog-action">${launch}${del}</td></tr>`;
  }).join('');
  const headCols = isLocal
    ? '<th>Alias</th><th>OS</th><th>Release</th><th>Type</th><th>Size</th><th>Last used</th><th><span class="sr-only">Actions</span></th>'
    : '<th>Alias</th><th>OS</th><th>Release</th><th>Type / variant</th><th><span class="sr-only">Actions</span></th>';
  const colspan = isLocal ? 7 : 5;
  const pruneBtn = (isLocal && isAdmin) ? '<button class="ghost admin-only" id="image-prune" type="button">Clean up cached images</button>' : '';
  $('#center-resources').innerHTML = `<div class="image-catalog-switcher"><div class="catalog-toolbar" aria-label="Workload type"><button class="tab ${imageCatalogWorkload === 'container' ? 'active' : ''}" data-image-workload="container">Container images</button><button class="tab ${imageCatalogWorkload === 'vm' ? 'active' : ''}" data-image-workload="vm">Virtual machine images</button></div><div class="catalog-toolbar" aria-label="Image source"><button class="tab ${imageCatalogSource === 'remote' ? 'active' : ''}" data-image-source="remote">Remote catalog</button><button class="tab ${imageCatalogSource === 'local' ? 'active' : ''}" data-image-source="local">Local images</button><span class="muted">${list.length} ${workloadLabel.toLowerCase()}</span>${pruneBtn}</div></div><div class="center-table-wrap"><table><thead><tr>${headCols}</tr></thead><tbody>${rows || `<tr><td colspan="${colspan}" class="center-empty">No ${workloadLabel.toLowerCase()} found in the ${isLocal ? 'local image store' : 'remote catalog'}.</td></tr>`}</tbody></table></div>`;
  document.querySelectorAll('[data-image-workload]').forEach((button) => button.addEventListener('click', () => { imageCatalogWorkload = button.dataset.imageWorkload; renderImageCatalog(); }));
  document.querySelectorAll('[data-image-source]').forEach((button) => button.addEventListener('click', () => { imageCatalogSource = button.dataset.imageSource; renderImageCatalog(); }));
  document.querySelectorAll('[data-launch-image]').forEach((button) => button.addEventListener('click', () => openImageLaunch(list[Number(button.dataset.launchImage)], imageCatalogSource, workloadType)));
  document.querySelectorAll('[data-delete-image]').forEach((button) => button.addEventListener('click', () => deleteLocalImage(button.dataset.deleteImage)));
  const prune = $('#image-prune'); if (prune) prune.addEventListener('click', pruneImages);
}

// Reload only the local catalog and re-render, staying on the local view
// (loadImageCenter() resets the source to 'remote', which we don't want after a delete).
async function reloadLocalImages() {
  const local = await api('GET', `/api/servers/${currentServer}/images/local`).catch(() => []);
  imagesCache.local = Array.isArray(local) ? local : [];
  renderImageCatalog();
}

async function deleteLocalImage(fingerprint) {
  if (!fingerprint || !(await confirmDialog('Delete this local image? It can be re-downloaded later if still available upstream.'))) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/images/${encodeURIComponent(fingerprint)}`);
    toast('Image deleted.', 'success');
    await reloadLocalImages();
  } catch (e) { toast(e.message, 'error'); }
}

async function pruneImages() {
  if (!(await confirmDialog('Remove all cached images that are not currently in use?'))) return;
  try {
    const r = await api('POST', `/api/servers/${currentServer}/images/prune`);
    toast(`${r.removed} removed · ${fmtBytes(r.freed)} freed · ${r.skipped} in use skipped`, 'success');
    await reloadLocalImages();
  } catch (e) { toast(e.message, 'error'); }
}

function createNameBase(image = selectedImage) {
  const raw = image?.alias || [image?.os, image?.release].filter(Boolean).join('-') || $('#c-image').value || 'instance';
  return String(raw)
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/(?:amd64|x86_64|arm64|aarch64|ppc64le|s390x)/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'instance';
}

function suggestCreateName(image = selectedImage, startAt = 1) {
  const base = createNameBase(image);
  const used = new Set(currentInstances.map((instance) => String(instance.name || '').toLowerCase()));
  for (let number = Math.max(1, startAt); number < 10000; number += 1) {
    const candidate = `${base}-${String(number).padStart(2, '0')}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}-${Date.now()}`;
}

function applySuggestedCreateName({ force = false, next = false } = {}) {
  if (createNameWasEdited && !force) return;
  const current = $('#c-name').value.trim();
  let startAt = 1;
  if (next && current) {
    const match = current.match(/-(\d+)$/);
    if (match) startAt = Number(match[1]) + 1;
  }
  $('#c-name').value = suggestCreateName(selectedImage, startAt);
  createNameWasEdited = false;
  $('#c-name-hint').textContent = 'Suggested from the selected image and checked against existing workload names. You can change it.';
  updateCreateReview();
}

function updateCreateReview() {
  const isVm = $('#c-type').value === 'virtual-machine';
  const image = selectedImage?.label || $('#c-image').value.trim() || 'Not selected';
  $('#create-title').textContent = isVm ? 'Launch virtual machine' : 'Launch container';
  $('#c-submit').textContent = isVm ? 'Launch VM' : 'Launch container';
  $('#review-workload').textContent = isVm ? 'Virtual machine' : 'Container';
  $('#review-image').textContent = image;
  $('#review-name').textContent = $('#c-name').value.trim() || 'Not named yet';
}

async function openImageLaunch(image, source, type) {
  if (!image) return;
  const isLocal = source === 'local';
  const label = image.alias || image.fingerprint?.slice(0,12) || 'Selected image';
  selectedImage = isLocal
    ? { kind:'local', fingerprint:image.fingerprint, type, label, os:image.os, release:image.release }
    : { kind:'remote', alias:image.alias, server:'https://images.linuxcontainers.org', type, label, os:image.os, release:image.release };
  $('#create-form').reset();
  $('#c-source').value = 'linux';
  $('#c-type').value = type;
  $('#c-image').value = isLocal ? `(local) ${label}` : image.alias;
  $('#c-image').readOnly = isLocal;
  $('#c-start').checked = true;
  $('#create-error').textContent = '';
  $('#create-image-summary').textContent = `${isLocal?'Local image · ready now':'Remote catalog image · downloaded during launch'} · ${image.os||'Unknown OS'} ${image.release||''}`.trim();
  const sourceCard=$('#create-source-card'); sourceCard.classList.remove('hidden');
  sourceCard.innerHTML=`<strong>${escapeHtml(label)}</strong><span>${isLocal?'Local image':'Remote catalog'} · ${type==='virtual-machine'?'Virtual machine':'Container'}</span>`;
  applySourceMode();
  createNameWasEdited = false;
  applySuggestedCreateName({ force: true });
  await populateCreateOptions();
  $('#create-dialog').showModal();
}
async function loadHealthCenter() {
  const h=await api('GET',`/api/servers/${currentServer}/health`); const memPct=h.memoryTotal?Math.round(h.memoryUsed/h.memoryTotal*100):0; const maxPool=Math.max(0,...h.pools.map(p=>p.total?Math.round(p.used/p.total*100):0)); const risk=Math.max(memPct,maxPool);
  $('#center-overview').innerHTML=`<div class="center-grid">${centerMetric('CPU capacity',h.cpuThreads,'Logical threads')}${centerMetric('Memory used',`${memPct}%`,`${fmtBytes(h.memoryUsed)} of ${fmtBytes(h.memoryTotal)}`)}${centerMetric('Storage pools',h.pools.length,'Available to workloads')}<article class="center-card center-wide"><h3>Host overview</h3><p>The host is reporting live capacity information for compute, memory, and storage.</p></article></div>`;
  $('#center-health-label').textContent=risk>=90?'At risk':risk>=75?'Watch':'Healthy'; $('#center-health-score').textContent=`${Math.max(0,100-risk)}/100`;
  $('#center-recommendation-title').textContent=risk>=90?'Capacity intervention recommended':risk>=75?'Watch host capacity':'Host capacity is comfortable'; $('#center-recommendation-text').textContent=risk>=90?'One or more resources are near exhaustion. Reduce load or add capacity.':risk>=75?'A resource is trending into a higher utilization band. Continue monitoring it.':'No immediate host capacity action is required.';
  $('#center-health').innerHTML=`<div class="center-grid">${centerMetric('Memory headroom',`${100-memPct}%`,'Reported available percentage')}${h.pools.map(p=>centerMetric(`Pool · ${p.name}`,p.total?`${Math.round(p.used/p.total*100)}% used`:'Unknown',p.driver)).join('')}</div>`;
  $('#center-resources').innerHTML=`<div class="center-card"><h3>Live utilization</h3><div class="health-utilization">${barElHtml('Memory',h.memoryUsed,h.memoryTotal)}${h.pools.map(p=>barElHtml(`Storage · ${p.name}`,p.used,p.total)).join('')}</div></div>`;
  $('#center-actions').innerHTML='<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="ghost" id="center-health-refresh">Refresh health</button></div><p>Host Health remains read-only so diagnosis never changes the environment unexpectedly.</p></div>'; $('#center-health-refresh').onclick=()=>openCenter('health');
}
function barElHtml(label,value,total){const pct=total?Math.min(100,Math.round(value/total*100)):0;return `<div class="bar-row"><div><span>${escapeHtml(label)}</span><strong>${pct}%</strong></div><div class="bar"><span style="width:${pct}%"></span></div></div>`;}
document.querySelectorAll('[data-center-tab]').forEach((b)=>b.addEventListener('click',()=>setCenterTab(b.dataset.centerTab)));

// Center action panels are rendered dynamically. Delegate their actions from the
// stable Center container so Networks, Storage, and Profiles always retain working
// controls after tab switches and workspace refreshes.
$('#operations-center')?.addEventListener('click', (event) => {
  const createButton = event.target.closest('#center-create-resource');
  if (createButton) {
    event.preventDefault();
    newCenterResource(createButton.dataset.resourceKind || activeCenter);
    return;
  }
  const refreshButton = event.target.closest('#center-refresh-resource');
  if (refreshButton) {
    event.preventDefault();
    openCenter(refreshButton.dataset.resourceKind || activeCenter);
    return;
  }
  if (!['networks', 'storage', 'profiles'].includes(activeCenter)) return;
  const editBtn = event.target.closest('[data-center-edit]');
  if (editBtn) { event.stopPropagation(); editResource(typeForTab(activeCenter), editBtn.dataset.centerEdit); return; }
  const delBtn = event.target.closest('[data-center-delete]');
  if (delBtn) { event.stopPropagation(); deleteResource(typeForTab(activeCenter), delBtn.dataset.centerDelete); return; }
  const row = event.target.closest('[data-center-view]');
  if (row) viewOrEditResource(activeCenter, row.dataset.centerView);
});
$('#rqv-close').addEventListener('click', () => $('#resource-quickview-dialog').close());

$('#nav-dashboard').addEventListener('click', () => { setCategoryFilter('all'); showDashboard(); });
$('#nav-fleet').addEventListener('click', () => showFleet());
$('#nav-cluster').addEventListener('click', () => showCluster());
$('#nav-recovery')?.addEventListener('click', openGlobalRecoveryCenter);
$('#global-recovery-refresh')?.addEventListener('click', loadGlobalRecoveryCenter);
$('#global-recovery-search')?.addEventListener('input', renderGlobalRecoveryRows);
$('#global-recovery-filter')?.addEventListener('change', renderGlobalRecoveryRows);
$('#nav-workloads').addEventListener('click', () => {
  const wrap = $('#nav-workloads').parentElement;
  wrap.setAttribute('data-open', 'true');
  $('#nav-workloads').setAttribute('aria-expanded', 'true');
  showWorkloadCenter('all');
});
$('#nav-networks').addEventListener('click', () => openCenter('networks'));
$('#nav-audit').addEventListener('click', () => openCenter('audit'));
$('#nav-updates').addEventListener('click', () => openCenter('updates'));
$('#nav-gitops').addEventListener('click', () => openCenter('gitops'));
$('#nav-storage').addEventListener('click', () => openCenter('storage'));
$('#nav-profiles').addEventListener('click', () => openCenter('profiles'));
$('#nav-operations')?.addEventListener('click', () => openCenter('operations'));
$('#nav-jarvis')?.addEventListener('click', () => showJarvisView());

$('#mobile-nav-toggle').addEventListener('click', () => { const app = $('#app'); const open = app.classList.toggle('nav-open'); $('#mobile-nav-toggle').setAttribute('aria-expanded', String(open)); });
document.querySelectorAll('.side-nav .nav-item, .side-nav .nav-subitem').forEach((button) => {
  if (button.id === 'nav-workloads') return; // expand/collapse toggle only — keep the mobile drawer open
  button.addEventListener('click', () => { $('#app').classList.remove('nav-open'); $('#mobile-nav-toggle').setAttribute('aria-expanded', 'false'); });
});
$('#server-select').addEventListener('change', async (e) => {
  switchDashboardServer(e.target.value);
  refreshForServerChange();
  await loadRecommendationStates();
});

document.addEventListener('visibilitychange', () => dashboardPoller.poke());

$('#add-server').addEventListener('click', () => {
  $('#server-error').textContent = '';
  $('#server-dialog').showModal();
});
$('#s-cancel').addEventListener('click', () => $('#server-dialog').close());
$('#server-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault();
  const body = {
    name: $('#s-name').value.trim(),
    apiUrl: $('#s-url').value.trim(),
    fingerprint: $('#s-fp').value.trim(),
  };
  try {
    const created = await api('POST', '/api/servers', body);
    $('#server-dialog').close();
    $('#server-form').reset();
    await loadServers(created.id);
  } catch (err) { $('#server-error').textContent = err.message; }
});
$('#remove-server').addEventListener('click', async () => {
  if (!currentServer) return;
  const name = servers.find((s) => s.id === currentServer)?.name || 'this server';
  if (!(await confirmDialog(`Remove server "${name}" from the registry? (Instances on it are not affected.)`))) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}`);
    await loadServers();
  } catch (e) { await alertDialog(e.message); }
});

$('#configure-ceph').addEventListener('click', () => {
  if (!currentServer) return;
  const server = servers.find((s) => s.id === currentServer);
  $('#ceph-config-error').textContent = '';
  $('#ceph-url').value = server?.cephUrl || '';
  $('#ceph-fp').value = server?.cephFingerprint || '';
  $('#ceph-user').value = server?.cephApiUser || 'admin';
  $('#ceph-key').value = '';
  $('#ceph-config-dialog').showModal();
});
$('#ceph-config-cancel').addEventListener('click', () => $('#ceph-config-dialog').close());
$('#ceph-config-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault();
  const body = {
    cephUrl: $('#ceph-url').value.trim(),
    cephFingerprint: $('#ceph-fp').value.trim(),
    cephApiUser: $('#ceph-user').value.trim(),
    cephApiKey: $('#ceph-key').value.trim(),
  };
  try {
    await api('PUT', `/api/servers/${currentServer}`, body);
    $('#ceph-config-dialog').close();
    await loadServers(currentServer);
    toast('Ceph configured for this server.', 'success');
  } catch (err) { $('#ceph-config-error').textContent = err.message; }
});

$('#new-instance').addEventListener('click', async () => {
  $('#create-error').textContent = '';
  selectedImage = null;
  $('#create-form').reset();
  createNameWasEdited = false;
  $('#c-source').value = categoryFilter === 'oci' ? 'oci' : 'linux';
  $('#c-type').value = categoryFilter === 'vm' ? 'virtual-machine' : 'container';
  $('#c-image').value = categoryFilter === 'oci' ? 'docker.io/library/alpine:latest' : 'debian/12';
  $('#c-image').readOnly = false;
  $('#c-start').checked = true;
  $('#create-source-card').classList.add('hidden');
  $('#create-image-summary').textContent = 'Choose an image and configure the workload.';
  applySourceMode();
  applySuggestedCreateName({ force: true });
  populateCreateOptions();
  const templateSel = $('#c-template');
  templateSel.innerHTML = '<option value="">— none —</option>';
  try {
    createTemplates = await api('GET', '/api/templates');
    for (const t of createTemplates) {
      const o = document.createElement('option');
      o.value = t.id; o.textContent = t.name;
      templateSel.append(o);
    }
  } catch { createTemplates = []; }
  $('#create-dialog').showModal();
});
$('#c-template').addEventListener('change', () => {
  const id = $('#c-template').value;
  if (!id) return;
  const found = createTemplates.find((t) => t.id === id);
  if (found) applyTemplate(found.spec);
});
async function applyTemplate(spec) {
  if (spec.imageFingerprint) {
    selectedImage = { kind: 'local', fingerprint: spec.imageFingerprint, type: spec.type };
    $('#create-image-summary').textContent = `Image from template (local fingerprint ${spec.imageFingerprint.slice(0, 12)}…)`;
    $('#c-type').value = spec.type;
  } else if (spec.protocol === 'oci') {
    selectedImage = null;
    $('#c-source').value = 'oci';
    $('#c-image').value = spec.image || '';
    $('#c-registry').value = spec.imageServer || '';
    $('#c-type').value = 'container';
  } else {
    selectedImage = null;
    $('#c-source').value = 'linux';
    $('#c-image').value = spec.image || '';
    $('#c-type').value = spec.type || 'container';
  }
  $('#c-cpu').value = spec.cpu || '';
  $('#c-mem').value = spec.memory || '';
  $('#c-disk').value = spec.disk || '';
  $('#c-pool').value = spec.pool || '';
  $('#c-ci-userdata').value = spec.cloudInitUserData || '';
  $('#c-ci-vendordata').value = spec.cloudInitVendorData || '';
  $('#c-ci-networkconfig').value = spec.cloudInitNetworkConfig || '';
  $('#c-start').checked = spec.start !== false;
  applySourceMode();
  if ((spec.ports || []).length > 0) {
    $('#c-ports').replaceChildren();
    for (const p of spec.ports) {
      const row = portRow();
      row.querySelector('.port-host').value = p.host;
      row.querySelector('.port-container').value = p.container;
      row.querySelector('.port-proto').value = p.protocol;
      $('#c-ports').append(row);
    }
    $('#c-ports-section').classList.remove('hidden');
  }
  updateCreateReview();
  for (const checkbox of document.querySelectorAll('#c-profiles input[type="checkbox"]')) {
    checkbox.checked = (spec.profiles || []).includes(checkbox.value);
  }
  if (spec.network && [...document.querySelectorAll('#c-network option')].some((o) => o.value === spec.network)) {
    $('#c-network').value = spec.network;
  }
  if (!$('#c-target-row').classList.contains('hidden') && spec.target && [...document.querySelectorAll('#c-target option')].some((o) => o.value === spec.target)) {
    $('#c-target').value = spec.target;
  }
}
$('#c-source').addEventListener('change', () => {
  if ($('#c-source').value === 'oci') selectedImage = null;
  applySourceMode();
});
$('#c-ci-generate').addEventListener('click', () => {
  const status = $('#c-ci-preset-status');
  try {
    if ($('#c-source').value === 'oci') throw Error('Account templates are for Linux images, not Docker/OCI images.');
    if (selectedImage?.kind === 'local' || !$('#c-image').value.split('/').includes('cloud')) throw Error('Choose a (cloud) image version before generating this template.');
    if ($('#c-ci-userdata').value.trim()) throw Error('User-data already contains YAML. Clear that field first if you want to replace it with a template.');
    $('#c-ci-userdata').value = cloudInitPreset({ family: $('#c-ci-preset').value, username: $('#c-ci-username').value.trim(), password: $('#c-ci-password').value, sshKey: $('#c-ci-key').value.trim() });
    $('#c-ci-password').value = '';
    status.textContent = 'Cloud-init generated below. Review it before creating the instance.';
  } catch (error) { status.textContent = error.message; }
});
$('#c-name').addEventListener('input', () => { createNameWasEdited = true; $('#c-name-hint').textContent = 'Custom name selected. It will still be validated when launched.'; updateCreateReview(); });
$('#c-name-regenerate').addEventListener('click', () => applySuggestedCreateName({ force: true, next: true }));
$('#c-image').addEventListener('input', updateCreateReview);
$('#c-type').addEventListener('change', () => { createImageSelector.refresh(); updateCreateReview(); });
$('#c-add-port').addEventListener('click', () => $('#c-ports').append(portRow()));
$('#c-cancel').addEventListener('click', () => { selectedImage = null; $('#create-dialog').close(); });
async function populateCreateOptions() {
  const profBox = $('#c-profiles'); const netSel = $('#c-network');
  profBox.replaceChildren(); netSel.replaceChildren();
  const blank = document.createElement('option'); blank.value = ''; blank.textContent = '(from profile)'; netSel.append(blank);
  const poolSel = $('#c-pool');
  poolSel.innerHTML = '<option value="">Loading storage pools…</option>';
  let res;
  try { res = await api('GET', `/api/servers/${currentServer}/resources`); }
  catch (error) { poolSel.innerHTML = '<option value="">Storage pools unavailable</option>'; $('#create-error').textContent = error.message; return; }
  poolSel.innerHTML = '<option value="">Choose a storage pool</option>';
  for (const p of res.pools || []) {
    const option = document.createElement('option'); option.value = p.name;
    option.textContent = `${p.name} (${p.driver})${p.status === 'Created' ? '' : ' — '+p.status}`;
    option.disabled = p.status !== 'Created'; poolSel.append(option);
  }
  for (const p of (res.profiles || [])) {
    const label = document.createElement('label'); label.className = 'c-prof';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = p.name; if (p.name === 'default') cb.checked = true;
    label.append(cb, document.createTextNode(' ' + p.name)); profBox.append(label);
  }
  for (const n of (res.networks || [])) {
    if (!(n.managed || n.type === 'bridge')) continue;
    const o = document.createElement('option'); o.value = n.name; o.textContent = n.name; netSel.append(o);
  }
  const targetRow = $('#c-target-row'); const targetSel = $('#c-target');
  // Fetched directly here (not from the shared clusterMembers global) so the picker shows
  // current load even if the human opens "+ New instance" without having visited the
  // Cluster view first — and so the load numbers are as fresh as possible at decision time.
  let members = [];
  try { const cluster = await api('GET', `/api/servers/${currentServer}/cluster`); members = cluster.enabled ? (cluster.members || []) : []; } catch { members = []; }
  if (members.length) {
    targetSel.innerHTML = '<option value="auto">Auto (let Incus place it)</option>' + members.map((m) => {
      const memPct = m.memoryTotal ? Math.round((m.memoryUsed / m.memoryTotal) * 100) : null;
      const storagePct = m.storageTotal ? Math.round((m.storageUsed / m.storageTotal) * 100) : null;
      const load = memPct == null ? '' : ` — ${memPct}% mem${m.cpuThreads ? `, ${m.cpuThreads} threads` : ''}`;
      const storage = storagePct == null ? '' : `, ${storagePct}% storage`;
      // Cluster members are often physically different machines — a VM (host-passthrough
      // CPU) or a container (no emulation at all) can fail to start on a member whose real
      // CPU lacks whatever the workload needs, so surfacing the actual model here lets a
      // human pick a compatible member up front instead of finding out after it fails.
      const cpu = m.cpuModel ? ` — ${m.cpuModel}` : '';
      const unavailable = m.available ? '' : ' (unreachable)';
      // Same 85%/95% bands as the pressure alert rules' own defaults (see cluster card
      // color-coding) — flags a member that's already stressed before it's picked as a
      // placement target, not after the create fails or the new instance starves it further.
      const warn = storagePct != null && storagePct >= 85 ? ` ⚠ ${storagePct >= 95 ? 'critically' : ''} low on space` : '';
      return `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}${cpu}${load}${storage}${unavailable}${warn}</option>`;
    }).join('');
    targetRow.classList.remove('hidden');
  } else { targetRow.classList.add('hidden'); }
}
// Cloud-init snippet library — inserted into a user-data textarea via the "+ SSH key" /
// "+ Install packages" / etc buttons in each of the three cloud-init blocks (Create
// Instance, Profile editor, instance Config). One shared definition + one delegated click
// handler covers all three, matching their `data-ci-target`/`data-ci-snippet` attributes.
const CLOUD_INIT_SNIPPETS = {
  'ssh-key': 'ssh_authorized_keys:\n  - ssh-ed25519 AAAA... replace-with-your-public-key',
  packages: 'packages:\n  - htop',
  // passwd takes a HASHED password (crypt format), never plaintext — cloud-init's own
  // docs warn a plaintext password sitting in instance config is trivially crackable, and
  // that config is stored (and readable via the API/UI) in Incus indefinitely. lock_passwd
  // defaults to true (password login disabled) even with a hash set, so it must be
  // explicitly false to actually allow logging in with this password.
  user: "users:\n  - name: deploy\n    groups: sudo\n    shell: /bin/bash\n    sudo: ['ALL=(ALL) NOPASSWD:ALL']\n    ssh_authorized_keys:\n      - ssh-ed25519 AAAA... replace-with-your-public-key\n    # Optional password login — generate a hash with: mkpasswd --method=SHA-512 --rounds=4096\n    passwd: replace-with-a-password-hash-from-mkpasswd\n    lock_passwd: false",
  runcmd: 'runcmd:\n  - echo "hello from cloud-init"',
  hostname: 'hostname: my-host',
};
document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('[data-ci-snippet]');
  if (!btn) return;
  const textarea = $(`#${btn.dataset.ciTarget}`);
  const snippet = CLOUD_INIT_SNIPPETS[btn.dataset.ciSnippet];
  if (!textarea || !snippet) return;
  const current = textarea.value;
  // An empty field needs the #cloud-config header cloud-init requires to even parse
  // user-data; a field that already has content just gets the new block appended below
  // it — this is plain text insertion, not a semantic YAML merge (no YAML parser in this
  // app), so multiple snippets touching the SAME top-level key (e.g. two "packages:"
  // blocks) need the human to merge them by hand afterward.
  textarea.value = current.trim() ? `${current.replace(/\n*$/, '')}\n\n${snippet}\n` : `#cloud-config\n${snippet}\n`;
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
});
function collectCreateFields() {
  // Field-collection shared by the create-form submit handler and "Save as template":
  // everything about the current form state EXCEPT name and start (each caller adds those
  // in its own shape) so the two paths can't silently drift apart.
  const body = {
    type: $('#c-type').value,
    cpu: $('#c-cpu').value.trim() || undefined,
    memory: $('#c-mem').value.trim() || undefined,
    pool: $('#c-pool').value || undefined,
    disk: $('#c-disk').value.trim() || undefined,
    target: ($('#c-target-row').classList.contains('hidden') ? undefined : $('#c-target').value),
    cloudInitUserData: $('#c-ci-userdata').value.trim() || undefined,
    cloudInitVendorData: $('#c-ci-vendordata').value.trim() || undefined,
    cloudInitNetworkConfig: $('#c-ci-networkconfig').value.trim() || undefined,
  };
  if (selectedImage && selectedImage.kind === 'local') {
    body.imageFingerprint = selectedImage.fingerprint;
    body.type = selectedImage.type;
  } else if (selectedImage && selectedImage.kind === 'remote') {
    body.image = selectedImage.alias;
    body.imageServer = selectedImage.server;
    body.type = selectedImage.type;
  } else if ($('#c-source').value === 'oci') {
    body.protocol = 'oci';
    body.image = $('#c-image').value.trim();
    body.imageServer = $('#c-registry').value.trim() || undefined;
    body.type = 'container';
  } else {
    body.image = $('#c-image').value.trim();
  }
  const ports = collectPorts();
  if (ports.length) body.ports = ports;
  const profiles = [...document.querySelectorAll('#c-profiles input:checked')].map((c) => c.value);
  if (profiles.length) body.profiles = profiles;
  if ($('#c-network').value) body.network = $('#c-network').value;
  return body;
}
let createPending = false;
$('#create-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') { selectedImage = null; return; }
  e.preventDefault();
  if (createPending) return;
  if ($('#c-ci-userdata').value.trim() && $('#c-source').value === 'linux' && !$('#c-image-manual').checked && selectedImage?.kind !== 'local' && !$('#c-image').value.split('/').includes('cloud')) {
    $('#create-error').textContent = 'Cloud-init user-data requires a (cloud) image version. Choose one from the Version dropdown.';
    return;
  }
  if (!createImageSelector.valid()) { $('#create-error').textContent = 'Choose an operating system and version before creating the instance.'; return; }
  createPending = true;
  $('#create-error').textContent = '';
  const submit = e.submitter; if (submit) submit.disabled = true;
  try {
    const body = { name: $('#c-name').value.trim(), ...collectCreateFields() };
    await api('POST', `/api/servers/${currentServer}/instances`, { ...body, start: $('#c-start').checked });
    $('#create-dialog').close();
    logEvent(`${body.type === 'virtual-machine' ? 'Virtual machine' : 'Container'} ${body.name} ${$('#c-start').checked ? 'launched' : 'created'}`, 'success');
    toast(`${body.name} is ${$('#c-start').checked ? 'starting' : 'ready'}.`, 'success', $('#c-start').checked ? 'Workload launched' : 'Workload created');
    selectedImage = null;
    await dashboardPoller.poke({ force: true });
  } catch (err) { $('#create-error').textContent = err.message; }
  finally { createPending = false; if (submit) submit.disabled = false; }
});

async function saveAsTemplate(spec) {
  const name = await promptDialog('Template name:');
  if (!name || !name.trim()) return;
  try {
    await api('POST', '/api/templates', { name: name.trim(), spec });
    toast(`Template "${name.trim()}" saved.`, 'success');
    await refreshCreateTemplateOptions();
  } catch (err) { toast(err.message, 'error'); }
}

$('#c-save-template').addEventListener('click', async () => {
  const spec = { ...collectCreateFields(), start: $('#c-start').checked };
  await saveAsTemplate(spec);
});

function formatCreateSpecForGuidance(spec, name) {
  const lines = [];
  if (name) lines.push(`Proposed name: ${name}`);
  lines.push(`Workload type: ${spec.type || 'container'}`);
  if (spec.image) lines.push(`Image: ${spec.image}`);
  if (spec.imageFingerprint) lines.push(`Local image fingerprint: ${spec.imageFingerprint}`);
  if (spec.cpu) lines.push(`CPU: ${spec.cpu}`);
  if (spec.memory) lines.push(`Memory: ${spec.memory}`);
  if (spec.disk) lines.push(`Disk: ${spec.disk}`);
  if (spec.profiles?.length) lines.push(`Profiles: ${spec.profiles.join(', ')}`);
  if (spec.network) lines.push(`Network: ${spec.network}`);
  if (spec.ports?.length) lines.push(`Port forwards: ${spec.ports.map((p) => `${p.host}->${p.container}/${p.protocol}`).join(', ')}`);
  if (spec.target) lines.push(`Target cluster member: ${spec.target}`);
  return lines.join('\n');
}

$('#c-suggest')?.addEventListener('click', () => {
  const name = $('#c-name').value.trim();
  const spec = collectCreateFields();
  openExplainDialog(formatCreateSpecForGuidance(spec, name), 'createInstance', name || 'New instance');
});

async function refreshCreateTemplateOptions() {
  const templateSel = $('#c-template');
  if (!templateSel) return;
  const prev = templateSel.value;
  try {
    createTemplates = await api('GET', '/api/templates');
    templateSel.innerHTML = '<option value="">— none —</option>';
    for (const t of createTemplates) {
      const o = document.createElement('option');
      o.value = t.id; o.textContent = t.name;
      templateSel.append(o);
    }
    if (createTemplates.some((t) => t.id === prev)) templateSel.value = prev;
  } catch { /* leave options as-is */ }
}

$('#manage-templates').addEventListener('click', () => { $('#templates-dialog').showModal(); loadTemplatesList(); });
$('#templates-close').addEventListener('click', () => $('#templates-dialog').close());

async function loadTemplatesList() {
  $('#templates-status').textContent = '';
  try {
    const templates = await api('GET', '/api/templates');
    renderTemplatesList(templates);
  } catch (e) { $('#templates-status').textContent = e.message; }
}

function renderTemplatesList(templates) {
  const tbody = $('#templates-table tbody');
  tbody.innerHTML = '';
  for (const t of templates) {
    const tr = document.createElement('tr');
    tr.append(cell(t.name), cell(t.createdBy || ''), cell(fmtDate(t.createdAt)));
    const td = document.createElement('td');
    td.append(useBtn('Rename', () => renameTemplate(t)));
    td.append(useBtn('Delete', () => deleteTemplate(t)));
    tr.append(td);
    tbody.append(tr);
  }
}

async function renameTemplate(t) {
  const name = await promptDialog(`New name for template "${t.name}":`, { value: t.name });
  if (!name || !name.trim()) return;
  try {
    await api('PUT', `/api/templates/${encodeURIComponent(t.id)}`, { name: name.trim() });
    toast('Template renamed.', 'success');
    await loadTemplatesList();
    await refreshCreateTemplateOptions();
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteTemplate(t) {
  if (!(await confirmDialog(`Delete template "${t.name}"?`))) return;
  try {
    await api('DELETE', `/api/templates/${encodeURIComponent(t.id)}`);
    toast('Template deleted.', 'success');
    await loadTemplatesList();
    await refreshCreateTemplateOptions();
  } catch (e) { toast(e.message, 'error'); }
}

$('#browse-images').addEventListener('click', () => openCenter('images'));

$('#console-close').addEventListener('click', () => $('#console-dialog').close());
$('#console-dialog').addEventListener('close', closeConsole); // covers Close button + Escape key
$('#logs-close').addEventListener('click', () => $('#logs-dialog').close());
$('#logs-refresh').addEventListener('click', loadLogs);
$('#logs-follow-btn').addEventListener('click', toggleFollow);
$('#logs-dialog').addEventListener('close', stopFollow); // Close button + Escape tear down the socket
async function explainRequest(text, kind) {
  try {
    const { explanation, truncated } = await api('POST', '/api/assistant/explain', { text, kind });
    return truncated
      ? `Note: only the most recent portion of this content was sent for explanation, since it exceeded the size limit.\n\n${explanation}`
      : explanation;
  } catch (e) { return `Unable to generate an explanation: ${e.message}`; }
}

async function openExplainDialog(text, kind, contextLabel) {
  $('#explain-title').textContent = contextLabel ? `Explain — ${contextLabel}` : 'Explain';
  $('#explain-body').textContent = 'Generating explanation…';
  $('#explain-dialog').showModal();
  $('#explain-body').textContent = await explainRequest(text, kind);
}
$('#explain-close')?.addEventListener('click', () => $('#explain-dialog').close());

$('#logs-explain')?.addEventListener('click', async () => {
  const text = $('#logs-content').textContent;
  const panel = $('#logs-explanation'); const body = $('#logs-explanation-body');
  panel.classList.remove('hidden');
  body.textContent = 'Generating explanation…';
  body.textContent = await explainRequest(text, 'log');
});

$('#config-close').addEventListener('click', () => $('#config-dialog').close());
$('#cfg-save-profiles').addEventListener('click', saveProfiles);
$('#cfg-save-config').addEventListener('click', saveConfig);
$('#cfg-config-add').addEventListener('submit', (e) => {
  e.preventDefault();
  addConfigRow($('#cfg-config-key').value.trim(), $('#cfg-config-value').value);
  $('#cfg-config-key').value = ''; $('#cfg-config-value').value = '';
});
$('#cfg-nic-add').addEventListener('submit', addNic);

$('#health-btn').addEventListener('click', () => openCenter('health'));
$('#resources-close').addEventListener('click', () => $('#resources-dialog').close());
$('#rtab-networks').addEventListener('click', () => { rtab = 'networks'; setRtab(); renderResources(); });
$('#rtab-storage').addEventListener('click', () => { rtab = 'storage'; setRtab(); renderResources(); });
$('#rtab-profiles').addEventListener('click', () => { rtab = 'profiles'; setRtab(); renderResources(); });
$('#resources-new').addEventListener('click', newResource);
$('#reditor-cancel').addEventListener('click', () => $('#resource-editor-dialog').close());
$('#reditor-save').addEventListener('click', saveResource);
$('#gitops-ed-cancel')?.addEventListener('click', () => $('#gitops-file-editor-dialog').close());
$('#gitops-ed-save')?.addEventListener('click', saveGitopsFile);
$('#pool-ed-driver')?.addEventListener('change', renderPoolFields);
$('#pool-ed-cancel')?.addEventListener('click', () => $('#pool-editor-dialog').close());
$('#pool-ed-save')?.addEventListener('click', savePool);
$('#net-ed-type')?.addEventListener('change', renderNetworkFields);
$('#net-ed-cancel')?.addEventListener('click', () => $('#network-editor-dialog').close());
$('#net-ed-save')?.addEventListener('click', saveNetwork);
$('#prof-ed-cancel')?.addEventListener('click', () => $('#profile-editor-dialog').close());
$('#prof-ed-save')?.addEventListener('click', saveProfile);
$('#prof-ed-add-cfg')?.addEventListener('click', () => { $('#prof-ed-config').insertAdjacentHTML('beforeend', kvRow()); });
$('#prof-ed-add-device')?.addEventListener('click', () => { $('#prof-ed-devices').insertAdjacentHTML('beforeend', renderDeviceCard('', 'nic', {})); });
$('#profile-editor-dialog')?.addEventListener('click', (e) => {
  if (e.target.classList.contains('kv-del') || e.target.classList.contains('dev-del')) e.target.closest('.kv-row, .device-card').remove();
  if (e.target.classList.contains('draw-add')) e.target.previousElementSibling.insertAdjacentHTML('beforeend', kvRow());
});
$('#prof-ed-devices')?.addEventListener('change', (e) => {
  if (!e.target.classList.contains('dev-type')) return;
  const card = e.target.closest('.device-card');
  card.outerHTML = renderDeviceCard(card.querySelector('.dev-name').value, e.target.value, {});
});


$('#users-btn').addEventListener('click', openUsers);
$('#users-close').addEventListener('click', () => $('#users-dialog').close());
$('#new-user-form').addEventListener('submit', createUser);

$('#alerts-bell')?.addEventListener('click', openAlerts);

const jarvisPanelHomeParent = document.getElementById('jarvis-panel')?.parentElement || null;
const jarvisPanelHomeNext = document.getElementById('jarvis-panel')?.nextElementSibling || null;
function restoreJarvisPanel() {
  const panel = $('#jarvis-panel');
  if (!panel || !panel.classList.contains('embedded')) return;
  panel.classList.remove('embedded');
  if (jarvisPanelHomeParent) {
    if (jarvisPanelHomeNext && jarvisPanelHomeNext.parentElement === jarvisPanelHomeParent) {
      jarvisPanelHomeParent.insertBefore(panel, jarvisPanelHomeNext);
    } else {
      jarvisPanelHomeParent.appendChild(panel);
    }
  }
  $('#jarvis-launcher')?.classList.toggle('hidden', !assistantEnabled);
}

// Jarvis conversation history persists across a page reload via localStorage — without
// this, closing/refreshing the tab silently dropped the whole conversation (including
// any pendingAction still awaiting Approve/Reject) with no warning. A stale pendingAction
// restored after its 5-minute ticket TTL needs no special handling here: clicking Approve
// on it just hits the existing "this proposal has expired" path, same as if the tab had
// stayed open the whole time.
const JARVIS_MESSAGES_STORAGE_KEY = 'incus-control.jarvis.messages';
function loadJarvisMessages() {
  try {
    const raw = storageGet(JARVIS_MESSAGES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((m) => {
      if (!m || typeof m !== 'object') return false;
      if (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'system') return false;
      if (m.content !== undefined && typeof m.content !== 'string') return false;
      // Drop a dangling in-progress placeholder: sendJarvisMessage() pushes an empty-content
      // assistant bubble before the first token arrives, then fills it in as the stream
      // progresses. If the tab was closed/reloaded mid-stream, that empty placeholder is
      // whatever last got persisted — with no way to resume it, and no pendingAction to show
      // for it either, it's just clutter (and would reach a provider as an empty assistant
      // turn on the next request, which some providers reject outright).
      if (m.role === 'assistant' && !m.content && !m.pendingAction) return false;
      return true;
    });
  } catch { return []; }
}
let jarvisMessages = loadJarvisMessages();
function renderJarvisActionCard(m) {
  const pa = m.pendingAction;
  if (!pa) return '';
  const rollbackLine = pa.rollback ? `<p class="jarvis-action-rollback">${escapeHtml(pa.rollback)}</p>` : '';
  if (pa.resolved === 'approved') return `<div class="jarvis-action-card jarvis-action-resolved">✓ Done: ${escapeHtml(pa.description)}${rollbackLine}</div>`;
  if (pa.resolved === 'rejected') return `<div class="jarvis-action-card jarvis-action-resolved">Declined: ${escapeHtml(pa.description)}</div>`;
  if (pa.resolved === 'expired') return `<div class="jarvis-action-card jarvis-action-resolved">This proposal expired: ${escapeHtml(pa.description)}</div>`;
  if (pa.resolved && pa.resolved.startsWith('error:')) return `<div class="jarvis-action-card jarvis-action-resolved">Failed: ${escapeHtml(pa.description)} (${escapeHtml(pa.resolved.slice(6))})</div>`;
  return `<div class="jarvis-action-card"><p>${escapeHtml(pa.description)}</p>${rollbackLine}<div class="jarvis-action-buttons"><button class="primary" type="button" data-action-approve="${escapeHtml(pa.id)}">Approve</button><button class="ghost" type="button" data-action-reject="${escapeHtml(pa.id)}">Reject</button></div></div>`;
}
// A message carrying `retryText` is a failed/interrupted turn the human can safely
// re-ask verbatim — see sendJarvisMessage()'s catch block for when this gets set.
function renderJarvisRetryButton(m) {
  if (!m.retryText) return '';
  return `<div class="jarvis-action-buttons"><button class="ghost" type="button" data-jarvis-retry="${escapeHtml(m.retryText)}">Retry</button></div>`;
}
// Minimal, safe markdown rendering for Jarvis replies. Escapes all text FIRST
// via the existing escapeHtml(), then converts a small subset of markdown
// (paragraphs, bold, inline code, bullet lists, pipe tables — the only
// formatting Jarvis's system prompt asks it to use) into HTML by matching
// against the already-escaped string. This never re-opens a path for raw
// HTML/script content to reach the page — none of HTML-escaping's output
// entities collide with the markdown syntax characters matched below.
function renderJarvisMarkdown(text) {
  const escaped = escapeHtml(text);
  const inline = (s) => s
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+?)`/g, '<code>$1</code>');
  const lines = escaped.split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    if (/^\s*$/.test(lines[i])) { i += 1; continue; }
    // Fenced code block: a ``` line (optionally with a language tag), consumed verbatim
    // — no inline() bold/code interpretation — up to a matching closing ``` line. If the
    // closing fence hasn't streamed in yet, take everything through the end of input;
    // either way `i` always advances past the opening line first, so an unterminated
    // fence still can't stall the outer loop the way an unmatched table row once did.
    if (/^\s*```\S*\s*$/.test(lines[i])) {
      i += 1;
      const codeLines = [];
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { codeLines.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      blocks.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
      continue;
    }
    // Table: a row of pipes, immediately followed by a |---|---| separator row.
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && lines[i + 1] && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const splitRow = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const header = splitRow(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i += 1; }
      const thead = `<thead><tr>${header.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`;
      blocks.push(`<div class="jarvis-table-scroll"><table>${thead}${tbody}</table></div>`);
      continue;
    }
    // Bullet list: consecutive lines starting with - or *.
    if (/^\s*[-*]\s+/.test(lines[i])) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*]\s+/, '')); i += 1; }
      blocks.push(`<ul>${items.map((it) => `<li>${inline(it)}</li>`).join('')}</ul>`);
      continue;
    }
    // Heading: a line starting with 1-6 #'s — rendered as a bold line, not shown with the literal #'s.
    const headingMatch = /^\s*(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (headingMatch) {
      blocks.push(`<p><strong>${inline(headingMatch[2])}</strong></p>`);
      i += 1;
      continue;
    }
    // Paragraph: consecutive non-blank, non-table, non-list, non-heading lines, joined with <br>.
    // A lone pipe-row that isn't (yet) followed by a valid separator row — e.g. a table
    // header streamed in before its "|---|---|" line has arrived — matches none of the
    // branches above AND is explicitly excluded here, so without this fallback the loop
    // would never advance past it and would spin forever. Render it as plain text for
    // this pass; the next token's re-render picks it up as a real table once complete.
    const para = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^\s*\|.*\|\s*$/.test(lines[i]) && !/^\s*[-*]\s+/.test(lines[i]) && !/^\s*#{1,6}\s+/.test(lines[i])) { para.push(lines[i]); i += 1; }
    if (para.length === 0) { para.push(lines[i]); i += 1; }
    blocks.push(`<p>${inline(para.join('<br>'))}</p>`);
  }
  return blocks.join('');
}
function renderJarvisMessages() {
  const list = $('#jarvis-messages');
  list.innerHTML = jarvisMessages.map((m) => {
    // displayRole lets a message be sent to the model as role:'user' (server strips
    // role:'system' before it ever reaches the model — see server.js) while still
    // rendering with the muted, centered system-notice style, not as a fake human bubble.
    const visualRole = m.displayRole || m.role;
    const bubble = m.content ? `<div class="jarvis-msg jarvis-msg-${escapeHtml(visualRole)}">${renderJarvisMarkdown(m.content)}</div>` : '';
    return bubble + renderJarvisActionCard(m) + renderJarvisRetryButton(m);
  }).join('');
  list.scrollTop = list.scrollHeight;
  // Capped at write time only — bounds localStorage growth over a long-lived tab without
  // touching the live jarvisMessages array or what's sent to the server on the next turn.
  storageSet(JARVIS_MESSAGES_STORAGE_KEY, JSON.stringify(jarvisMessages.slice(-200)));
}
// Paint any conversation restored from localStorage immediately — nothing else triggers
// a render until the human next sends a message or approves/rejects an action, so without
// this the panel would look empty on open despite jarvisMessages already holding history.
if (jarvisMessages.length) renderJarvisMessages();
$('#jarvis-launcher')?.addEventListener('click', () => { $('#jarvis-panel').classList.add('open'); $('#jarvis-input')?.focus(); });
$('#jarvis-close')?.addEventListener('click', () => {
  const panel = $('#jarvis-panel');
  if (panel?.classList.contains('embedded')) { showDashboard(); return; }
  panel?.classList.remove('open');
});
// Reads a fetch Response as Server-Sent Events, yielding each frame's `data:` payload
// parsed as JSON. Generic SSE plumbing, not tied to Jarvis specifically.
async function* readSSE(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLines = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
      if (!dataLines.length) continue;
      try { yield JSON.parse(dataLines.join('\n')); } catch { /* ignore a malformed frame rather than aborting the whole stream */ }
    }
  }
}
async function sendJarvisMessage(text, { isRetry = false } = {}) {
  // The automatic retry (below) re-invokes this same function for the SAME user turn —
  // it must not push a second copy of the question the human never actually re-typed.
  // A manual Retry click goes through the normal (non-retry) path on purpose, since that
  // one really is a fresh turn appended after the failed attempt, not a resumption of it.
  if (!isRetry) {
    jarvisMessages.push({ role: 'user', content: text });
    renderJarvisMessages();
  }
  // In-progress bubble filled in token-by-token below; excluded from the request body
  // sent to the server (it's a UI-only placeholder with nothing in it yet).
  const assistantMsg = { role: 'assistant', content: '' };
  jarvisMessages.push(assistantMsg);
  renderJarvisMessages();
  // Only 'done' and 'error' are terminal SSE events. If the connection drops mid-stream
  // — a network hiccup or a proxy/load-balancer cutting an idle-too-long response short
  // — reader.read() resolves with `done: true` rather than throwing, so the for-await
  // loop below just ends normally with neither ever having arrived. Without this flag
  // that falls through silently: no exception, so the catch block never runs either, and
  // the bubble is left however it last was (empty, or mid-reply) forever, with nothing
  // telling the human Jarvis isn't still "thinking".
  let reachedTerminalEvent = false;
  // A dropped connection (network hiccup, proxy cutting an idle response short) is worth
  // one silent retry — the request itself never really failed. An explicit `error` event,
  // or a non-2xx response, is the server deliberately reporting a real, deterministic
  // failure (e.g. "assistant is not configured") that a retry cannot fix and would just
  // repeat identically, so those are never auto-retried.
  let retryable = true;
  try {
    const res = await fetch('/api/assistant/chat/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: jarvisMessages.slice(0, -1) }),
    });
    if (!res.ok) {
      retryable = false;
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || `${res.status}`);
    }
    for await (const evt of readSSE(res)) {
      if (evt.type === 'token') {
        assistantMsg.content += evt.text;
        renderJarvisMessages();
      } else if (evt.type === 'round_continue') {
        // This round turned out to be an internal read-tool call — its streamed text
        // was never meant to be shown (matches the non-streaming behavior, which
        // discards every intermediate round's visibleText too). Clear the bubble; the
        // next round starts filling it in fresh.
        assistantMsg.content = '';
        renderJarvisMessages();
      } else if (evt.type === 'done') {
        reachedTerminalEvent = true;
        // Authoritative final text replaces whatever streamed — self-heals any minor
        // mismatch between the server's fence-filtering and the fully-parsed reply.
        assistantMsg.content = evt.reply;
        if (evt.pendingAction) assistantMsg.pendingAction = { ...evt.pendingAction, resolved: null };
        if (evt.trimmed) jarvisMessages.unshift({ role: 'system', content: '(earlier messages were trimmed from this conversation to stay within length limits)' });
        renderJarvisMessages();
      } else if (evt.type === 'error') {
        reachedTerminalEvent = true;
        retryable = false;
        throw new Error(evt.message);
      }
    }
    if (!reachedTerminalEvent) throw new Error('the connection was interrupted before Jarvis finished replying');
  } catch (err) {
    // An empty in-progress bubble followed by a system error notice would look like a
    // stray blank reply — drop it first unless something (tokens, a pendingAction) had
    // already landed in it.
    const idx = jarvisMessages.indexOf(assistantMsg);
    const gotNothing = idx !== -1 && !assistantMsg.content && !assistantMsg.pendingAction;
    if (gotNothing) jarvisMessages.splice(idx, 1);
    // One silent, automatic retry — but only when nothing was lost (no tokens rendered
    // yet) AND the failure looks transient, same "bounded, best-effort recovery"
    // convention as the missing-directive nudge in runChatLoop. If a partial reply had
    // already streamed in, silently retrying would discard visible text the human already
    // read, which is worse than reporting the error — that case (and a retry that also
    // fails, or a non-retryable server error) falls through to a visible error notice with
    // a manual Retry button that re-asks the same question as a fresh turn, without
    // touching whatever's already in the transcript.
    // Chained (returned), not fire-and-forget: callers of sendJarvisMessage() await it, and
    // an un-awaited retry here would let this call's promise resolve before the retry's own
    // fetch/render/persist actually finishes, racing with anything that runs right after.
    if (gotNothing && !isRetry && retryable) return sendJarvisMessage(text, { isRetry: true });
    jarvisMessages.push({ role: 'system', content: `Unable to get a response: ${err.message}`, retryText: text });
    renderJarvisMessages();
  }
}

function askJarvisAbout(promptText) {
  $('#jarvis-panel')?.classList.add('open');
  $('#jarvis-input')?.focus();
  sendJarvisMessage(promptText);
}

$('#jarvis-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#jarvis-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  await sendJarvisMessage(text);
});
$('#jarvis-messages')?.addEventListener('click', async (e) => {
  const retryText = e.target?.dataset?.jarvisRetry;
  if (retryText) { sendJarvisMessage(retryText); return; }
  const approveId = e.target?.dataset?.actionApprove;
  const rejectId = e.target?.dataset?.actionReject;
  const id = approveId || rejectId;
  if (!id) return;
  const msg = jarvisMessages.find((m) => m.pendingAction && m.pendingAction.id === id);
  if (!msg || msg.pendingAction.busy) return;
  msg.pendingAction.busy = true;
  try {
    if (approveId) {
      let approvalBody;
      if (msg.pendingAction.accountSetup) {
        const account = await requestJarvisAccountSetup({ recreate: msg.pendingAction.recreate === true });
        if (account === null) return;
        if (account.family) approvalBody = { accountSetup: account };
      }
      if (msg.pendingAction.recreate) approvalBody = { ...approvalBody, confirmRecreate: true };
      const actionResult = await api('POST', `/api/assistant/actions/${id}/approve`, approvalBody);
      msg.pendingAction.resolved = 'approved';
      // Sent as role:'user' so it actually reaches the model on the next turn (role:'system'
      // is stripped server-side) — without this, the model's context never learns the action
      // executed, and a later "what's it set to now?" gets answered from its stale prior read
      // instead of a fresh one. displayRole keeps it looking like a system notice, not a fake
      // human message, in the transcript.
      jarvisMessages.push({ role: 'user', displayRole: 'system', content: actionResult.status === 'running' ? `[Action approved] Backup run ${actionResult.runId} started. Completion is not yet confirmed. Use get_backups to check its status.` : `[Action approved] "${msg.pendingAction.description}" was approved and has now been executed.` });
    } else {
      await api('POST', `/api/assistant/actions/${id}/reject`);
      msg.pendingAction.resolved = 'rejected';
      jarvisMessages.push({ role: 'user', displayRole: 'system', content: `[Action rejected] "${msg.pendingAction.description}" was rejected and was NOT executed.` });
    }
  } catch (err) {
    // Same reasoning as the approved/rejected messages above: without this, a ticket that
    // expired (5-minute TTL) or failed to resolve for some other reason leaves the model's
    // context saying nothing either way, so a later "did that go through?" gets answered
    // from the original proposal text as if it were still pending or had succeeded.
    if (err.proposalRetained) { toast(err.message, 'error'); return; }
    const expired = /expired|already resolved/i.test(err.message);
    msg.pendingAction.resolved = expired ? 'expired' : `error:${err.message}`;
    const verb = approveId ? 'approved' : 'rejected';
    const content = err.actionPartial
      ? `[Action incomplete] ${err.message}`
      : expired
      ? `[Action expired] "${msg.pendingAction.description}" could not be ${verb} — it expired or was already resolved before a human acted on it. It was NOT executed. Propose it again if it's still needed.`
      : `[Action failed] "${msg.pendingAction.description}" could not be ${verb}: ${err.message}. It was NOT executed.`;
    jarvisMessages.push({ role: 'user', displayRole: 'system', content });
  } finally { msg.pendingAction.busy = false; }
  renderJarvisMessages();
});
$('#alerts-close')?.addEventListener('click', () => $('#alerts-dialog').close());
$('#alerts-config-open')?.addEventListener('click', openAlertConfig);
$('#ac-close')?.addEventListener('click', () => $('#alert-config-dialog').close());
$('#ac-save')?.addEventListener('click', saveAlertConfig);
$('#ac-test')?.addEventListener('click', testAlertWebhook);
$('#ac-digest-send-now')?.addEventListener('click', sendDigestNow);
$('#ports-close').addEventListener('click', () => $('#ports-dialog').close());
$('#ports-add').addEventListener('submit', addPort);
renderEvents();

// Instance details drawer controls
document.querySelectorAll('[data-drawer-tab]').forEach((button) => button.addEventListener('click', () => setDrawerTab(button.dataset.drawerTab)));
$('#drawer-recommendation-primary')?.addEventListener('click', () => { if (activeRecommendation) setDrawerTab(recommendationTarget(activeRecommendation).tab); });
$('#drawer-recommendation-resolve')?.addEventListener('click', () => closeRecommendationReview('resolved'));
$('#drawer-recommendation-dismiss')?.addEventListener('click', () => closeRecommendationReview('dismissed'));

$('#drawer-log-search')?.addEventListener('input', renderDrawerLogText);
$('#drawer-log-refresh')?.addEventListener('click', () => loadDrawerLogs({ append: (drawerLogActiveSource || 'console') === 'console' }));
$('#drawer-log-follow')?.addEventListener('click', toggleDrawerLogFollow);
$('#drawer-log-download')?.addEventListener('click', downloadDrawerLogs);

$('#drawer-copy-ip')?.addEventListener('click', async () => {
  if (!selectedInstance?.ipv4) return toast('This instance does not have an IP address yet.', 'info');
  try { await navigator.clipboard.writeText(selectedInstance.ipv4); toast('IP address copied to the clipboard.', 'success', 'Copied'); }
  catch { toast('Your browser blocked clipboard access.', 'error'); }
});
$('#drawer-close')?.addEventListener('click', closeInstanceDrawer);
$('#instance-drawer-backdrop')?.addEventListener('click', closeInstanceDrawer);
$('#drawer-primary-action')?.addEventListener('click', () => withSelectedInstance(async (inst) => {
  const action = inst.status === 'Running' ? 'stop' : 'start';
  closeInstanceDrawer();
  if (action === 'stop') openProtectedAction(inst.name, 'stop'); else await act(inst.name, action);
}));
$('#drawer-console')?.addEventListener('click', () => withSelectedInstance((inst) => openConsole(inst.name)));
$('#drawer-restart')?.addEventListener('click', () => withSelectedInstance((inst) => { closeInstanceDrawer(); openProtectedAction(inst.name, 'restart'); }));
$('#drawer-save-template')?.addEventListener('click', async () => {
  if (!selectedInstance || !currentServer) return;
  try {
    const spec = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/template-spec`);
    await saveAsTemplate(spec);
  } catch (e) { toast(e.message, 'error'); }
});
$('#drawer-snapshots')?.addEventListener('click', () => setDrawerTab('snapshots'));
$('#drawer-snapshot-refresh')?.addEventListener('click', () => loadDrawerSnapshots({ force: true }));
$('#drawer-snapshot-create')?.addEventListener('submit', createDrawerSnapshot);
$('#drawer-snapshot-schedule')?.addEventListener('submit', saveDrawerSnapshotSchedule);
$('#drawer-logs')?.addEventListener('click', () => withSelectedInstance((inst) => openLogs(inst)));
$('#drawer-config')?.addEventListener('click', () => withSelectedInstance((inst) => openConfig(inst.name)));
$('#drawer-check-updates')?.addEventListener('click', () => withSelectedInstance(async (inst) => {
  const btn = $('#drawer-check-updates'); const msg = $('#drawer-check-updates-msg');
  if (msg) msg.textContent = '';
  btn.disabled = true;
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(inst.name)}/check-updates`);
    await dashboardPoller.poke({ force: true });
    toast('Guest package updates checked.', 'success');
  } catch (e) {
    if (msg) msg.textContent = e.message; else await alertDialog(e.message);
  } finally {
    btn.disabled = false;
  }
}));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#instance-drawer')?.classList.contains('open')) closeInstanceDrawer(); });

$('#drawer-recovery-purpose')?.addEventListener('change', updateRecoveryNamePreview);
$('#drawer-snapshot-name')?.addEventListener('input', updateRecoveryNamePreview);
$('#drawer-recovery-milestone')?.addEventListener('change', updateRecoveryNamePreview);
$('#recovery-restore-confirm')?.addEventListener('click', () => pendingRestoreSnapshot && restoreDrawerSnapshot(pendingRestoreSnapshot.name));
$('#protected-action-confirm')?.addEventListener('click', () => runProtectedAction(true));
$('#protected-action-anyway')?.addEventListener('click', () => runProtectedAction(false));

boot();

$('#theme-toggle')?.addEventListener('click', () => applyTheme(document.body.dataset.theme === 'neon' ? 'standard' : 'neon'));
