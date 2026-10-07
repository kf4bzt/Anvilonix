import { createDashboardPoller } from '/dashboardPoller.js';
import { appState } from './state.js';
import { $, fmtBytes } from './core.js';
import { drawerCpuHistory } from './state.js';
import { eventsLog } from './feedback.js';
import { loadDashboardSnapshot } from './dashboard.js';
import { loadAlerts } from './alerts.js';
import { renderInstances } from './instances.js';
import { renderDrawerMetrics } from './drawer.js';
import { openResources } from './resources.js';
import { openGlobalRecoveryCenter } from './recovery.js';

export function barEl(label, used, total) {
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


export function renderTodaysFocus() {
  const list = $('#today-focus-list');
  const summary = $('#today-focus-summary');
  if (!list || !summary) return;

  const items = [];
  const add = (tone, icon, title, copy, action, handler) => items.push({ tone, icon, title, copy, action, handler });
  if (!appState.currentServer || !appState.serverOnline) {
    add('risk', '!', 'Environment unavailable', 'Select an environment or verify the Incus connection before making changes.');
  } else {
    const rows = typeof appState.globalRecoveryRows !== 'undefined' ? appState.globalRecoveryRows : [];
    if (rows.length) {
      const atRisk = rows.filter((r) => r.health.score < 45).length;
      const attention = rows.filter((r) => r.health.score >= 45 && r.health.score < 80).length;
      if (atRisk) add('risk', '🛡', `${atRisk} instance${atRisk === 1 ? '' : 's'} at recovery risk`, 'These systems have no dependable recent recovery point.', 'Open Recovery Center', openGlobalRecoveryCenter);
      else if (attention) add('warn', '🛡', `${attention} instance${attention === 1 ? '' : 's'} need recovery attention`, 'Review stale recovery points, schedules, or missing known-good milestones.', 'Review protection', openGlobalRecoveryCenter);
      else add('good', '✓', 'Recovery coverage looks healthy', 'Every evaluated instance has a recent place to return to.', 'View Recovery Center', openGlobalRecoveryCenter);
    } else {
      add('neutral', '🛡', 'Recovery evaluation pending', 'Recovery Center is still checking the protection status of this environment.', 'Check now', openGlobalRecoveryCenter);
    }

    const pools = appState.dashboardHealth?.pools || [];
    const total = pools.reduce((sum, pool) => sum + (pool.total || 0), 0);
    const used = pools.reduce((sum, pool) => sum + (pool.used || 0), 0);
    const pct = total > 0 ? (used / total) * 100 : null;
    if (pct != null && pct >= 90) add('risk', '▥', `Storage is ${pct.toFixed(0)}% full`, 'Capacity is critical. Review pools before snapshots or workloads consume the remaining space.', 'Review storage', () => openResources('storage'));
    else if (pct != null && pct >= 75) add('warn', '▥', `Storage is ${pct.toFixed(0)}% full`, 'Capacity is trending high. Plan cleanup or expansion before it becomes urgent.', 'Review storage', () => openResources('storage'));
    else if (pct != null) add('good', '▥', 'Storage capacity is comfortable', `${pct.toFixed(0)}% of available pool capacity is currently used.`, 'View pools', () => openResources('storage'));

    const stopped = appState.currentInstances.filter((instance) => instance.status !== 'Running').length;
    if (stopped) add('neutral', '■', `${stopped} instance${stopped === 1 ? ' is' : 's are'} stopped`, 'Confirm these systems are intentionally offline.', 'Show stopped', () => { appState.attentionOnly = false; $('#attention-filter')?.classList.remove('active'); $('#instance-status-filter').value = 'stopped'; renderInstances(); document.querySelector('.instances-table-wrap')?.scrollIntoView({ block: 'nearest' }); });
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
    appState.attentionOnly = true;
    const filter = $('#attention-filter');
    filter?.classList.add('active');
    filter?.setAttribute('aria-pressed', 'true');
    if ($('#instance-status-filter')) $('#instance-status-filter').value = 'all';
    renderInstances();
    document.querySelector('.instances-table-wrap')?.scrollIntoView({ block: 'nearest' });
  });
  line.append(text, button);
}

function pushSample(arr, val) { arr.push(val); if (arr.length > 60) arr.shift(); }

export function resetMetrics() {
  appState.cpuHistory = []; appState.memHistory = []; appState.storageHistory = [];
  appState.prevCpuSample = null; appState.instanceCpuPct = new Map(); appState.dashboardHealth = null;
  renderResourceUsage();
}

export function recordCpuSample(instances, { render = true } = {}) {
  const now = Date.now();
  const byName = new Map(instances.map((i) => [i.name, i.cpu || 0]));
  if (appState.prevCpuSample && appState.dashboardHealth && appState.dashboardHealth.cpuThreads > 0) {
    const elapsedMs = now - appState.prevCpuSample.t;
    if (elapsedMs > 250) {
      const elapsedNs = elapsedMs * 1e6;
      let usedNs = 0;
      for (const inst of instances) {
        const prev = appState.prevCpuSample.byName.get(inst.name);
        if (prev == null || inst.cpu < prev) { appState.instanceCpuPct.delete(inst.name); continue; }
        const deltaNs = inst.cpu - prev;
        const pct = (deltaNs / elapsedNs) * 100;
        appState.instanceCpuPct.set(inst.name, pct);
        const history = drawerCpuHistory.get(inst.name) || [];
        history.push(pct); if (history.length > 60) history.shift(); drawerCpuHistory.set(inst.name, history);
        usedNs += deltaNs;
      }
      const coresUsed = usedNs / elapsedNs;
      pushSample(appState.cpuHistory, Math.min(100, (coresUsed / appState.dashboardHealth.cpuThreads) * 100));
      if (render) renderResourceUsage();
      if (render && appState.selectedInstance) {
        const fresh = instances.find((item) => item.name === appState.selectedInstance.name);
        if (fresh) appState.selectedInstance = fresh;
        renderDrawerMetrics();
      }
    }
  }
  appState.prevCpuSample = { t: now, byName };
}

export function recordHealthSample(health) {
  if (!health) return;
  const memPct = health.memoryTotal > 0 ? (health.memoryUsed / health.memoryTotal) * 100 : 0;
  const totalStorage = (health.pools || []).reduce((sum, pool) => sum + (pool.total || 0), 0);
  const usedStorage = (health.pools || []).reduce((sum, pool) => sum + (pool.used || 0), 0);
  const storagePct = totalStorage > 0 ? (usedStorage / totalStorage) * 100 : 0;
  pushSample(appState.memHistory, memPct);
  pushSample(appState.storageHistory, storagePct);
}

function shouldPollDashboard() {
  const main = document.querySelector('.workspace main');
  if (!appState.currentServer || !main) return false;
  if (['fleet-mode', 'cluster-mode', 'recovery-mode', 'jarvis-mode', 'center-mode'].some((mode) => main.classList.contains(mode))) return false;
  const readingDetail = document.body.classList.contains('drawer-open') && (appState.selectedDrawerTab === 'logs' || appState.selectedDrawerTab === 'snapshots');
  return !readingDetail;
}

export const dashboardPoller = createDashboardPoller({
  refresh: loadDashboardSnapshot,
  shouldPoll: shouldPollDashboard,
  isHidden: () => document.hidden,
  schedule: (fn, delay) => setTimeout(fn, delay),
  cancel: (handle) => clearTimeout(handle),
  now: () => Date.now(),
});

export function refreshForServerChange() {
  dashboardPoller.restart({ force: true });
}
export function startAlertPolling() {
  loadAlerts();
  if (!appState.alertTimer) appState.alertTimer = setInterval(loadAlerts, 10_000);
}
export function stopAlertPolling() {
  if (!appState.alertTimer) return;
  clearInterval(appState.alertTimer);
  appState.alertTimer = null;
}

function sparklinePoints(values, w, h) {
  const n = values.length;
  if (n < 2) return '';
  const stepX = w / (n - 1);
  return values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${(i * stepX).toFixed(1)},${(h - Math.max(0, Math.min(100, v)) / 100 * h).toFixed(1)}`).join(' ');
}
export function drawSpark(svgEl, values, color) {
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

export function renderResourceUsage() {
  const cpuVal = appState.cpuHistory.length ? appState.cpuHistory[appState.cpuHistory.length - 1] : null;
  const memVal = appState.memHistory.length ? appState.memHistory[appState.memHistory.length - 1] : null;
  const stoVal = appState.storageHistory.length ? appState.storageHistory[appState.storageHistory.length - 1] : null;
  $('#ru-cpu-value').textContent = cpuVal == null ? '–' : `${cpuVal.toFixed(1)}%`;
  $('#ru-memory-value').textContent = memVal == null ? '–' : `${memVal.toFixed(1)}%`;
  $('#ru-storage-value').textContent = stoVal == null ? '–' : `${stoVal.toFixed(1)}%`;
  drawSpark($('#ru-cpu-spark'), appState.cpuHistory, 'var(--primary)');
  drawSpark($('#ru-memory-spark'), appState.memHistory, 'var(--vm-accent)');
  drawSpark($('#ru-storage-spark'), appState.storageHistory, 'var(--success)');
}

export function renderStatus() {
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
  const serverName = appState.servers.find((s) => s.id === appState.currentServer)?.name || '—';
  list.append(row(serverName, appState.currentServer ? (appState.serverOnline ? 'Online' : 'Offline') : '—', appState.currentServer ? (appState.serverOnline ? 'online' : 'offline') : null));
  list.append(row('Incus Version', (appState.dashboardHealth && appState.dashboardHealth.version) || '—'));
  list.append(row('Total Instances', String(appState.currentInstances.length)));
  list.append(row('Running', String(appState.currentInstances.filter((i) => i.status === 'Running').length)));
  list.append(row('Stopped', String(appState.currentInstances.filter((i) => i.status !== 'Running').length)));
  list.append(row('Total Images', String(appState.localImagesCount)));
  list.append(row('Networks', String(appState.dashboardResourcesCount.networks)));
  list.append(row('Storage Pools', String(appState.dashboardResourcesCount.pools)));
}
