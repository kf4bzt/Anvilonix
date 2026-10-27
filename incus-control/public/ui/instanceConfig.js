import { appState } from './state.js';
import { $, alertDialog, api, confirmDialog } from './core.js';
import { toast } from './feedback.js';
import { dashboardPoller } from './widgets.js';
import { openPorts } from './workloadPorts.js';

export async function openConfig(name) {
  appState.configInstance = name;
  $('#config-title').textContent = `Config — ${name}`;
  $('#cfg-prof-error').textContent = ''; $('#cfg-nic-error').textContent = '';
  $('#config-dialog').showModal();
  // Populate resource limits + advanced config from the live instance.
  // A failed load must not leave a blank dialog that could be saved over live config.
  $('#cfg-config-error').textContent = '';
  $('#cfg-restart-note').hidden = true;
  let inst;
  try {
    inst = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(name)}`);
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
    api('GET', `/api/servers/${appState.currentServer}/resources`).catch(() => ({ profiles: [], networks: [] })),
    api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.configInstance)}/net-config`).catch((e) => { $('#cfg-prof-error').textContent = e.message; return { profiles: [], nics: [] }; }),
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

export async function saveProfiles() {
  const profiles = [...document.querySelectorAll('#cfg-profiles input:checked')].map((c) => c.value);
  try {
    await api('PUT', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.configInstance)}/profiles`, { profiles });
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
export function addConfigRow(key = '', value = '') {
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
export async function saveConfig() {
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
    const res = await api('PUT', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.configInstance)}/config`, body);
    // Root disk quota is a device field, not an instance config key, so it goes through its
    // own endpoint (same reason storage-pool per-member size is a separate PUT) — but it's
    // saved in the same click since it's shown right next to CPU/Memory in this dialog.
    await api('PUT', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.configInstance)}/disk`, { size: $('#cfg-disk').value.trim() });
    toast('Configuration saved.', 'success');
    const note = $('#cfg-restart-note');
    if (res && res.restartRequired) {
      note.textContent = `Saved. Restart ${appState.configInstance} for the new limits to take full effect.`;
      note.hidden = false;
    } else note.hidden = true;
    await dashboardPoller.poke({ force: true });
  } catch (e) { err.textContent = e.message; }
}

export async function addNic(e) {
  e.preventDefault();
  const body = { network: $('#cfg-nic-net').value, name: $('#cfg-nic-name').value.trim() || undefined };
  try {
    await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.configInstance)}/nics`, body);
    $('#cfg-nic-name').value = ''; $('#cfg-nic-error').textContent = '';
    await loadConfig(); await dashboardPoller.poke({ force: true });
  } catch (e2) { $('#cfg-nic-error').textContent = e2.message; }
}

async function removeNic(key) {
  if (!(await confirmDialog(`Remove interface "${key}"?`))) return;
  try {
    await api('DELETE', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.configInstance)}/nics/${encodeURIComponent(key)}`);
    await loadConfig(); await dashboardPoller.poke({ force: true });
  } catch (e) { await alertDialog(e.message); }
}
