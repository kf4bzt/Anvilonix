import { appState } from './state.js';
import { $, api, storageGet, storageSet } from './core.js';
import { selectedInstances } from './state.js';
import { runBulk, updateBulkBar } from './bulk.js';
import { boot } from './dashboard.js';
import { openAlerts } from './alerts.js';
import { applyColumnsForView, currentColumnView, renderInstances, setAttentionFilter, setCategoryFilter } from './instances.js';
import { openInstanceDrawer } from './drawer.js';
import { dashboardPoller, stopAlertPolling } from './widgets.js';
import { openResources } from './resources.js';
import { restoreJarvisPanel } from './explain.js';

export function applySavedColumns() {
  applyColumnsForView(document.body.dataset.workload || 'dashboard');
}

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
export const centerMeta = {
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
export function setActiveNav(id) {
  const wasJarvis = document.getElementById('nav-jarvis')?.classList.contains('active');
  document.querySelectorAll('.side-nav .nav-item').forEach((el) => el.classList.toggle('active', el.id === id));
  if (wasJarvis && id !== 'nav-jarvis') restoreJarvisPanel();
}
export function showDashboard() {
  appState.activeCenter = null;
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
  appState.categoryFilter = 'all';
  applyColumnsForView('dashboard');
  dashboardPoller.poke();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

export function wireNav() {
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
    const match = appState.currentInstances.find((inst) => inst.name.toLowerCase() === query)
      || appState.currentInstances.find((inst) => inst.name.toLowerCase().includes(query));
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
  $('#attention-filter')?.addEventListener('click', () => setAttentionFilter(!appState.attentionOnly));
  $('#workload-attention-card')?.addEventListener('click', () => setAttentionFilter(!appState.attentionOnly));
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

  initializeNavigationGroups();
}
