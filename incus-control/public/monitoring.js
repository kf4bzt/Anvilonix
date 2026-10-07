/* ── helpers ─────────────────────────────────────── */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

async function api(method, path) {
  const res = await fetch(path, { method });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `${method} ${path} failed (${res.status})`);
  }
  return res.json();
}

function swapTab(name) {
  $$('.tab-panel').forEach(p => p.style.display = 'none');
  $('#tab-' + name).style.display = '';
  $$('.nav-item[data-tab]').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === name));
}
$$('.nav-item[data-tab]').forEach(btn => btn.addEventListener('click', () => swapTab(btn.dataset.tab)));

function fmtBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function statusBadge(status) {
  const cls = status === 'Running' ? 'badge-running' : 'badge-stopped';
  return `<span class="badge ${cls}">${status}</span>`;
}

function instanceRow(inst, columns) {
  const cells = columns === 'all'
    ? [inst.name, inst.type, statusBadge(inst.status), fmtBytes(inst.cpu), fmtBytes(inst.memory), fmtBytes(inst.disk)]
    : [inst.name, statusBadge(inst.status), fmtBytes(inst.cpu), fmtBytes(inst.memory), fmtBytes(inst.disk)];
  return `<tr>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
}

function renderTable(tbodyId, instances, columns) {
  $(tbodyId).innerHTML = instances.length
    ? instances.map(i => instanceRow(i, columns)).join('')
    : '';
  if (!instances.length) {
    const cols = columns === 'all' ? 6 : 5;
    $(tbodyId).innerHTML = `<tr><td colspan="${cols}" class="empty-state">No instances</td></tr>`;
  }
}

function pct(used, total) {
  if (!total) return 0;
  return Math.min(100, Math.round((used / total) * 100));
}

function fillBar(fillId, labelId, used, total, unit) {
  const p = pct(used, total);
  $(fillId).style.width = p + '%';
  $(labelId).textContent = unit === 'bytes'
    ? `${fmtBytes(used)} / ${fmtBytes(total)}`
    : `${used} / ${total} (${p}%)`;
}

/* ── data loading ────────────────────────────────── */
let currentServerId = null;

async function loadServers() {
  const select = $('#serverSelect');
  try {
    const servers = await api('GET', '/api/servers');
    if (!servers.length) {
      select.innerHTML = '<option value="">No servers configured</option>';
      return;
    }
    select.innerHTML = servers.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
    currentServerId = servers[0].id;
    select.value = currentServerId;
    await loadMonitoringData();
  } catch (err) {
    select.innerHTML = '<option value="">Failed to load servers</option>';
    console.error('Failed to load servers:', err);
  }
}

$('#serverSelect').addEventListener('change', async (e) => {
  currentServerId = e.target.value;
  if (currentServerId) await loadMonitoringData();
});

async function loadMonitoringData() {
  if (!currentServerId) return;
  try {
    const data = await api('GET', `/api/servers/${currentServerId}/monitoring`);
    renderOverview(data);
    renderContainers(data.instances);
    renderVMs(data.instances);
    $('#refreshedAt').textContent = 'Updated ' + new Date(data.timestamp).toLocaleTimeString();
  } catch (err) {
    console.error('Failed to load monitoring data:', err);
    $('#refreshedAt').textContent = 'Failed to load monitoring data';
  }
}

function renderOverview(data) {
  const s = data.stats;
  $('#st-total').textContent = s.totalInstances;
  $('#st-running').textContent = s.runningInstances;
  $('#st-vms').textContent = s.virtualMachines;
  $('#st-containers').textContent = s.containers;
  $('#st-networks').textContent = s.totalNetworks;

  fillBar('#fill-cpu', '#label-cpu', s.usedCpu, s.totalCpu, 'cores');
  fillBar('#fill-mem', '#label-mem', s.usedMemory, s.totalMemory, 'bytes');
  fillBar('#fill-disk', '#label-disk', s.usedDisk, s.totalDisk, 'bytes');

  renderTable('#all-table tbody', data.instances, 'all');
}

function renderContainers(instances) {
  const containers = instances.filter(i => i.type === 'container');
  $('#ctr-running').textContent = containers.filter(i => i.status === 'Running').length;
  $('#ctr-stopped').textContent = containers.filter(i => i.status !== 'Running').length;
  $('#ctr-total').textContent = containers.length;
  renderTable('#ctr-table tbody', containers, 'typed');
}

function renderVMs(instances) {
  const vms = instances.filter(i => i.type === 'virtual-machine');
  $('#vm-running').textContent = vms.filter(i => i.status === 'Running').length;
  $('#vm-stopped').textContent = vms.filter(i => i.status !== 'Running').length;
  $('#vm-total').textContent = vms.length;
  renderTable('#vm-table tbody', vms, 'typed');
}

/* ── init ────────────────────────────────────────── */
loadServers();
setInterval(() => { if (currentServerId) loadMonitoringData(); }, 30_000);
