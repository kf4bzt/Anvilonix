import { appState } from './state.js';
import { $, alertDialog, api, confirmDialog, escapeHtml, useBtn } from './core.js';
import { openCenter } from './fleet.js';
import { openResources } from './resources.js';

let forwardsCache = {};

export function wireForwards() {
  // Submenu navigation
  document.querySelectorAll('[data-gateway-tab="forwards"]').forEach(btn => {
    btn.addEventListener('click', () => {
      appState.activeCenter = 'forwards';
      openCenter('forwards');
    });
  });

  // Resources dialog tab
  $('#rtab-forwards')?.addEventListener('click', () => {
    appState.rtab = 'forwards';
    openResources('forwards');
  });
}

export async function openForwardsManager(networkName = null) {
  if (!appState.currentServer) { alertDialog('Select a server first.'); return; }
  $('#resources-dialog').showModal();
  $('#resources-status').textContent = 'Loading…';
  try {
    appState.resourcesData = await api('GET', `/api/servers/${appState.currentServer}/resources`);
    $('#resources-status').textContent = '';
    appState.rtab = 'forwards';
    setRtab();
    renderForwardsTab(networkName);
  } catch (e) { $('#resources-status').textContent = `Error: ${e.message}`; }
}

export function setRtab() {
  for (const t of ['networks', 'storage', 'profiles', 'forwards']) {
    $(`#rtab-${t}`)?.classList.toggle('active', appState.rtab === t);
  }
}

async function renderForwardsTab(networkName) {
  const networks = (appState.resourcesData.networks || []).filter(n => n.managed);
  if (!networks.length) {
    $('#resources-table thead').innerHTML = '<tr><th>No managed networks</th></tr>';
    $('#resources-table tbody').innerHTML = '<tr><td>No managed networks available for port forwards.</td></tr>';
    return;
  }

  // Build network selector
  const selectorHtml = `<div class="forwards-network-selector"><label>Network <select id="forwards-net-select">${networks.map(n => `<option value="${escapeHtml(n.name)}" ${n.name === networkName ? 'selected' : ''}>${escapeHtml(n.name)}</option>`).join('')}</select></label><button class="primary" id="forwards-create-btn">Create forward</button></div>`;

  let targetNet = networkName || networks[0].name;
  if (!networks.find(n => n.name === targetNet)) targetNet = networks[0].name;

  // Load forwards for target network
  if (!forwardsCache[targetNet]) {
    try { forwardsCache[targetNet] = await api('GET', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(targetNet)}/forwards`); }
    catch { forwardsCache[targetNet] = []; }
  }

  // One row per port rule; Incus groups rules under their listen address.
  const forwards = (forwardsCache[targetNet] || []).flatMap(f => (f.ports || []).map(p => ({ ...p, listenAddress: f.listenAddress, location: f.location })));

  $('#resources-table thead').innerHTML = `<tr>${selectorHtml}<th>Protocol</th><th>Listen</th><th>Target</th><th>Description</th><th class="admin-only"></th></tr>`;
  const tbody = $('#resources-table tbody');
  tbody.innerHTML = forwards.map(f => `<tr><td>${escapeHtml(targetNet)}</td><td>${f.protocol.toUpperCase()}</td><td>${escapeHtml(f.listenAddress)}:${f.listenPort}</td><td>${escapeHtml(f.targetAddress)}:${f.targetPort}</td><td>${escapeHtml(f.description || '—')}</td><td class="admin-only">${document.body.dataset.role === 'admin' ? `<button type="button" class="ghost compact danger" data-delete-forward="${escapeHtml(targetNet)}" data-address="${escapeHtml(f.listenAddress)}" data-location="${escapeHtml(f.location || '')}" data-port="${f.listenPort}" data-proto="${f.protocol}">Delete</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="center-empty">No forwards on this network.</td></tr>';

  // Network selector change
  $('#forwards-net-select').addEventListener('change', (e) => {
    renderForwardsTab(e.target.value);
  });

  // Create forward
  $('#forwards-create-btn')?.addEventListener('click', () => openForwardEditor('new', targetNet));

  // Delete forward
  tbody.querySelectorAll('[data-delete-forward]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const net = btn.dataset.deleteForward;
      const port = btn.dataset.port;
      const proto = btn.dataset.proto;
      const address = btn.dataset.address, location = btn.dataset.location;
      if (await confirmDialog(`Delete forward ${address} ${proto}/${port} on network ${net}?`)) {
        try {
          await api('DELETE', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(net)}/forwards/${encodeURIComponent(address)}/${proto}/${port}${location ? `?target=${encodeURIComponent(location)}` : ''}`);
          delete forwardsCache[net];
          renderForwardsTab(net);
        } catch (e) { alertDialog(e.message); }
      }
    });
  });
}

export async function openForwardEditor(mode, networkName, forward = null) {
  const schema = await api('GET', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(networkName)}/forward-schema`);
  const protocols = schema.protocols || ['tcp', 'udp'];

  $('#resources-dialog').close();
  const isEdit = mode === 'edit';
  $('#net-ed-title').textContent = isEdit ? `Edit forward on ${networkName}` : `New forward on ${networkName}`;
  $('#net-ed-name').value = isEdit ? `${forward.protocol}:${forward.listenPort}` : '';
  $('#net-ed-name').disabled = isEdit;

  // Build form
  const fieldsHtml = `
    <label>Protocol <select id="fwd-proto">${protocols.map(p => `<option value="${p}" ${isEdit && forward.protocol === p ? 'selected' : ''}>${p.toUpperCase()}</option>`).join('')}</select></label>
    <label>Listen Port <input id="fwd-listen-port" type="number" min="1" max="65535" value="${isEdit ? forward.listenPort : ''}" ${isEdit ? 'disabled' : ''} required /></label>
    <label>Listen Address <input id="fwd-listen-addr" type="text" value="${isEdit && forward.listenAddress ? forward.listenAddress : ''}" placeholder="e.g. 192.168.1.100 (an address Incus will listen on)" ${isEdit ? 'disabled' : ''} required /></label>
    <label>Target Address <input id="fwd-target-addr" type="text" value="${isEdit ? forward.targetAddress : ''}" placeholder="e.g. 10.0.0.5" required /></label>
    <label>Target Port <input id="fwd-target-port" type="number" min="1" max="65535" value="${isEdit ? forward.targetPort : ''}" required /></label>
    <label>Description <input id="fwd-desc" type="text" value="${isEdit ? forward.description : ''}" placeholder="optional" /></label>
  `;
  $('#net-ed-fields').innerHTML = fieldsHtml;
  $('#net-ed-error').textContent = '';
  $('#network-editor-dialog').showModal();

  // Save handler
  const saveBtn = $('#net-ed-save');
  const newSaveBtn = saveBtn.cloneNode(true);
  saveBtn.parentNode.replaceChild(newSaveBtn, saveBtn);
  newSaveBtn.onclick = async () => {
    const protocol = $('#fwd-proto').value;
    const listenPort = $('#fwd-listen-port').value;
    const listenAddress = $('#fwd-listen-addr').value;
    const targetAddress = $('#fwd-target-addr').value;
    const targetPort = $('#fwd-target-port').value;
    const description = $('#fwd-desc').value;

    if (!listenAddress || !listenPort || !targetAddress || !targetPort) {
      $('#net-ed-error').textContent = 'All fields required';
      return;
    }

    try {
      if (isEdit) {
        // Delete old, create new (Incus doesn't support forward update)
        await api('DELETE', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(networkName)}/forwards/${encodeURIComponent(forward.listenAddress)}/${forward.protocol}/${forward.listenPort}${forward.location ? `?target=${encodeURIComponent(forward.location)}` : ''}`);
      }
      const body = { listenAddress, protocol, listenPort: Number(listenPort), targetAddress, targetPort: Number(targetPort), description, ...(isEdit && forward.location ? { target: forward.location } : {}) };
      await api('POST', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(networkName)}/forwards`, body);
      $('#network-editor-dialog').close();
      delete forwardsCache[networkName];
      renderForwardsTab(networkName);
    } catch (e) { $('#net-ed-error').textContent = e.message; }
  };
}