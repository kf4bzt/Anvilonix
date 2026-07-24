const $ = (s) => document.querySelector(s);
const api = async (method, path, body) => {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `${res.status}`);
  return json;
};

let servers = [];
let currentServer = null;
let imagesTab = 'remote';
let imagesCache = { remote: [], local: [] };
let selectedImage = null; // { kind:'remote', alias, server, type } | { kind:'local', fingerprint, type }

async function boot() {
  try {
    const me = await api('GET', '/api/me');
    showApp(me);
  } catch {
    $('#login').classList.remove('hidden');
  }
}

async function showApp(me) {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  document.body.dataset.role = me.role;
  $('#whoami').textContent = `${me.username} (${me.role})`;
  await loadServers();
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
  const pick = [selectId, currentServer].find((id) => servers.some((s) => s.id === id)) || servers[0]?.id || null;
  currentServer = pick;
  if (pick) sel.value = pick;
  await loadInstances();
}

async function loadInstances() {
  const grids = { container: $('#tiles-container'), vm: $('#tiles-vm'), oci: $('#tiles-oci') };
  for (const g of Object.values(grids)) g.innerHTML = '';
  if (!currentServer) {
    $('#sections').classList.add('hidden');
    const isAdmin = document.body.dataset.role === 'admin';
    $('#empty').textContent = servers.length === 0
      ? (isAdmin ? 'No servers yet — click “+ Server” to add one.' : 'No servers registered. Ask an admin to add one.')
      : 'No server selected.';
    $('#empty').classList.remove('hidden');
    return;
  }
  let list = [];
  try { list = await api('GET', `/api/servers/${currentServer}/instances`); }
  catch (e) { $('#sections').classList.add('hidden'); $('#empty').textContent = `Error: ${e.message}`; $('#empty').classList.remove('hidden'); return; }
  $('#empty').classList.add('hidden');
  $('#sections').classList.remove('hidden');
  const byCat = { container: [], vm: [], oci: [] };
  for (const inst of list) (byCat[inst.category] || byCat.container).push(inst);
  for (const cat of ['container', 'vm', 'oci']) {
    const g = grids[cat];
    if (byCat[cat].length === 0) {
      const p = document.createElement('p'); p.className = 'section-empty'; p.textContent = 'No instances.'; g.append(p);
    } else {
      for (const inst of byCat[cat]) g.append(tile(inst));
    }
  }
}

function tile(inst) {
  const t = document.createElement('div');
  t.className = 'tile';
  const running = inst.status === 'Running';
  const fmtPorts = (ports) => (ports || []).map((p) => `${p.host}→${p.container}/${p.protocol}`).join(', ');
  const nm = document.createElement('div'); nm.className = 'tile-name'; nm.textContent = inst.name; t.append(nm);
  const field = (k, v, vClass) => {
    const d = document.createElement('div'); d.className = 'tile-field';
    const ks = document.createElement('span'); ks.className = 'k'; ks.textContent = k;
    const vs = document.createElement('span'); vs.className = 'v' + (vClass ? ' ' + vClass : ''); vs.textContent = v || '';
    d.append(ks, vs); return d;
  };
  t.append(
    field('Type', inst.type),
    field('Status', inst.status, `status-${inst.status}`),
    field('IPv4', inst.ipv4),
    field('Host', inst.host),
    field('Created', fmtDate(inst.createdAt)),
    field('Image', inst.image),
    field('Memory', inst.memory ? fmtBytes(inst.memory) : ''),
  );
  if (inst.ports && inst.ports.length) t.append(field('Ports', fmtPorts(inst.ports)));
  const actions = document.createElement('div'); actions.className = 'tile-actions op-only';
  const btn = (label, fn) => { const b = document.createElement('button'); b.className = 'act'; b.textContent = label; b.onclick = fn; actions.append(b); };
  btn(running ? 'Stop' : 'Start', () => act(inst.name, running ? 'stop' : 'start'));
  btn('Restart', () => act(inst.name, 'restart'));
  btn('Snapshots', () => openSnapshots(inst.name));
  if (inst.category === 'oci') btn('Ports', () => openPorts(inst.name));
  if (running) btn('Console', () => openConsole(inst.name));
  btn('Logs', () => openLogs(inst.name));
  btn('Config', () => openConfig(inst.name));
  btn('Delete', () => del(inst.name));
  t.append(actions);
  return t;
}

async function act(name, action) {
  try { await api('POST', `/api/servers/${currentServer}/instances/${name}/action`, { action }); await loadInstances(); }
  catch (e) { alert(e.message); }
}
async function del(name) {
  if (!confirm(`Delete instance "${name}"? If it's running it will be stopped first. This cannot be undone.`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/instances/${name}`); await loadInstances(); }
  catch (e) { alert(e.message); }
}

let consoleWs = null, term = null, fitAddon = null, consoleOpen = false;

async function openConsole(name) {
  if (consoleOpen) return; // guard reentrancy (double-click / second instance before the modal opens)
  consoleOpen = true;
  let ticket;
  try { ({ ticket } = await api('POST', `/api/servers/${currentServer}/instances/${name}/console`)); }
  catch (e) { consoleOpen = false; alert(e.message); return; }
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

let healthTimer = null;
async function openHealth() {
  if (!currentServer) { alert('Select a server first.'); return; }
  $('#health-dialog').showModal();
  await refreshHealth();
  // Only arm the poll if the dialog is still open — it may have been closed
  // (Escape/Close) during the await, in which case no 'close' event will clear a timer.
  if ($('#health-dialog').open) healthTimer = setInterval(refreshHealth, 5000);
}
async function refreshHealth() {
  let h;
  try { h = await api('GET', `/api/servers/${currentServer}/health`); }
  catch (e) { $('#health-status').textContent = `Error: ${e.message}`; return; }
  $('#health-status').textContent = '';
  const body = $('#health-body'); body.innerHTML = '';
  const cpu = document.createElement('div'); cpu.className = 'health-cpu'; cpu.textContent = `CPU: ${h.cpuThreads} threads`; body.append(cpu);
  body.append(barEl('Memory', h.memoryUsed, h.memoryTotal));
  for (const p of h.pools) body.append(barEl(`Storage · ${p.name} (${p.driver})`, p.used, p.total));
}
function closeHealth() { if (healthTimer) { clearInterval(healthTimer); healthTimer = null; } }

let resourcesData = { networks: [], pools: [], profiles: [] };
let rtab = 'networks';
async function openResources() {
  if (!currentServer) { alert('Select a server first.'); return; }
  rtab = 'networks'; setRtab();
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

let editorState = null; // { type, mode:'new'|'edit', name }
function openResourceEditor(type, mode, name, obj) {
  editorState = { type, mode, name };
  $('#reditor-title').textContent = `${mode === 'new' ? 'New' : 'Edit'} ${TYPE_LABEL[type]}`;
  $('#reditor-json').value = JSON.stringify(obj, null, 2);
  $('#reditor-error').textContent = '';
  $('#resource-editor-dialog').showModal();
}
function newResource() { const type = typeForTab(rtab); openResourceEditor(type, 'new', null, RESOURCE_TEMPLATES[type]); }
async function editResource(type, name) {
  let obj;
  try { obj = await api('GET', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`); }
  catch (e) { alert(e.message); return; }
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
  if (!confirm(`Delete ${TYPE_LABEL[type]} "${name}"? This cannot be undone.`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`); await reloadResources(); }
  catch (e) { alert(e.message); }
}
async function reloadResources() {
  try { resourcesData = await api('GET', `/api/servers/${currentServer}/resources`); }
  catch (e) { $('#resources-status').textContent = e.message; }
  renderResources();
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

async function openSnapshots(name) {
  $('#snap-title').textContent = `Snapshots — ${name}`;
  $('#snap-error').textContent = '';
  $('#snap-name').value = '';
  $('#snapshots-dialog').dataset.instance = name;
  $('#snapshots-dialog').showModal();
  await loadSnapshots();
}

async function loadSnapshots() {
  const name = $('#snapshots-dialog').dataset.instance;
  const tbody = $('#snap-table tbody');
  tbody.innerHTML = '';
  let data;
  try { data = await api('GET', `/api/servers/${currentServer}/instances/${name}/snapshots`); }
  catch (e) { $('#snap-error').textContent = e.message; return; }
  for (const s of data.snapshots) {
    const tr = document.createElement('tr');
    tr.append(cell(s.name), cell(fmtDate(s.createdAt)), cell(s.stateful ? 'yes' : ''), cell(s.expiresAt ? fmtDate(s.expiresAt) : ''));
    const act = document.createElement('td');
    act.className = 'op-only';
    act.append(useBtn('Restore', () => restoreSnap(name, s.name)));
    act.append(useBtn('Delete', () => deleteSnap(name, s.name)));
    tr.append(act);
    tbody.append(tr);
  }
  $('#sch-schedule').value = data.schedule.schedule || '';
  $('#sch-expiry').value = data.schedule.expiry || '';
  $('#sch-pattern').value = data.schedule.pattern || '';
}

async function restoreSnap(name, snap) {
  if (!confirm(`Restore "${name}" to snapshot "${snap}"? The instance's current state will be lost.`)) return;
  try { await api('POST', `/api/servers/${currentServer}/instances/${name}/snapshots/${encodeURIComponent(snap)}/restore`); await loadSnapshots(); }
  catch (e) { alert(e.message); }
}

async function deleteSnap(name, snap) {
  if (!confirm(`Delete snapshot "${snap}"?`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/instances/${name}/snapshots/${encodeURIComponent(snap)}`); await loadSnapshots(); }
  catch (e) { alert(e.message); }
}

async function openImages() {
  if (!currentServer) { alert('Select a server first.'); return; }
  imagesTab = 'remote';
  setTab();
  $('#images-dialog').showModal();
  await loadImages();
}

function setTab() {
  $('#tab-remote').classList.toggle('active', imagesTab === 'remote');
  $('#tab-local').classList.toggle('active', imagesTab === 'local');
}

async function loadImages() {
  const tab = imagesTab; // capture: a later tab switch must not store results under the wrong slot
  const status = $('#images-status');
  status.textContent = 'Loading…';
  try {
    const data = await api('GET', `/api/servers/${currentServer}/images/${tab}`);
    if (tab !== imagesTab) return; // superseded by a newer tab switch
    imagesCache[tab] = data;
    status.textContent = `${data.length} images`;
  } catch (e) {
    if (tab !== imagesTab) return;
    status.textContent = `Error: ${e.message}`; imagesCache[tab] = [];
  }
  renderImages();
}

function renderImages() {
  const q = $('#img-search').value.trim().toLowerCase();
  const typeFilter = $('#img-type-filter').value;
  const thead = $('#images-table thead');
  const tbody = $('#images-table tbody');
  tbody.innerHTML = '';
  const rows = imagesCache[imagesTab].filter((i) => {
    const hay = `${i.alias} ${i.os} ${i.release} ${i.variant || ''}`.toLowerCase();
    if (q && !hay.includes(q)) return false;
    if (!typeFilter) return true;
    if (imagesTab === 'remote') return typeFilter === 'container' ? i.container : i.vm;
    return typeFilter === 'container' ? i.type === 'container' : i.type === 'virtual-machine';
  });
  if (imagesTab === 'remote') {
    thead.innerHTML = '<tr><th>Alias</th><th>OS</th><th>Release</th><th>Variant</th><th>Types</th><th></th></tr>';
    for (const i of rows) tbody.append(remoteRow(i, typeFilter));
  } else {
    thead.innerHTML = '<tr><th>Alias</th><th>OS</th><th>Release</th><th>Type</th><th></th></tr>';
    for (const i of rows) tbody.append(localRow(i));
  }
}

function cell(text) { const td = document.createElement('td'); td.textContent = text || ''; return td; }
function useBtn(label, fn) { const b = document.createElement('button'); b.className = 'act'; b.textContent = label; b.onclick = fn; return b; }

function remoteRow(i, typeFilter) {
  const tr = document.createElement('tr');
  tr.append(cell(i.alias), cell(i.os), cell(i.release), cell(i.variant));
  // With a type filter active, show only that type's badge + Use button.
  const showC = !typeFilter || typeFilter === 'container';
  const showV = !typeFilter || typeFilter === 'vm';
  const types = document.createElement('td');
  let badges = '';
  if (showC) badges += `<span class="badge ${i.container ? 'on' : ''}">Container</span>`;
  if (showV) badges += `<span class="badge ${i.vm ? 'on' : ''}">VM</span>`;
  types.innerHTML = badges;
  tr.append(types);
  const act = document.createElement('td');
  if (showC && i.container) act.append(useBtn('Use · Container', () => pickRemote(i.alias, 'container')));
  if (showV && i.vm) act.append(useBtn('Use · VM', () => pickRemote(i.alias, 'virtual-machine')));
  tr.append(act);
  return tr;
}

function localRow(i) {
  const tr = document.createElement('tr');
  tr.append(cell(i.alias), cell(i.os), cell(i.release), cell(i.type));
  const act = document.createElement('td');
  act.append(useBtn('Use', () => pickLocal(i.fingerprint, i.type)));
  tr.append(act);
  return tr;
}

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

function applySourceMode() {
  const oci = $('#c-source').value === 'oci';
  $('#c-registry-row').classList.toggle('hidden', !oci);
  $('#c-ports-section').classList.toggle('hidden', !oci);
  if (!oci) $('#c-ports').replaceChildren(); // don't submit hidden rows
  $('#c-image').placeholder = oci ? 'e.g. nginx or nginx:alpine' : 'e.g. debian/12';
  const type = $('#c-type');
  if (oci) { type.value = 'container'; type.disabled = true; } else { type.disabled = false; }
}

function pickRemote(alias, type) {
  selectedImage = { kind: 'remote' }; // alias is read live from #c-image at submit (editable)
  $('#c-image').value = alias;
  $('#c-type').value = type;
  $('#images-dialog').close();
  $('#create-error').textContent = '';
  $('#c-source').value = 'linux';
  applySourceMode();
  populateCreateOptions();
  $('#create-dialog').showModal();
}

function pickLocal(fingerprint, type) {
  selectedImage = { kind: 'local', fingerprint, type };
  $('#c-image').value = `(local) ${fingerprint.slice(0, 12)}`;
  $('#c-type').value = type;
  $('#images-dialog').close();
  $('#create-error').textContent = '';
  $('#c-source').value = 'linux';
  applySourceMode();
  populateCreateOptions();
  $('#create-dialog').showModal();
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
  catch (e) { alert(e.message); }
  await loadUsers(); // reflect truth (snaps select back on failure)
}

async function resetUserPassword(id, username) {
  const pw = prompt(`New password for "${username}":`);
  if (!pw) return;
  try { await api('PUT', `/api/users/${id}`, { password: pw }); alert('Password reset.'); }
  catch (e) { alert(e.message); }
}

async function deleteUser(id, username) {
  if (!confirm(`Delete user "${username}"? This cannot be undone.`)) return;
  try { await api('DELETE', `/api/users/${id}`); await loadUsers(); }
  catch (e) { alert(e.message); }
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
    await loadInstances();
  } catch (err) { $('#ports-error').textContent = err.message; }
}

async function removePort(key) {
  if (!confirm(`Remove port mapping "${key}"?`)) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(portsInstance)}/ports/${encodeURIComponent(key)}`);
    await loadPorts();
    await loadInstances();
  } catch (e) { alert(e.message); }
}

// --- Logs viewer (operator) ----------------------------------------------
let logsInstance = null;
let logsAccum = ''; // Incus drains the console ring buffer on each read, so we accumulate reads for the console source
let logsWs = null;
let followConnecting = false;
const cleanLog = (s) => String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n');

async function openLogs(name) {
  logsInstance = name;
  logsAccum = '';
  $('#logs-title').textContent = `Logs — ${name}`;
  $('#logs-content').textContent = 'Loading…';
  $('#logs-dialog').showModal();
  const sel = $('#logs-source');
  sel.replaceChildren();
  let sources = ['console'];
  try {
    const r = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/logs`);
    if (Array.isArray(r.sources) && r.sources.length) sources = r.sources;
  } catch { /* fall back to console */ }
  for (const s of sources) { const o = document.createElement('option'); o.value = s; o.textContent = s; sel.append(o); }
  sel.value = 'console';
  await loadLogs();
}

// Switching source starts a fresh view (console accumulation resets).
function changeLogSource() { stopFollow(); logsAccum = ''; return loadLogs(); }

async function loadLogs() {
  const source = $('#logs-source').value || 'console';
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
  catch (e) { followConnecting = false; alert(e.message); return; }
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
    await loadConfig(); await loadInstances();
  } catch (e) { $('#cfg-prof-error').textContent = e.message; }
}

async function addNic(e) {
  e.preventDefault();
  const body = { network: $('#cfg-nic-net').value, name: $('#cfg-nic-name').value.trim() || undefined };
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/nics`, body);
    $('#cfg-nic-name').value = ''; $('#cfg-nic-error').textContent = '';
    await loadConfig(); await loadInstances();
  } catch (e2) { $('#cfg-nic-error').textContent = e2.message; }
}

async function removeNic(key) {
  if (!confirm(`Remove interface "${key}"?`)) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/nics/${encodeURIComponent(key)}`);
    await loadConfig(); await loadInstances();
  } catch (e) { alert(e.message); }
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/login', { username: $('#login-user').value, password: $('#login-pass').value });
    await boot();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('POST', '/logout'); location.reload(); });
$('#server-select').addEventListener('change', (e) => { currentServer = e.target.value; loadInstances(); });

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
  if (!confirm(`Remove server "${name}" from the registry? (Instances on it are not affected.)`)) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}`);
    currentServer = null;
    await loadServers();
  } catch (e) { alert(e.message); }
});

$('#new-instance').addEventListener('click', () => {
  selectedImage = null;
  $('#c-source').value = 'linux';
  $('#c-image').value = 'debian/12';
  applySourceMode();
  populateCreateOptions();
  $('#create-dialog').showModal();
});
$('#c-source').addEventListener('change', () => {
  if ($('#c-source').value === 'oci') selectedImage = null;
  applySourceMode();
});
$('#c-add-port').addEventListener('click', () => $('#c-ports').append(portRow()));
$('#c-cancel').addEventListener('click', () => { selectedImage = null; $('#create-dialog').close(); });
async function populateCreateOptions() {
  const profBox = $('#c-profiles'); const netSel = $('#c-network');
  profBox.replaceChildren(); netSel.replaceChildren();
  const blank = document.createElement('option'); blank.value = ''; blank.textContent = '(from profile)'; netSel.append(blank);
  let res;
  try { res = await api('GET', `/api/servers/${currentServer}/resources`); } catch { return; }
  for (const p of (res.profiles || [])) {
    const label = document.createElement('label'); label.className = 'c-prof';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = p.name; if (p.name === 'default') cb.checked = true;
    label.append(cb, document.createTextNode(' ' + p.name)); profBox.append(label);
  }
  for (const n of (res.networks || [])) {
    if (!(n.managed || n.type === 'bridge')) continue;
    const o = document.createElement('option'); o.value = n.name; o.textContent = n.name; netSel.append(o);
  }
}
$('#create-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') { selectedImage = null; return; }
  e.preventDefault();
  const body = {
    name: $('#c-name').value.trim(),
    type: $('#c-type').value,
    cpu: $('#c-cpu').value.trim() || undefined,
    memory: $('#c-mem').value.trim() || undefined,
    disk: $('#c-disk').value.trim() || undefined,
  };
  if (selectedImage && selectedImage.kind === 'local') {
    body.imageFingerprint = selectedImage.fingerprint;
  } else if ($('#c-source').value === 'oci') {
    body.protocol = 'oci';
    body.image = $('#c-image').value.trim();
    body.imageServer = $('#c-registry').value.trim() || undefined;
    body.type = 'container';
    body.ports = collectPorts();
  } else {
    body.image = $('#c-image').value.trim();
  }
  const profiles = [...document.querySelectorAll('#c-profiles input:checked')].map((c) => c.value);
  if (profiles.length) body.profiles = profiles;
  if ($('#c-network').value) body.network = $('#c-network').value;
  try {
    await api('POST', `/api/servers/${currentServer}/instances`, body);
    $('#create-dialog').close();
    selectedImage = null;
    await loadInstances();
  } catch (err) { $('#create-error').textContent = err.message; }
});

$('#browse-images').addEventListener('click', openImages);
$('#images-close').addEventListener('click', () => $('#images-dialog').close());
$('#tab-remote').addEventListener('click', () => { imagesTab = 'remote'; setTab(); loadImages(); });
$('#tab-local').addEventListener('click', () => { imagesTab = 'local'; setTab(); loadImages(); });
$('#img-search').addEventListener('input', renderImages);
$('#img-type-filter').addEventListener('change', renderImages);

$('#console-close').addEventListener('click', () => $('#console-dialog').close());
$('#console-dialog').addEventListener('close', closeConsole); // covers Close button + Escape key
$('#logs-close').addEventListener('click', () => $('#logs-dialog').close());
$('#logs-refresh').addEventListener('click', loadLogs);
$('#logs-source').addEventListener('change', changeLogSource);
$('#logs-follow-btn').addEventListener('click', toggleFollow);
$('#logs-dialog').addEventListener('close', stopFollow); // Close button + Escape tear down the socket

$('#config-close').addEventListener('click', () => $('#config-dialog').close());
$('#cfg-save-profiles').addEventListener('click', saveProfiles);
$('#cfg-nic-add').addEventListener('submit', addNic);

$('#health-btn').addEventListener('click', openHealth);
$('#health-close').addEventListener('click', () => $('#health-dialog').close());
$('#health-dialog').addEventListener('close', closeHealth);
$('#resources-btn').addEventListener('click', openResources);
$('#resources-close').addEventListener('click', () => $('#resources-dialog').close());
$('#rtab-networks').addEventListener('click', () => { rtab = 'networks'; setRtab(); renderResources(); });
$('#rtab-storage').addEventListener('click', () => { rtab = 'storage'; setRtab(); renderResources(); });
$('#rtab-profiles').addEventListener('click', () => { rtab = 'profiles'; setRtab(); renderResources(); });
$('#resources-new').addEventListener('click', newResource);
$('#reditor-cancel').addEventListener('click', () => $('#resource-editor-dialog').close());
$('#reditor-save').addEventListener('click', saveResource);

$('#users-btn').addEventListener('click', openUsers);
$('#users-close').addEventListener('click', () => $('#users-dialog').close());
$('#new-user-form').addEventListener('submit', createUser);

$('#snap-close').addEventListener('click', () => $('#snapshots-dialog').close());
$('#ports-close').addEventListener('click', () => $('#ports-dialog').close());
$('#ports-add').addEventListener('submit', addPort);
$('#snap-create').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#snapshots-dialog').dataset.instance;
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${name}/snapshots`, { name: $('#snap-name').value.trim() });
    $('#snap-name').value = '';
    await loadSnapshots();
  } catch (err) { $('#snap-error').textContent = err.message; }
});
$('#sch-save').addEventListener('click', async () => {
  const name = $('#snapshots-dialog').dataset.instance;
  try {
    await api('PUT', `/api/servers/${currentServer}/instances/${name}/snapshot-schedule`, {
      schedule: $('#sch-schedule').value.trim(), expiry: $('#sch-expiry').value.trim(), pattern: $('#sch-pattern').value.trim(),
    });
    $('#sch-status').textContent = 'Saved.';
    setTimeout(() => { $('#sch-status').textContent = ''; }, 2000);
  } catch (e) { $('#sch-status').textContent = e.message; }
});

boot();
