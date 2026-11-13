import { appState } from './state.js';
import { $, api, escapeHtml, fmtBytes, fmtDate, storageGet, storageSet } from './core.js';
import { confidenceByInstance, recommendationStates, recoveryHealthByInstance, selectedInstances } from './state.js';
import { updateBulkBar } from './bulk.js';
import { eventsLog, pendingInstanceActions, pendingLabel, toast } from './feedback.js';
import { confidenceClass } from './alerts.js';
import { openInstanceDrawer, relativeRecoveryTime, setDrawerTab } from './drawer.js';
import { act, closeRowMenu, openConsole, openProtectedAction, toggleRowMenu } from './actions.js';
import { dashboardPoller } from './widgets.js';
import { setActiveNav } from './nav.js';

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
  $('#summary-images').textContent = String(appState.localImagesCount);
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
  if (view === 'all') return ['type', 'cpu', 'memory'];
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
export function currentColumnView() {
  const main = document.querySelector('.workspace main');
  if (main?.classList.contains('workload-mode')) return appState.categoryFilter || 'all';
  return 'dashboard';
}
export function applyColumnsForView(view) {
  const cols = columnsForView(view);
  document.body.dataset.cols = cols.join(' ');
  document.body.dataset.workload = view;
  document.querySelectorAll('#column-picker input[data-col]').forEach((input) => {
    input.checked = cols.includes(input.dataset.col);
  });
}
export function setAttentionFilter(on) {
  appState.attentionOnly = on;
  const filter = $('#attention-filter');
  filter?.classList.toggle('active', on);
  filter?.setAttribute('aria-pressed', String(on));
  $('#workload-attention-card')?.classList.toggle('is-active', on);
  renderInstances();
  if (document.querySelector('.workspace main')?.classList.contains('workload-mode')) updateWorkloadWorkspace();
}
function pinStorageKey() { return `incus-control.pins.${appState.currentServer || 'none'}`; }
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
  return unusual || (recovery ? recovery.score < 80 : false) || (confidence ? confidence.score < 75 : false);
}
function metricSignature(kind, inst) {
  if (kind === 'cpu') {
    const pct = appState.instanceCpuPct.get(inst.name);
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

export function renderInstances() {
  updateStatCards(appState.currentInstances);
  // Drop selections whose instance no longer exists (e.g. deleted elsewhere), so the
  // bulk-bar count stays accurate and bulk actions don't target a gone instance.
  for (const name of selectedInstances) if (!appState.currentInstances.some((i) => i.name === name)) selectedInstances.delete(name);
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
  document.querySelectorAll('[data-status-filter]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.statusFilter === statusFilter)));
  const pins = pinnedNames();
  const filtered = sortInstances(appState.currentInstances.filter((inst) => {
    const matchesStatus = statusFilter === 'all'
      || (statusFilter === 'running' && inst.status === 'Running')
      || (statusFilter === 'stopped' && inst.status === 'Stopped');
    const matchesCat = appState.categoryFilter === 'all' || inst.category === appState.categoryFilter;
    const matchesAttention = !appState.attentionOnly || needsAttention(inst);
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
    td.textContent = appState.currentInstances.length === 0 ? 'No instances on this server yet.' : 'No matching instances.';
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
    if (!seen.has(name)) { if (appState.openMenuFor === name) closeRowMenu(); tr.remove(); }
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
  applyWorkloadAttention(tr, inst);
}

function applyWorkloadAttention(tr, inst) {
  const attention = needsAttention(inst);
  tr.classList.toggle('needs-attention', attention);
  let badge = tr.querySelector('.workload-attention-badge');
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'workload-attention-badge';
    badge.textContent = 'Needs attention';
    tr.children[4].append(badge);
  }
  badge.classList.toggle('hidden', !attention);
}

export function applyStatusPill(pill, inst) {
  const pending = pendingInstanceActions.get(inst.name);
  if (pending) {
    pill.className = 'status-pill pending';
    pill.textContent = pendingLabel(pending);
    return;
  }
  pill.className = `status-pill ${inst.status === 'Running' ? 'running' : inst.status === 'Stopped' ? 'stopped' : ''}`;
  pill.textContent = inst.status;
}
function applyRecoveryShield(shield, inst) {
  const recovery = recoveryHealthByInstance.get(inst.name);
  const shieldState = !recovery ? 'unknown' : recovery.score >= 80 ? 'good' : recovery.score >= 55 ? 'warn' : 'risk';
  shield.className = `recovery-shield ${shieldState}`;
  shield.textContent = recovery ? `${recovery.state}${recovery.newest ? ` (${relativeRecoveryTime(recovery.newest)})` : ''}` : 'Not evaluated';
  shield.title = recovery ? `${recovery.state}. Open Recovery Center.` : 'Recovery health has not been checked yet.';
}
function applyConfidencePill(pill, inst) {
  const confidence = confidenceByInstance.get(inst.name);
  pill.className = `confidence-pill ${confidence ? confidenceClass(confidence.score) : 'unknown'}`;
  pill.textContent = confidence ? `${confidence.score}/100` : '—';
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

function workloadItems(cat = appState.categoryFilter) {
  return cat === 'all' ? appState.currentInstances : appState.currentInstances.filter((instance) => instance.category === cat);
}

function updateWorkloadWorkspace() {
  const meta = workloadMeta[appState.categoryFilter] || workloadMeta.all;
  const items = workloadItems();
  const running = items.filter((item) => item.status === 'Running').length;
  const stopped = items.filter((item) => item.status === 'Stopped').length;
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
  $('#workload-attention-card')?.classList.toggle('is-active', appState.attentionOnly && attention > 0);
  const title = $('#workload-recommendation-title');
  const text = $('#workload-recommendation-text');
  if (!items.length) {
    title.textContent = `No ${appState.categoryFilter === 'all' ? 'workloads' : meta.title.toLowerCase()} found`;
    text.textContent = `Launch a new ${appState.categoryFilter === 'vm' ? 'virtual machine' : appState.categoryFilter === 'oci' ? 'OCI workload' : 'container'} or choose another workload view.`;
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

function recommendationKey(rec) {
  return `${rec.workload || 'workload'}:${rec.category || rec.title || rec.text || 'recommendation'}`;
}

export function recommendationTarget(rec) {
  const category = String(rec.category || '').toLowerCase();
  if (category === 'recovery') return { tab: 'snapshots', label: 'Recovery workspace' };
  if (['resources', 'host'].includes(category)) return { tab: 'metrics', label: 'Metrics workspace' };
  if (category === 'maintenance') return { tab: 'logs', label: 'Logs workspace' };
  if (category === 'network') return { tab: 'overview', label: 'Networking details' };
  if (category === 'storage') return { tab: 'overview', label: 'Storage details' };
  return { tab: 'overview', label: 'Workload overview' };
}

export function renderRecommendationReview(rec) {
  const panel = $('#drawer-recommendation-review');
  if (!panel) return;
  if (!rec) { appState.activeRecommendation = null; panel.classList.add('hidden'); panel.removeAttribute('data-category'); return; }
  appState.activeRecommendation = rec;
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
  const instance = appState.currentInstances.find((item) => item.name === rec.workload);
  if (!instance) { toast('The affected workload is no longer available.', 'error'); return; }
  const target = recommendationTarget(rec);
  openInstanceDrawer(instance);
  renderRecommendationReview(rec);
  setDrawerTab(target.tab);
  const panel = $(`#drawer-panel-${target.tab}`);
  panel?.classList.add('recommendation-focus');
  setTimeout(() => panel?.classList.remove('recommendation-focus'), 1800);
}

export async function closeRecommendationReview(status) {
  if (!appState.activeRecommendation) return;
  const key = recommendationKey(appState.activeRecommendation);
  try {
    const state = await api('PUT', `/api/operations/recommendations/${encodeURIComponent(key)}`, { serverId: appState.currentServer, status });
    recommendationStates.set(key, state);
    if (status === 'dismissed') dismissedRecommendationKeys.add(key);
    if (status === 'resolved') resolvedRecommendationKeys.add(key);
    const message = status === 'resolved' ? 'Recommendation marked resolved and saved.' : 'Recommendation dismissed and saved.';
    appState.activeRecommendation = null;
    renderRecommendationReview(null);
    renderWorkloadCenterInsights();
    toast(message, 'success');
  } catch (err) { toast(err.message, 'error'); }
}

export function renderWorkloadCenterInsights() {
  const items = workloadItems();
  const names = new Set(items.map((item) => item.name));
  const recommendations = (appState.confidenceData.workloads || [])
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

export function showWorkloadCenter(cat = 'all') {
  appState.activeCenter = null;
  appState.categoryFilter = cat;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'recovery-mode', 'fleet-mode', 'cluster-mode', 'jarvis-mode');
  main.classList.add('workload-mode');
  [...main.children].forEach((el) => el.classList.toggle('hidden', el.id === 'topology-view' || el.id === 'operations-center' || el.id === 'dashboard-loading' || el.id === 'fleet-view' || el.id === 'cluster-view'));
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

export function setCategoryFilter(cat) {
  showWorkloadCenter(cat);
}

function instanceRow(inst) {
  const tr = document.createElement('tr');
  tr.dataset.instanceName = inst.name;
  // Handlers read the current instance by name — rows are updated in place on refresh,
  // so a closed-over snapshot would go stale (wrong status/IP when a menu/drawer opens).
  const current = () => appState.currentInstances.find((i) => i.name === inst.name) || inst;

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
  const typeBadge = document.createElement('span');
  typeBadge.className = `workload-type-badge type-${inst.category}`;
  typeBadge.textContent = inst.category === 'vm' ? 'VM' : inst.category === 'oci' ? 'OCI' : 'CT';
  typeBadge.title = inst.category === 'vm' ? 'Virtual Machine' : inst.category === 'oci' ? 'Docker OCI' : 'Container';
  typeTd.append(typeBadge);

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
  applyWorkloadAttention(tr, inst);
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
  const current = () => appState.currentInstances.find((i) => i.name === inst.name) || inst;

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
  const recoveryPill = document.createElement('button'); recoveryPill.type = 'button';
  applyRecoveryShield(recoveryPill, inst);
  recoveryPill.addEventListener('click', event => { event.stopPropagation(); openInstanceDrawer(current()); setDrawerTab('snapshots'); });
  pillsRow.append(statusPill, confidencePill, recoveryPill);
  if (needsAttention(inst)) {
    const attentionBadge = document.createElement('span'); attentionBadge.className = 'workload-attention-badge'; attentionBadge.textContent = 'Needs attention';
    pillsRow.append(attentionBadge);
  }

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
    empty.textContent = appState.currentInstances.length === 0 ? 'No instances on this server yet.' : 'No matching instances.';
    container.append(empty);
    return;
  }
  for (const inst of filtered) container.append(instanceCard(inst));
}

function cpuMetricEl(inst) {
  const wrap = document.createElement('div');
  const pct = appState.instanceCpuPct.get(inst.name);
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
  const total = appState.dashboardHealth && appState.dashboardHealth.memoryTotal;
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
