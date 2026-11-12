import { appState } from './state.js';
import { $, api, confirmDialog, fmtBytes, fmtDate, useBtn } from './core.js';
import { drawerCpuHistory } from './state.js';
import { eventsLog, logEvent, toast } from './feedback.js';
import { renderDrawerConfidence } from './alerts.js';
import { renderRecommendationReview } from './instances.js';
import { dashboardPoller, drawSpark } from './widgets.js';
import { cleanLog, pickDefaultLogTab, renderLogTabs } from './logs.js';

// --- Instance details drawer ---------------------------------------------
function instanceTypeLabel(inst) {
  return inst.category === 'vm' ? 'Virtual Machine' : inst.category === 'oci' ? 'Docker OCI' : 'Container';
}

export function setDrawerTab(tab) {
  appState.selectedDrawerTab = tab;
  document.querySelectorAll('[data-drawer-tab]').forEach((button) => button.classList.toggle('active', button.dataset.drawerTab === tab));
  document.querySelectorAll('.drawer-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `drawer-panel-${tab}`));
  if (tab === 'metrics') renderDrawerMetrics();
  if (tab === 'activity') renderDrawerActivity();
  if (tab === 'logs') loadDrawerLogWorkspace();
  else stopDrawerLogFollow();
  if (tab === 'snapshots') loadDrawerSnapshots();
  if (tab !== 'logs' && tab !== 'snapshots') dashboardPoller.poke();
}

export function renderDrawerMetrics() {
  if (!appState.selectedInstance) return;
  const cpu = appState.instanceCpuPct.get(appState.selectedInstance.name);
  const history = drawerCpuHistory.get(appState.selectedInstance.name) || [];
  $('#drawer-metric-cpu').textContent = cpu == null ? 'Waiting for sample…' : `${cpu.toFixed(1)}%`;
  drawSpark($('#drawer-cpu-spark'), history, 'var(--primary)');
  const total = appState.dashboardHealth?.memoryTotal || 0;
  const used = appState.selectedInstance.memory || 0;
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
  $('#drawer-memory').textContent = used ? fmtBytes(used) : 'No data';
  $('#drawer-memory-fill').style.width = `${pct}%`;
  $('#drawer-memory-note').textContent = total > 0 ? `${pct.toFixed(1)}% of host memory (${fmtBytes(total)})` : 'Waiting for host memory data…';
}

export function renderDrawerActivity() {
  const list = $('#drawer-activity-list');
  if (!list || !appState.selectedInstance) return;
  list.innerHTML = '';
  const needle = appState.selectedInstance.name.toLowerCase();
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

export function relativeRecoveryTime(value) {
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

export function recoveryHealth(snapshots, schedule) {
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

export function recoveryConfidence(snapshots, schedule) {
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

export function updateRecoveryNamePreview() {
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

export async function loadDrawerSnapshots({ force = false } = {}) {
  if (!appState.selectedInstance || !appState.currentServer) return;
  const key = `${appState.currentServer}:${appState.selectedInstance.name}`;
  if (!force && appState.drawerSnapshotsLoadedFor === key && $('#drawer-snapshot-list')?.children.length) return;
  const list = $('#drawer-snapshot-list');
  const error = $('#drawer-snapshot-error');
  if (!list) return;
  error.textContent = '';
  list.innerHTML = '<p class="events-empty">Loading recovery points…</p>';
  try {
    const data = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.selectedInstance.name)}/snapshots`);
    if (!appState.selectedInstance || key !== `${appState.currentServer}:${appState.selectedInstance.name}`) return;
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
    appState.drawerSnapshotsLoadedFor = key;
    updateRecoveryNamePreview();
  } catch (e) {
    list.innerHTML = '<p class="events-empty">Unable to load recovery points.</p>';
    error.textContent = e.message;
  }
}

export async function createRecoveryPoint(instanceName, { purpose = 'custom', label = 'Manual recovery point', milestone = false, notes = '', serverId = appState.currentServer } = {}) {
  const name = recoverySnapshotName({ purpose, label, milestone });
  await api('POST', `/api/servers/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(instanceName)}/snapshots`, { name, purpose, label, milestone, notes });
  logEvent(`${instanceName}: created recovery point ${name}`, 'success');
  return name;
}

export async function createDrawerSnapshot(event) {
  event.preventDefault();
  if (!appState.selectedInstance) return;
  const purpose = $('#drawer-recovery-purpose').value;
  const label = $('#drawer-snapshot-name').value.trim();
  const milestone = $('#drawer-recovery-milestone').checked;
  const notes = $('#drawer-recovery-notes')?.value.trim() || '';
  if (!label) return;
  const button = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const name = await createRecoveryPoint(appState.selectedInstance.name, { purpose, label, milestone, notes });
    $('#drawer-snapshot-name').value = '';
    $('#drawer-recovery-milestone').checked = false;
    if ($('#drawer-recovery-notes')) $('#drawer-recovery-notes').value = '';
    appState.drawerSnapshotsLoadedFor = null;
    await loadDrawerSnapshots({ force: true });
    toast(`Recovery point ${name} created`, 'success');
  } catch (e) { $('#drawer-snapshot-error').textContent = e.message; toast(e.message, 'error'); }
  finally { button.disabled = false; updateRecoveryNamePreview(); }
}
function previewDrawerRestore(snapshot) {
  if (!appState.selectedInstance) return;
  appState.pendingRestoreSnapshot = snapshot;
  const display = snapshot.metadata?.label ? { title: snapshot.metadata.label, type: snapshot.metadata.milestone ? 'Milestone' : (recoveryPurposeLabels[snapshot.metadata.purpose] || recoveryDisplayName(snapshot.name).type), milestone: !!snapshot.metadata.milestone } : recoveryDisplayName(snapshot.name);
  $('#recovery-restore-title').textContent = display.title;
  $('#recovery-restore-instance').textContent = appState.selectedInstance.name;
  $('#recovery-restore-created').textContent = fmtDate(snapshot.createdAt) || 'Unknown';
  $('#recovery-restore-type').textContent = display.type;
  $('#recovery-restore-state').textContent = snapshot.stateful ? 'Includes running state' : 'Filesystem recovery point';
  $('#recovery-restore-dialog').showModal();
}

export async function restoreDrawerSnapshot(snapshot) {
  if (!appState.selectedInstance) return;
  const instanceName = appState.selectedInstance.name;
  const button = $('#recovery-restore-confirm');
  button.disabled = true;
  try {
    await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(instanceName)}/snapshots/${encodeURIComponent(snapshot)}/restore`);
    logEvent(`${instanceName}: restored recovery point ${snapshot}`, 'success');
    toast(`Restored ${snapshot}`, 'success');
    $('#recovery-restore-dialog').close();
    await loadDrawerSnapshots({ force: true });
  } catch (e) { toast(e.message, 'error'); }
  finally { button.disabled = false; appState.pendingRestoreSnapshot = null; }
}

async function deleteDrawerSnapshot(snapshot) {
  if (!appState.selectedInstance || !(await confirmDialog(`Delete recovery point "${snapshot}"?`))) return;
  try {
    await api('DELETE', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.selectedInstance.name)}/snapshots/${encodeURIComponent(snapshot)}`);
    logEvent(`${appState.selectedInstance.name}: deleted recovery point ${snapshot}`, 'success');
    appState.drawerSnapshotsLoadedFor = null;
    await loadDrawerSnapshots({ force: true });
    toast(`Deleted ${snapshot}`, 'success');
  } catch (e) { toast(e.message, 'error'); }
}

export async function saveDrawerSnapshotSchedule(event) {
  event.preventDefault();
  if (!appState.selectedInstance) return;
  const button = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('PUT', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.selectedInstance.name)}/snapshot-schedule`, {
      schedule: $('#drawer-schedule-value').value.trim(),
      expiry: $('#drawer-schedule-expiry').value.trim(),
      pattern: $('#drawer-schedule-pattern').value.trim(),
    });
    logEvent(`${appState.selectedInstance.name}: updated automatic recovery policy`, 'success');
    toast('Automatic protection policy saved', 'success');
    appState.drawerSnapshotsLoadedFor = null;
    await loadDrawerSnapshots({ force: true });
  } catch (e) { $('#drawer-snapshot-error').textContent = e.message; toast(e.message, 'error'); }
  finally { button.disabled = false; }
}

export function renderDrawerLogText() {
  const el = $('#drawer-log-content');
  if (!el) return;
  const query = ($('#drawer-log-search')?.value || '').trim().toLowerCase();
  const lines = appState.drawerLogText.replace(/\r\n?/g, '\n').split('\n');
  const shown = query ? lines.filter((line) => line.toLowerCase().includes(query)) : lines;
  const text = shown.join('\n').trimEnd();
  el.textContent = text || (query ? 'No lines match this search.' : '(no log output)');
  $('#drawer-log-count').textContent = `${shown.filter((line) => line.length).length} line${shown.filter((line) => line.length).length === 1 ? '' : 's'}${query ? ' matched' : ''}`;
}

function setDrawerLogState(text) {
  const state = $('#drawer-log-state');
  if (state) state.textContent = text;
}

async function loadDrawerLogSources() {
  if (!appState.selectedInstance || !appState.currentServer) return;
  const key = `${appState.currentServer}:${appState.selectedInstance.name}`;
  if (appState.drawerLogSourcesLoadedFor === key && appState.drawerLogTabs.length) return;
  appState.drawerLogTabs = [{ source: 'console', label: 'Console output' }];
  try {
    const result = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.selectedInstance.name)}/logs`);
    if (Array.isArray(result.tabs) && result.tabs.length) appState.drawerLogTabs = result.tabs;
  } catch { /* keep console fallback */ }
  appState.drawerLogActiveSource = pickDefaultLogTab(appState.drawerLogTabs, appState.selectedInstance.status);
  renderLogTabs($('#drawer-log-tabs'), appState.drawerLogTabs, appState.drawerLogActiveSource, selectDrawerLogTab);
  appState.drawerLogSourcesLoadedFor = key;
}

// Switching tabs starts a fresh view, mirroring the main Logs dialog's selectLogTab.
function selectDrawerLogTab(source) {
  appState.drawerLogActiveSource = source;
  renderLogTabs($('#drawer-log-tabs'), appState.drawerLogTabs, appState.drawerLogActiveSource, selectDrawerLogTab);
  stopDrawerLogFollow();
  appState.drawerLogText = '';
  loadDrawerLogs();
}

export async function loadDrawerLogs({ append = false } = {}) {
  if (!appState.selectedInstance || !appState.currentServer) return;
  const instanceName = appState.selectedInstance.name;
  const source = appState.drawerLogActiveSource || 'console';
  setDrawerLogState('Loading…');
  $('#drawer-log-refresh').disabled = true;
  try {
    const result = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(instanceName)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(result.content || '');
    appState.drawerLogText = append && source === 'console' ? appState.drawerLogText + text : text;
    renderDrawerLogText();
    setDrawerLogState(`Loaded ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    const content = $('#drawer-log-content'); if (content) content.scrollTop = content.scrollHeight;
  } catch (error) {
    appState.drawerLogText = `Error: ${error.message}`;
    renderDrawerLogText();
    setDrawerLogState('Load failed');
  } finally {
    $('#drawer-log-refresh').disabled = false;
    $('#drawer-log-follow').classList.toggle('hidden', source !== 'console');
  }
}

async function loadDrawerLogWorkspace() {
  if (!appState.selectedInstance) return;
  await loadDrawerLogSources();
  await loadDrawerLogs();
}

function stopDrawerLogFollow() {
  if (appState.drawerLogsWs) { try { appState.drawerLogsWs.close(); } catch { /* ignore */ } appState.drawerLogsWs = null; }
  appState.drawerLogsConnecting = false;
  const button = $('#drawer-log-follow');
  if (button) button.textContent = 'Follow live';
  if (appState.selectedDrawerTab === 'logs') setDrawerLogState('Ready');
}

export async function toggleDrawerLogFollow() {
  if (appState.drawerLogsWs) { stopDrawerLogFollow(); return; }
  if (appState.drawerLogsConnecting || !appState.selectedInstance) return;
  appState.drawerLogsConnecting = true;
  setDrawerLogState('Connecting…');
  const instanceName = appState.selectedInstance.name;
  let ticket;
  try {
    ({ ticket } = await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(instanceName)}/logs/follow`));
  } catch (error) {
    appState.drawerLogsConnecting = false; setDrawerLogState('Connection failed'); toast(error.message, 'error'); return;
  }
  if (!appState.selectedInstance || appState.selectedInstance.name !== instanceName || appState.selectedDrawerTab !== 'logs') { appState.drawerLogsConnecting = false; return; }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${proto}://${location.host}/logs-follow?ticket=${ticket}`);
  socket.binaryType = 'arraybuffer'; appState.drawerLogsWs = socket; appState.drawerLogsConnecting = false;
  $('#drawer-log-follow').textContent = 'Stop following'; setDrawerLogState('Following live');
  const decoder = new TextDecoder();
  socket.onmessage = (event) => {
    if (appState.drawerLogsWs !== socket) return;
    const chunk = typeof event.data === 'string' ? event.data : decoder.decode(new Uint8Array(event.data));
    appState.drawerLogText += cleanLog(chunk); renderDrawerLogText();
    const content = $('#drawer-log-content'); if (content) content.scrollTop = content.scrollHeight;
  };
  socket.onclose = () => { if (appState.drawerLogsWs === socket) { appState.drawerLogsWs = null; $('#drawer-log-follow').textContent = 'Follow live'; setDrawerLogState('Follow stopped'); } };
}

export function downloadDrawerLogs() {
  if (!appState.selectedInstance) return;
  const source = appState.drawerLogActiveSource || 'console';
  const blob = new Blob([appState.drawerLogText], { type: 'text/plain;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${appState.selectedInstance.name}-${source.replace(/[^A-Za-z0-9._-]+/g, '-')}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
  document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(link.href);
  toast('Log file prepared for download.', 'success');
}

export function openInstanceDrawer(inst) {
  stopDrawerLogFollow();
  appState.drawerLogText = '';
  appState.drawerLogSourcesLoadedFor = null;
  appState.drawerSnapshotsLoadedFor = null;
  appState.selectedInstance = inst;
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
  const freshness = appState.imageFreshnessCache[`${appState.currentServer}:${inst.name}`];
  $('#drawer-image-freshness').textContent = (freshness && freshness.outdated) ? `→ newer build available (${freshness.latestSerial})` : '';
  $('#drawer-created').textContent = fmtDate(inst.createdAt) || 'Unknown';
  const cpu = appState.instanceCpuPct.get(inst.name);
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

export function closeInstanceDrawer() {
  stopDrawerLogFollow();
  const drawer = $('#instance-drawer');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  $('#instance-drawer-backdrop').classList.add('hidden');
  $('#instance-drawer-backdrop').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('drawer-open');
  appState.selectedInstance = null;
}

export function withSelectedInstance(fn) {
  if (appState.selectedInstance) fn(appState.selectedInstance);
}
