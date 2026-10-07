import { createImagePicker } from '../createImagePicker.js';
import { appState } from './state.js';
import { $, alertDialog, api, confirmDialog, promptDialog } from './core.js';
import { dashboardPoller } from './widgets.js';
import { applySuggestedCreateName, updateCreateReview } from './centers.js';

// --- OCI port mappings (create dialog) -----------------------------------
export function portRow() {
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

export function collectPorts() {
  const rows = [];
  for (const row of document.querySelectorAll('#c-ports .port-row')) {
    const host = row.querySelector('.port-host').value.trim();
    const container = row.querySelector('.port-container').value.trim();
    if (host === '' && container === '') continue; // skip empty rows
    rows.push({ host, container, protocol: row.querySelector('.port-proto').value });
  }
  return rows;
}

export const createImageSelector = createImagePicker({
  document,
  load: server => api('GET', `/api/servers/${server}/images/remote`),
  context: () => ({ server: appState.currentServer, type: $('#c-type').value, oci: $('#c-source').value === 'oci', local: appState.selectedImage?.kind === 'local', alias: $('#c-image').value }),
  onSelect: () => {
    if (appState.selectedImage?.kind === 'remote') appState.selectedImage = null;
    $('#create-source-card').classList.add('hidden');
    updateCreateReview();
    applySuggestedCreateName();
  },
});

export function applySourceMode() {
  const oci = $('#c-source').value === 'oci';
  $('#c-registry-row').classList.toggle('hidden', !oci);
  $('#c-ports-section').classList.toggle('hidden', !oci);
  if (!oci) $('#c-ports').replaceChildren(); // don't submit hidden rows
  $('#c-image').placeholder = oci ? 'e.g. nginx or nginx:alpine' : 'e.g. debian/12';
  const type = $('#c-type');
  if (oci) { type.value = 'container'; type.disabled = true; } else { type.disabled = appState.selectedImage?.kind === 'local'; }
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

export async function openUsers() {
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

export async function createUser(e) {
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

export async function openPorts(name) {
  appState.portsInstance = name;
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
  try { ports = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.portsInstance)}/ports`); }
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

export async function addPort(e) {
  e.preventDefault();
  const body = { host: $('#pm-host').value.trim(), container: $('#pm-container').value.trim(), protocol: $('#pm-proto').value };
  try {
    await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.portsInstance)}/ports`, body);
    $('#pm-host').value = ''; $('#pm-container').value = ''; $('#pm-proto').value = 'tcp'; $('#ports-error').textContent = '';
    await loadPorts();
    await dashboardPoller.poke({ force: true });
  } catch (err) { $('#ports-error').textContent = err.message; }
}

async function removePort(key) {
  if (!(await confirmDialog(`Remove port mapping "${key}"?`))) return;
  try {
    await api('DELETE', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.portsInstance)}/ports/${encodeURIComponent(key)}`);
    await loadPorts();
    await dashboardPoller.poke({ force: true });
  } catch (e) { await alertDialog(e.message); }
}
