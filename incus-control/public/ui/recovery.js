import { appState } from './state.js';
import { $, alertDialog, api, escapeHtml } from './core.js';
import { dashboardState, recoveryHealthByInstance } from './state.js';
import { renderInstances } from './instances.js';
import { openInstanceDrawer, recoveryConfidence, recoveryHealth, relativeRecoveryTime, setDrawerTab } from './drawer.js';
import { dashboardPoller, renderTodaysFocus } from './widgets.js';
import { setActiveNav } from './nav.js';

function recoveryAttentionClass(health) {
  if (health.score >= 80) return 'protected';
  if (health.score >= 45) return 'attention';
  return 'risk';
}

export function renderGlobalRecoveryRows() {
  const list = $('#global-recovery-list');
  if (!list) return;
  const query = ($('#global-recovery-search')?.value || '').trim().toLowerCase();
  const filter = $('#global-recovery-filter')?.value || 'all';
  const rows = appState.globalRecoveryRows.filter((row) => {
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

export function renderRecoveryRecommendations() {
  const target = $('#global-recovery-recommendations');
  if (!target) return;
  const recommendations = [];
  for (const row of appState.globalRecoveryRows) {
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

export function renderGlobalRecoverySummary() {
  const total = appState.globalRecoveryRows.length;
  const protectedCount = appState.globalRecoveryRows.filter((row) => row.health.score >= 80).length;
  const attentionCount = total - protectedCount;
  const points = appState.globalRecoveryRows.reduce((sum, row) => sum + row.snapshots.length, 0);
  const average = total ? Math.round(appState.globalRecoveryRows.reduce((sum, row) => sum + row.health.score, 0) / total) : 0;
  const confidenceAverage = total ? Math.round(appState.globalRecoveryRows.reduce((sum, row) => sum + row.confidence.score, 0) / total) : 0;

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

export async function loadGlobalRecoveryCenter() {
  const list = $('#global-recovery-list');
  if (!list || !appState.currentServer) return;
  const requestedInstances = [...appState.currentInstances];
  list.innerHTML = '<p class="events-empty">Checking recovery health across this environment…</p>';
  return dashboardState.runForSelection(
    (requestedServer) => Promise.allSettled(requestedInstances.map(async (instance) => {
      const data = await api('GET', `/api/servers/${requestedServer}/instances/${encodeURIComponent(instance.name)}/snapshots`);
      const snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
      return { instance, snapshots, schedule: data.schedule || {}, health: recoveryHealth(snapshots, data.schedule || {}), confidence: recoveryConfidence(snapshots, data.schedule || {}) };
    })),
    (results) => {
      appState.globalRecoveryRows = results.map((result, index) => result.status === 'fulfilled'
        ? result.value
        : { instance: requestedInstances[index], snapshots: [], schedule: {}, health: { score: 0, state: 'Unavailable', detail: 'Recovery information could not be loaded.', newest: null }, confidence: { score: 0, label: 'Unavailable' } });

      recoveryHealthByInstance.clear();
      appState.globalRecoveryRows.forEach((row) => recoveryHealthByInstance.set(row.instance.name, row.health));

      renderGlobalRecoverySummary();
      renderRecoveryRecommendations();
      renderGlobalRecoveryRows();
      renderInstances();
      renderTodaysFocus();
    },
  );
}

export function openGlobalRecoveryCenter() {
  if (!appState.currentServer) { alertDialog('Select a server first.'); return; }
  appState.activeCenter = 'recovery';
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
