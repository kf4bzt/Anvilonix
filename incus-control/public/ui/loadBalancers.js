import { appState } from './state.js';
import { $, $$, alertDialog, api, confirmDialog, escapeHtml, fmtDate, useBtn } from './core.js';
import { openCenter } from './fleet.js';
import { LOAD_BALANCER_TEMPLATES, getTemplate } from '../lib/loadBalancerTemplates.js';

let lbCache = null;

export function wireLoadBalancers() {
  // Submenu navigation
  document.querySelectorAll('[data-gateway-tab="loadbalancers"]').forEach(btn => {
    btn.addEventListener('click', () => {
      appState.activeCenter = 'loadbalancers';
      openCenter('loadbalancers');
    });
  });

  // Center create button
  document.addEventListener('click', (e) => {
    if (e.target.id === 'center-create-lb') openLBEditor('new');
  });
  document.addEventListener('click', (e) => {
    if (e.target.id === 'center-refresh-lbs') { loadLoadBalancers(); renderLoadBalancers(); }
  });

  // LB manager dialog
  $('#lb-manager-create')?.addEventListener('click', () => openLBEditor('new'));
  $('#lb-manager-close')?.addEventListener('click', () => $('#lb-manager-dialog').close());
  $('#lb-editor-close')?.addEventListener('click', () => $('#lb-editor-dialog').close());
  $('#lb-editor-cancel')?.addEventListener('click', () => $('#lb-editor-dialog').close());
  $('#lb-backends-close')?.addEventListener('click', () => $('#lb-backends-dialog').close());
}

export async function openLoadBalancerManager() {
  if (!appState.currentServer) { alertDialog('Select a server first.'); return; }
  await loadLoadBalancers();
  renderLoadBalancers();
  $('#lb-manager-dialog').showModal();
}

async function loadLoadBalancers() {
  lbCache = await api('GET', `/api/servers/${appState.currentServer}/loadbalancers`);
  // Enrich with instance status
  for (const lb of lbCache) {
    try {
      const inst = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(lb.name)}`);
      lb.instanceStatus = inst.status;
    } catch { lb.instanceStatus = 'Unknown'; }
    lb.template = getTemplate(lb.templateId);
  }
}

function renderLoadBalancers() {
  const isAdmin = document.body.dataset.role === 'admin';
  const tbody = $('#lb-manager-table tbody');
  tbody.innerHTML = (lbCache || []).map(lb => {
    const statusClass = lb.instanceStatus === 'Running' ? 'status-running' : lb.instanceStatus === 'Stopped' ? 'status-stopped' : 'status-unknown';
    const template = lb.template;
    return `<tr>
      <td><strong>${escapeHtml(lb.name)}</strong></td>
      <td>${template?.icon || '⚙️'} ${escapeHtml(template?.name || lb.templateId)}</td>
      <td><span class="status-pill ${statusClass}">${escapeHtml(lb.instanceStatus)}</span></td>
      <td>${escapeHtml(lb.network)}</td>
      <td>${lb.backends?.length || 0}</td>
      <td>${lb.ports?.length || 0}</td>
      <td>${lb.ip || 'DHCP'}</td>
      <td>${fmtDate(lb.createdAt)}</td>
      <td class="admin-only">${isAdmin ? `
        <button type="button" class="ghost compact" data-lb-edit="${escapeHtml(lb.name)}">Edit</button>
        <button type="button" class="ghost compact" data-lb-backends="${escapeHtml(lb.name)}">Backends</button>
        <button type="button" class="ghost compact ${lb.instanceStatus === 'Running' ? '' : 'primary'}" data-lb-${lb.instanceStatus === 'Running' ? 'stop' : 'start'}=\"${escapeHtml(lb.name)}\">${lb.instanceStatus === 'Running' ? 'Stop' : 'Start'}</button>
        <button type="button" class="ghost compact danger" data-lb-delete="${escapeHtml(lb.name)}">Delete</button>
      ` : ''}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="9" class="center-empty">No load balancers deployed.</td></tr>';

  // Event handlers
  tbody.querySelectorAll('[data-lb-edit]').forEach(btn => btn.addEventListener('click', () => openLBEditor('edit', btn.dataset.lbEdit)));
  tbody.querySelectorAll('[data-lb-backends]').forEach(btn => btn.addEventListener('click', () => openLBBackends(btn.dataset.lbBackends)));
  tbody.querySelectorAll('[data-lb-start]').forEach(btn => btn.addEventListener('click', () => lbAction(btn.dataset.lbStart, 'start')));
  tbody.querySelectorAll('[data-lb-stop]').forEach(btn => btn.addEventListener('click', () => lbAction(btn.dataset.lbStop, 'stop')));
  tbody.querySelectorAll('[data-lb-delete]').forEach(btn => btn.addEventListener('click', () => deleteLB(btn.dataset.lbDelete)));
}

async function lbAction(name, action) {
  try {
    await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(name)}/action`, { action });
    await loadLoadBalancers();
    renderLoadBalancers();
  } catch (e) { alertDialog(e.message); }
}

async function deleteLB(name) {
  if (!(await confirmDialog(`Delete load balancer "${name}"? This will stop and remove the instance.`))) return;
  try {
    await api('DELETE', `/api/servers/${appState.currentServer}/loadbalancers/${encodeURIComponent(name)}`);
    await loadLoadBalancers();
    renderLoadBalancers();
  } catch (e) { alertDialog(e.message); }
}

export async function openLBEditor(mode, name = null) {
  const templates = LOAD_BALANCER_TEMPLATES;
  let existing = null;
  if (mode === 'edit') existing = lbCache.find(lb => lb.name === name);

  // Preserve template selection if dialog is already open (template change)
  const currentTemplateSelect = document.getElementById('lb-template');
  let template;
  if (currentTemplateSelect && currentTemplateSelect.value) {
    template = getTemplate(currentTemplateSelect.value) || (existing?.templateId ? getTemplate(existing.templateId) : templates[0]);
  } else {
    template = existing?.templateId ? getTemplate(existing.templateId) : templates[0];
  }

  $('#lb-editor-title').textContent = mode === 'edit' ? `Edit Load Balancer: ${name}` : 'Deploy Load Balancer';
  $('#lb-editor-error').textContent = '';

  // Template selector
  const templateHtml = `<label>Template <select id="lb-template">${templates.map(t => `<option value="${t.id}" ${template.id === t.id ? 'selected' : ''}>${t.icon} ${t.name}</option>`).join('')}</select></label>`;

  // Basic fields
  const basicFields = `
    <label>Name <input id="lb-name" value="${existing?.name || ''}" ${mode === 'edit' ? 'disabled' : ''} required /></label>
    ${templateHtml}
    <label>Network <select id="lb-network" required>${(appState.resourcesData.networks || []).map(n => `<option value="${escapeHtml(n.name)}" ${existing?.network === n.name ? 'selected' : ''}>${escapeHtml(n.name)}</option>`).join('')}</select></label>
    <label>Static IP (optional) <input id="lb-ip" type="text" value="${existing?.ip || ''}" placeholder="e.g. 10.0.0.100" /></label>
  `;

  // Ports (from template + custom)
  const templatePorts = template?.defaultPorts || [];
  const ports = existing?.ports || templatePorts;
  const portsHtml = ports.map((p, i) => `
    <div class="lb-port-row snap-row" data-idx="${i}">
      <input type="number" class="lb-p-host" min="1" max="65535" value="${p.hostPort}" placeholder="Host" />
      <input type="number" class="lb-p-container" min="1" max="65535" value="${p.containerPort}" placeholder="Container" />
      <select class="lb-p-proto">${['tcp', 'udp'].map(proto => `<option value="${proto}" ${p.protocol === proto ? 'selected' : ''}>${proto.toUpperCase()}</option>`).join('')}</select>
      <input type="text" class="lb-p-desc" value="${p.description || ''}" placeholder="Description" />
      <button type="button" class="ghost compact lb-port-del" data-idx="${i}">✕</button>
    </div>
  `).join('');

  // Backends
  const backends = existing?.backends || [];
  const backendsHtml = backends.map((b, i) => `
    <div class="lb-backend-row" data-idx="${i}">
      <div class="snap-row"><strong>${escapeHtml(b.name)}</strong><button type="button" class="ghost compact lb-backend-del" data-idx="${i}">Remove</button></div>
      <div class="snap-row">
        <label>Targets (comma-separated) <input class="lb-b-targets" value="${(b.targets || []).join(', ')}" placeholder="web-01, web-02" /></label>
        <label>Port <input class="lb-b-port" type="number" min="1" max="65535" value="${b.port || 80}" /></label>
        <label>Health Check <input class="lb-b-health" type="text" value="${b.healthCheck || ''}" placeholder="/health" /></label>
      </div>
    </div>
  `).join('');

  // Env vars
  const envVars = existing?.envVars || template?.envVars || [];
  const envHtml = envVars.map((e, i) => `
    <div class="snap-row">
      <input class="lb-env-key" value="${e.key}" placeholder="KEY" />
      <input class="lb-env-val" value="${e.value}" placeholder="VALUE" />
      <input class="lb-env-desc" value="${e.description || ''}" placeholder="Description" />
      <button type="button" class="ghost compact lb-env-del" data-idx="${i}">✕</button>
    </div>
  `).join('');

  // Volumes
  const volumes = existing?.volumes || template?.volumes || [];
  const volHtml = volumes.map((v, i) => `
    <div class="snap-row">
      <input class="lb-vol-host" value="${v.hostPath}" placeholder="Host path" />
      <input class="lb-vol-container" value="${v.containerPath}" placeholder="Container path" />
      <input class="lb-vol-desc" value="${v.description || ''}" placeholder="Description" />
      <button type="button" class="ghost compact lb-vol-del" data-idx="${i}">✕</button>
    </div>
  `).join('');

  $('#lb-editor-form').innerHTML = `
    <div class="lb-editor-section"><h3>Basic</h3>${basicFields}</div>
    <div class="lb-editor-section"><h3>Ports</h3><div id="lb-ports-list">${portsHtml}</div><button type="button" class="ghost compact" id="lb-add-port">+ Add port</button></div>
    <div class="lb-editor-section"><h3>Backends</h3><div id="lb-backends-list">${backendsHtml}</div><button type="button" class="ghost compact" id="lb-add-backend">+ Add backend pool</button></div>
    <div class="lb-editor-section"><h3>Environment Variables</h3><div id="lb-env-list">${envHtml}</div><button type="button" class="ghost compact" id="lb-add-env">+ Add env var</button></div>
    <div class="lb-editor-section"><h3>Volumes</h3><div id="lb-vol-list">${volHtml}</div><button type="button" class="ghost compact" id="lb-add-vol">+ Add volume</button></div>
  `;

  // Template change handler
  $('#lb-template').addEventListener('change', async () => {
    const newTemplate = getTemplate($('#lb-template').value);
    // Reload form with new template defaults
    openLBEditor(mode, name);
  });

  // Dynamic row additions
  $('#lb-add-port').addEventListener('click', () => {
    const idx = Date.now();
    const row = document.createElement('div');
    row.className = 'lb-port-row snap-row';
    row.dataset.idx = idx;
    row.innerHTML = `
      <input type="number" class="lb-p-host" min="1" max="65535" placeholder="Host" />
      <input type="number" class="lb-p-container" min="1" max="65535" placeholder="Container" />
      <select class="lb-p-proto"><option value="tcp">TCP</option><option value="udp">UDP</option></select>
      <input type="text" class="lb-p-desc" placeholder="Description" />
      <button type="button" class="ghost compact lb-port-del" data-idx="${idx}">✕</button>
    `;
    $('#lb-ports-list').appendChild(row);
    row.querySelector('.lb-port-del').addEventListener('click', () => row.remove());
  });

  $('#lb-add-backend').addEventListener('click', () => {
    const idx = Date.now();
    const row = document.createElement('div');
    row.className = 'lb-backend-row';
    row.dataset.idx = idx;
    row.innerHTML = `
      <div class="snap-row"><input class="lb-b-name" placeholder="Backend name (e.g. web-app)" /><button type="button" class="ghost compact lb-backend-del" data-idx="${idx}">Remove</button></div>
      <div class="snap-row">
        <label>Targets <input class="lb-b-targets" placeholder="web-01, web-02" /></label>
        <label>Port <input class="lb-b-port" type="number" min="1" max="65535" value="80" /></label>
        <label>Health Check <input class="lb-b-health" type="text" placeholder="/health" /></label>
      </div>
    `;
    $('#lb-backends-list').appendChild(row);
    row.querySelector('.lb-backend-del').addEventListener('click', () => row.remove());
  });

  $('#lb-add-env').addEventListener('click', () => {
    const idx = Date.now();
    const row = document.createElement('div');
    row.className = 'snap-row';
    row.innerHTML = `
      <input class="lb-env-key" placeholder="KEY" />
      <input class="lb-env-val" placeholder="VALUE" />
      <input class="lb-env-desc" placeholder="Description" />
      <button type="button" class="ghost compact lb-env-del" data-idx="${idx}">✕</button>
    `;
    $('#lb-env-list').appendChild(row);
    row.querySelector('.lb-env-del').addEventListener('click', () => row.remove());
  });

  $('#lb-add-vol').addEventListener('click', () => {
    const idx = Date.now();
    const row = document.createElement('div');
    row.className = 'snap-row';
    row.innerHTML = `
      <input class="lb-vol-host" placeholder="Host path (e.g. /etc/nginx/conf.d)" />
      <input class="lb-vol-container" placeholder="Container path (e.g. /etc/nginx/conf.d)" />
      <input class="lb-vol-desc" placeholder="Description" />
      <button type="button" class="ghost compact lb-vol-del" data-idx="${idx}">✕</button>
    `;
    $('#lb-vol-list').appendChild(row);
    row.querySelector('.lb-vol-del').addEventListener('click', () => row.remove());
  });

  // Save handler
  const saveBtn = $('#lb-editor-save');
  const newSaveBtn = saveBtn.cloneNode(true);
  saveBtn.parentNode.replaceChild(newSaveBtn, saveBtn);
  newSaveBtn.onclick = async () => {
    const name = $('#lb-name').value.trim();
    const templateId = $('#lb-template').value;
    const network = $('#lb-network').value;
    const ip = $('#lb-ip').value.trim() || null;

    if (!name || !templateId || !network) {
      $('#lb-editor-error').textContent = 'Name, template, and network required';
      return;
    }

    // Collect ports
    const ports = [];
    $$('#lb-ports-list .lb-port-row').forEach(row => {
      const host = row.querySelector('.lb-p-host').value;
      const container = row.querySelector('.lb-p-container').value;
      const proto = row.querySelector('.lb-p-proto').value;
      const desc = row.querySelector('.lb-p-desc').value;
      if (host && container) ports.push({ hostPort: Number(host), containerPort: Number(container), protocol: proto, description: desc });
    });

    // Collect backends
    const backends = [];
    $$('#lb-backends-list .lb-backend-row').forEach(row => {
      const bname = row.querySelector('.lb-b-name')?.value?.trim();
      const targets = row.querySelector('.lb-b-targets').value.split(',').map(s => s.trim()).filter(Boolean);
      const port = row.querySelector('.lb-b-port').value;
      const health = row.querySelector('.lb-b-health').value.trim();
      if (bname && targets.length && port) backends.push({ name: bname, targets, port: Number(port), healthCheck: health });
    });

    // Collect env vars
    const envVars = [];
    $$('#lb-env-list .snap-row').forEach(row => {
      const key = row.querySelector('.lb-env-key').value.trim();
      const val = row.querySelector('.lb-env-val').value;
      const desc = row.querySelector('.lb-env-desc').value.trim();
      if (key) envVars.push({ key, value: val, description: desc });
    });

    // Collect volumes
    const volumes = [];
    $$('#lb-vol-list .snap-row').forEach(row => {
      const host = row.querySelector('.lb-vol-host').value.trim();
      const container = row.querySelector('.lb-vol-container').value.trim();
      const desc = row.querySelector('.lb-vol-desc').value.trim();
      if (host && container) volumes.push({ hostPath: host, containerPath: container, description: desc });
    });

    try {
      if (mode === 'edit') {
        await api('PUT', `/api/servers/${appState.currentServer}/loadbalancers/${encodeURIComponent(name)}`, { ports, backends, envVars, volumes });
      } else {
        await api('POST', `/api/servers/${appState.currentServer}/loadbalancers`, { name, templateId, network, ip, ports, backends, envVars, volumes });
      }
      $('#lb-editor-dialog').close();
      await loadLoadBalancers();
      renderLoadBalancers();
    } catch (e) { $('#lb-editor-error').textContent = e.message; }
  };

  const dialog = $('#lb-editor-dialog');
  if (!dialog.open) dialog.showModal();
}

export async function openLBBackends(name) {
  const lb = lbCache.find(l => l.name === name);
  if (!lb) return;

  $('#lb-backends-title').textContent = `Backends: ${name}`;
  const tbody = $('#lb-backends-table tbody');
  tbody.innerHTML = (lb.backends || []).map(b => `
    <tr>
      <td>${escapeHtml(b.name)}</td>
      <td>${(b.targets || []).join(', ')}</td>
      <td>${b.port}</td>
      <td>${escapeHtml(b.healthCheck || '—')}</td>
      <td class="admin-only">${document.body.dataset.role === 'admin' ? `<button type="button" class="ghost compact danger" data-del-backend="${escapeHtml(b.name)}">Remove</button>` : ''}</td>
    </tr>
  `).join('') || '<tr><td colspan="5" class="center-empty">No backend pools.</td></tr>';

  tbody.querySelectorAll('[data-del-backend]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (await confirmDialog(`Remove backend pool "${btn.dataset.delBackend}"?`)) {
        try {
          await api('DELETE', `/api/servers/${appState.currentServer}/loadbalancers/${encodeURIComponent(name)}/backends/${encodeURIComponent(btn.dataset.delBackend)}`);
          await loadLoadBalancers();
          openLBBackends(name);
        } catch (e) { alertDialog(e.message); }
      }
    });
  });

  const addBtn = $('#lb-backends-add');
  const newAddBtn = addBtn.cloneNode(true);
  addBtn.parentNode.replaceChild(newAddBtn, addBtn);
  newAddBtn.onclick = async () => {
    const bname = prompt('Backend pool name:');
    if (!bname) return;
    const targets = prompt('Target instances (comma-separated):');
    if (!targets) return;
    const port = prompt('Port:', '80');
    if (!port) return;
    try {
      await api('POST', `/api/servers/${appState.currentServer}/loadbalancers/${encodeURIComponent(name)}/backends`, {
        name: bname, targets: targets.split(',').map(s => s.trim()), port: Number(port)
      });
      await loadLoadBalancers();
      openLBBackends(name);
    } catch (e) { alertDialog(e.message); }
  };

  $('#lb-backends-dialog').showModal();
}