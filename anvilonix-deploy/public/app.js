import { appUrl } from './appAccess.js';
let allTemplates = [], allServers = [], allDeployments = [];
let activeCategory = '', selectedTemplate = null, currentUser = null;
let modalFocus = null, deploying = false;
let controlUrl = '', deleteRecord = null, deletingDeployment = false, deleteFocus = null;
const $ = id => document.getElementById(id);
// Imported content is always text, including when used in markup or attributes.
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const canDeploy = () => ['operator', 'admin'].includes(currentUser?.role);
function notice(message, error = false) {
  $('notice').textContent = message;
  $('notice').className = `notice ${error ? 'error' : ''}`;
}
async function api(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) showLogin();
  // Without a JSON body the reply came from something in between (a reverse proxy's error page).
  if (!res.ok) throw new Error([body.error || `Deploy could not complete the request (HTTP ${res.status})${res.status >= 500 ? '. A reverse proxy in front of Deploy may have replaced the error details; check the Deploy logs' : ''}.`, body.detail].filter(Boolean).join(' '));
  return body;
}
function showLogin() {
  currentUser = null;
  $('control-password').value = '';
  $('control-token').value = '';
  $('connection-form').classList.add('hidden');
  $('login-overlay').classList.remove('hidden');
  closeModal(); closeImport(); closeDelete();
}
function showApp(user) {
  currentUser = user;
  $('login-overlay').classList.add('hidden');
  $('login-pass').value = '';
  $('user-badge').textContent = `${user.username} · ${user.role}`;
  $('import-open').disabled = !canDeploy();
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    const user = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: $('login-user').value, password: $('login-pass').value }) });
    showApp(user); await init();
  } catch (error) { $('login-error').textContent = error.message; }
});
async function doLogout() {
  try { await api('/api/auth/logout', { method: 'POST' }); showLogin(); }
  catch (error) { notice(error.message, true); }
}
async function init() {
  await Promise.all([loadTemplates(), loadServers(), loadDeployments(), loadConnectionSettings()]);
  await checkIncusHealth();
  renderDeployments();
  renderStats();
}
async function loadTemplates() {
  try {
    allTemplates = await api('/api/templates'); renderCategories(); renderTemplates();
  } catch (error) { $('template-grid').textContent = error.message; }
}
async function loadServers() {
  try { allServers = await api('/api/servers'); }
  catch (error) { allServers = []; notice(`Unable to load servers. ${error.message}`, true); }
}
async function loadDeployments() {
  try { allDeployments = await api('/api/deployments'); renderDeployments(); }
  catch (error) { $('deployments-table').textContent = error.message; }
}
async function checkIncusHealth() {
  try {
    const health = await api('/api/incus-control/health');
    controlUrl = health.url || '';
    $('conn-dot').className = `dot ${health.ok ? 'ok' : 'err'}`;
    $('conn-text').textContent = health.ok ? 'Connected to Incus Control' : 'Incus Control unavailable';
    $('connection-status').textContent = `${health.ok ? 'Connected' : 'Connection failed'} · ${health.url} · ${allServers.length} servers. ${health.ok ? '' : 'Check the configured URL, username and password.'}`;
  } catch (error) {
    controlUrl = '';
    $('conn-dot').className = 'dot err'; $('conn-text').textContent = 'Incus Control unavailable';
    $('connection-status').textContent = error.message;
  }
}
let connectionState = null;
async function loadConnectionSettings() {
  const admin = currentUser?.role === 'admin';
  $('connection-form').classList.toggle('hidden', !admin);
  $('connection-readonly').classList.toggle('hidden', admin);
  if (!admin) return;
  try {
    connectionState = await api('/api/settings/incus-control');
    $('control-url').value = connectionState.url;
    $('control-user').value = connectionState.username;
    $('control-password').value = '';
    $('control-token').value = '';
    $('connection-token-hint').textContent = connectionState.auth === 'token'
      ? `Using API token ${connectionState.tokenPrefix}… Leave blank to keep it, paste a new one to replace it, or enter a username and password instead.`
      : 'Create one in the Anvilonix Dashboard: Administration → API tokens, operator role. Leave blank to use an account instead.';
    $('connection-password-hint').textContent = connectionState.hasPassword
      ? 'Leave the password blank to keep it for this URL and username. Credentials are encrypted when saved.'
      : 'Enter an operator or administrator account from Incus Control.';
    $('connection-disconnect').disabled = !connectionState.configured;
    $('connection-fields').disabled = false;
  } catch (error) { $('connection-result').textContent = error.message; }
}
async function updateConnection(action) {
  if (action !== 'disconnect' && !$('connection-form').reportValidity()) return;
  $('connection-fields').disabled = true;
  $('connection-result').textContent = action === 'test' ? 'Testing connection…' : 'Updating connection…';
  try {
    const token = $('control-token').value.trim();
    const payload = token ? { url: $('control-url').value, token } : { url: $('control-url').value, username: $('control-user').value, password: $('control-password').value };
    const result = await api(`/api/settings/incus-control${action === 'test' ? '/test' : ''}`, {
      method: action === 'test' ? 'POST' : action === 'save' ? 'PUT' : 'DELETE',
      ...(action === 'disconnect' ? {} : { body: JSON.stringify(payload) }),
    });
    if (action === 'test') $('connection-result').textContent = `Connection verified · ${result.serverCount} servers. Save to use this connection.`;
    else {
      await loadConnectionSettings();
      await loadServers(); await checkIncusHealth(); renderStats(); renderDeployments();
      notice(action === 'save' ? 'Incus Control connection saved.' : 'Incus Control disconnected. Deployed instances remain in place.');
      $('connection-result').textContent = action === 'save' ? 'Connection saved. Available servers have been refreshed.' : 'Disconnected. Enter a Control URL and credentials to reconnect.';
    }
  } catch (error) { $('connection-result').textContent = error.message; }
  finally { $('connection-fields').disabled = false; }
}
$('connection-form').onsubmit = event => { event.preventDefault(); updateConnection('save'); };
$('connection-test').onclick = () => updateConnection('test');
$('connection-disconnect').onclick = () => updateConnection('disconnect');
function renderStats() {
  $('stat-templates').textContent = allTemplates.length;
  $('stat-deployed').textContent = allDeployments.filter(d => ['created', 'deployed'].includes(d.status)).length;
  $('stat-servers').textContent = allServers.length;
  $('stat-categories').textContent = new Set(allTemplates.map(t => t.category)).size;
}
function renderCategories() {
  const container = $('filter-chips'); container.replaceChildren();
  for (const category of ['', ...new Set(allTemplates.map(t => t.category).sort())]) {
    const chip = document.createElement('button');
    chip.className = `chip ${activeCategory === category ? 'active' : ''}`;
    chip.textContent = category || 'All'; chip.setAttribute('aria-pressed', activeCategory === category);
    chip.onclick = () => { activeCategory = category; renderCategories(); renderTemplates(); };
    container.append(chip);
  }
}
function renderTemplates() {
  const search = $('search-input').value.toLowerCase(), difficulty = $('difficulty-filter').value;
  const templates = allTemplates.filter(t => (!activeCategory || t.category === activeCategory) && (!difficulty || t.difficulty === difficulty) && [t.name, t.description, ...(t.tags || [])].some(v => v.toLowerCase().includes(search)));
  const grid = $('template-grid'); grid.replaceChildren();
  if (!templates.length) { grid.textContent = 'No templates match your filters.'; return; }
  for (const template of templates) {
    const t = template, s = t.spec;
    const card = document.createElement('article'); card.className = 'template-card';
    card.innerHTML = `<div class="card-header"><span class="card-icon">${escapeHtml(t.icon || '📦')}</span><div class="card-title"><h3>${escapeHtml(t.name)}</h3><span class="card-difficulty ${escapeHtml(t.difficulty)}">${escapeHtml(t.difficulty)}</span></div></div>
      <p class="card-desc">${escapeHtml(t.description)}</p>
      <div class="card-tags">${(t.tags || []).map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
      <div class="card-specs"><span>CPU: <b>${escapeHtml(s.cpu || 'default')}</b></span><span>RAM: <b>${escapeHtml(s.memory || 'default')}</b></span><span>Disk: <b>${escapeHtml(s.disk || 'default')}</b></span></div>
      <div class="card-ports">${(t.ports || []).map(p => `${escapeHtml(p.protocol || 'tcp')} :${escapeHtml(p.host)} → ${escapeHtml(p.container)}`).join(' · ')}</div>
      <div class="card-footer"><span class="muted">${escapeHtml(t.category)}</span><button class="btn-deploy">Inspect & deploy →</button></div>`;
    card.querySelector('button').onclick = () => openModal(t);
    grid.append(card);
  }
}
$('search-input').addEventListener('input', renderTemplates);
$('difficulty-filter').addEventListener('change', renderTemplates);
function openModal(template) {
  modalFocus = document.activeElement; selectedTemplate = template;
  $('modal-icon').textContent = template.icon || '📦'; $('modal-title').textContent = template.name;
  $('modal-desc').textContent = template.description;
  $('modal-tags').innerHTML = (template.tags || []).map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join('');
  const s = template.spec;
  $('modal-specs').innerHTML = Object.entries({ CPU: s.cpu || 'default', Memory: s.memory || 'default', Disk: s.disk || 'default', Type: s.type || 'container', Image: s.image, 'Auto-start': s.start !== false ? 'Yes' : 'No' }).map(([key, value]) => `<div class="spec-item"><div class="spec-label">${key}</div><div class="spec-value">${escapeHtml(value)}</div></div>`).join('');
  $('modal-notes').textContent = template.notes || 'Inspect cloud-init before deployment. Additional service configuration may be required.';
  $('template-source').textContent = JSON.stringify(template, null, 2);
  const raw = s.cloudInit?.['user-data'] || '';
  let scripts = '';
  try { scripts = JSON.parse(raw.slice(raw.indexOf('\n') + 1)).write_files?.map(file => `# ${file.path}\n${file.content}`).join('\n') || ''; } catch {}
  $('cloud-init-source').textContent = scripts || raw;
  const inputs = $('template-inputs'); inputs.replaceChildren();
  inputs.classList.toggle('hidden', !template.inputs?.length);
  for (const field of template.inputs || []) {
    const label = document.createElement('label'); label.textContent = field.label;
    const input = document.createElement('input'); input.type = field.type === 'email' ? 'email' : 'text';
    input.required = true; input.maxLength = 253; input.dataset.parameter = field.name;
    input.placeholder = field.type === 'email' ? 'you@your-domain.com' : 'netbird.your-domain.com';
    label.append(input); inputs.append(label);
  }
  $('modal-ports').innerHTML = '<h4>Published host ports</h4>' + (template.ports || []).map((p, i) => `<label class="port-item">${escapeHtml(p.protocol || 'tcp')} host <input type="number" min="1" max="65535" value="${escapeHtml(p.host)}" data-port="${i}" aria-label="Host port for guest port ${escapeHtml(p.container)}"> → guest ${escapeHtml(p.container)}</label>`).join('');
  if (!template.ports?.length) $('modal-ports').textContent = s.type === 'virtual-machine' ? `VM services listen on the guest IP. ${template.access ? 'Refresh instance status after boot to enable Open app.' : ''} No Incus host ports are published.` : 'No host ports published.';
  $('deploy-server').replaceChildren();
  if (!allServers.length) $('deploy-server').add(new Option('No servers available', ''));
  for (const server of allServers) $('deploy-server').add(new Option(server.name || server.id, server.id));
  $('deploy-name').value = `${template.id.slice(0, 59)}-01`;
  for (const field of ['cpu', 'memory', 'disk']) $('deploy-' + field).value = '';
  $('deploy-error').textContent = '';
  $('deploy-preview').classList.add('hidden');
  $('deploy-confirm').disabled = !canDeploy() || !allServers.length;
  $('preview-button').disabled = !canDeploy() || !allServers.length;
  $('deploy-modal').classList.remove('hidden'); $('deploy-name').focus();
}
function closeModal() {
  if (deploying) return;
  $('deploy-modal').classList.add('hidden'); selectedTemplate = null;
  modalFocus?.focus();
}
function deploymentBody() {
  const overrides = {};
  for (const field of ['cpu', 'memory', 'disk']) {
    const value = $('deploy-' + field).value.trim();
    if (value) overrides[field] = field === 'cpu' ? Number(value) : value;
  }
  overrides.ports = (selectedTemplate.ports || []).map((p, i) => ({ ...p, host: Number(document.querySelector(`[data-port="${i}"]`).value) }));
  const parameters = Object.fromEntries([...$('template-inputs').querySelectorAll('input')].map(input => [input.dataset.parameter, input.value.trim()]));
  return { parameters, templateId: selectedTemplate.id, serverId: $('deploy-server').value, instanceName: $('deploy-name').value.trim(), overrides };
}
$('preview-button').onclick = async () => {
  $('deploy-error').textContent = '';
  try {
    const spec = await api('/api/deploy/preview', { method: 'POST', body: JSON.stringify(deploymentBody()) });
    $('deploy-preview').textContent = JSON.stringify(spec, null, 2); $('deploy-preview').classList.remove('hidden');
  } catch (error) { $('deploy-error').textContent = error.message; }
};
$('deploy-modal').addEventListener('input', () => $('deploy-preview').classList.add('hidden'));
async function executeDeploy() {
  if (!selectedTemplate || deploying) return;
  const body = deploymentBody(), button = $('deploy-confirm');
  deploying = true; button.disabled = true; button.textContent = 'Creating instance…'; $('deploy-error').textContent = '';
  try {
    const result = await api('/api/deploy', { method: 'POST', body: JSON.stringify(body) });
    deploying = false; closeModal();
    notice(result.warning || `Instance ${body.instanceName} created. Cloud-init may still be installing the service. Use the guest console to check cloud-init status, then follow the template setup notes.`);
  } catch (error) { $('deploy-error').textContent = error.message; }
  finally {
    deploying = false; button.disabled = !canDeploy() || !allServers.length; button.textContent = '🚀 Deploy Now';
    await loadDeployments(); renderStats();
  }
}
$('export-template').onclick = async () => {
  try {
    const template = await api(`/api/templates/${encodeURIComponent(selectedTemplate.id)}/export`);
    const url = URL.createObjectURL(new Blob([JSON.stringify(template, null, 2) + '\n'], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `${template.id}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { $('deploy-error').textContent = error.message; }
};
function closeImport() { $('import-modal').classList.add('hidden'); if (currentUser) $('import-open').focus(); }
$('import-open').onclick = () => { $('import-modal').classList.remove('hidden'); $('import-reviewed').checked = false; $('import-error').textContent = ''; $('import-json').focus(); };
$('import-close').onclick = closeImport;
$('import-file').onchange = async () => {
  const file = $('import-file').files[0]; if (!file) return;
  if (file.size > 250000) { $('import-error').textContent = 'Template files must be smaller than 250KB.'; return; }
  $('import-json').value = await file.text(); $('import-reviewed').checked = false;
};
$('import-json').oninput = () => { $('import-reviewed').checked = false; };
$('import-save').onclick = async () => {
  $('import-error').textContent = '';
  if (!$('import-reviewed').checked) { $('import-error').textContent = 'Review the spec and cloud-init commands, then check the review box.'; return; }
  $('import-save').disabled = true;
  try {
    let template;
    try { template = JSON.parse($('import-json').value); } catch { throw new Error('Invalid JSON. Check commas, quotes and brackets.'); }
    const added = await api('/api/templates', { method: 'POST', body: JSON.stringify(template) });
    closeImport(); activeCategory = ''; $('search-input').value = ''; $('difficulty-filter').value = '';
    await loadTemplates(); renderStats(); notice(`${added.name} added to your gallery. You can now inspect, deploy or export it.`);
  } catch (error) { $('import-error').textContent = error.message; }
  finally { $('import-save').disabled = false; }
};
const readinessLabels = { unverified: 'Awaiting check', installing: 'Installing', starting: 'Service starting', ready: 'Ready', 'setup-failed': 'Installation failed', 'manual-check': 'Manual check needed', 'timed-out': 'Check timed out', unavailable: 'Check unavailable', 'not-running': 'Not running' };
function readinessCell(record) {
  if (record.status === 'deleted') return '—';
  const state = record.verification?.status || 'unverified';
  const label = readinessLabels[state] || readinessLabels.unverified;
  return `<span class="status-badge readiness-${escapeHtml(state)}">${escapeHtml(label)}</span>
    <p class="readiness-detail">${escapeHtml(record.verification?.message || 'Waiting for cloud-init and service verification.')}</p>
    ${record.verification?.checkedAt ? `<small class="muted">Checked ${escapeHtml(new Date(record.verification.checkedAt).toLocaleString())}</small>` : ''}
    ${canDeploy() && ['created', 'deployed'].includes(record.status) ? `<button class="btn-sm verify-deployment" data-index="${allDeployments.indexOf(record)}">Recheck readiness</button>` : ''}`;
}
function renderDeployments() {
  if (!allDeployments.length) { $('deployments-table').textContent = 'No deployments yet. Choose a template to create your first service.'; return; }
  $('deployments-table').innerHTML = `<table class="deploy-table"><thead><tr><th>Template / Instance</th><th>Server</th><th>Creation</th><th>Instance</th><th>Service</th><th>Time / User</th><th>Access</th><th>Manage</th></tr></thead><tbody>${allDeployments.map(d => `<tr>
    <td>${escapeHtml(d.templateName)}<br><strong>${escapeHtml(d.instanceName)}</strong>${d.error ? `<p class="login-error">${escapeHtml(d.error)}</p>` : ''}</td>
    <td>${escapeHtml(allServers.find(s => s.id === d.serverId)?.name || d.serverId)}</td>
    <td><span class="status-badge ${d.status === 'created' ? 'status-deployed' : 'status-deploying'}">${escapeHtml(d.status === 'deployed' ? 'Legacy · unverified' : d.status)}</span></td>
    <td>${escapeHtml(d.instanceStatus || 'Not checked')}<br><small class="muted">${d.lastCheckedAt ? escapeHtml(new Date(d.lastCheckedAt).toLocaleTimeString()) : ''}</small></td>
    <td>${readinessCell(d)}</td><td>${escapeHtml(new Date(d.deployedAt).toLocaleString())}<br><small class="muted">${escapeHtml(d.deployedBy)}</small></td>
    <td class="app-action"></td><td class="delete-action"></td></tr>`).join('')}</tbody></table>`;
  for (const button of $('deployments-table').querySelectorAll('.verify-deployment')) button.onclick = async () => {
    const record = allDeployments[Number(button.dataset.index)];
    button.disabled = true; button.textContent = 'Checking…';
    try {
      const updated = await api(`/api/deployments/${encodeURIComponent(record.id)}/verify`, { method: 'POST' });
      allDeployments = allDeployments.map(d => d.id === updated.id ? updated : d); renderDeployments();
    } catch (error) { notice(error.message, true); button.disabled = false; button.textContent = 'Recheck readiness'; }
  };
  for (const [index, cell] of [...$('deployments-table').querySelectorAll('.app-action')].entries()) {
    const deployment = allDeployments[index];
    const url = appUrl(deployment, allServers.find(server => server.id === deployment.serverId));
    if (url) {
      const link = document.createElement('a');
      link.className = 'btn-deploy open-app'; link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.textContent = 'Open app ↗'; link.title = `${url} · ${deployment.serviceStatus === 'ready' ? 'Web endpoint verified; complete initial setup if required' : 'Readiness has not been confirmed'}`;
      link.setAttribute('aria-label', `Open ${deployment.templateName} (${deployment.instanceName}) in a new tab`);
      cell.append(link);
    } else { cell.textContent = deployment.appAccess?.target === 'instance' && !deployment.appAccess.hostname ? 'Refresh to discover IP' : deployment.appAccess ? 'Unavailable' : '—'; cell.classList.add('muted'); }
  }
  for (const [index, cell] of [...$('deployments-table').querySelectorAll('.delete-action')].entries()) {
    if (!canDeploy()) { cell.textContent = '—'; continue; }
    const record = allDeployments[index];
    const button = document.createElement('button'); button.className = 'btn-sm delete-deployment';
    button.textContent = record.status === 'deleted' ? 'Remove history' : 'Delete…';
    button.disabled = record.status === 'submitting' || deletingDeployment;
    button.setAttribute('aria-label', `${button.textContent} ${record.instanceName}`);
    button.onclick = () => openDelete(record);
    cell.append(button);
  }

}
function openDelete(record) {
  deleteFocus = document.activeElement; deleteRecord = record;
  const server = allServers.find(s => s.id === record.serverId);
  $('delete-target').textContent = `Instance: ${record.instanceName} · Server: ${server?.name || record.serverId} · Incus Control: ${record.controlUrl || controlUrl || 'disconnected'}`;
  $('delete-mode').value = record.status === 'deleted' ? 'history' : 'instance';
  $('delete-mode').querySelector('[value="instance"]').disabled = record.status === 'deleted';
  $('delete-name').value = ''; $('delete-error').textContent = '';
  $('delete-modal').classList.remove('hidden'); updateDeleteConfirmation(); $('delete-name').focus();
}
function closeDelete() {
  if (deletingDeployment) return;
  $('delete-modal').classList.add('hidden'); deleteRecord = null;
  deleteFocus?.focus();
}
function updateDeleteConfirmation() {
  const instance = $('delete-mode').value === 'instance';
  $('delete-title').textContent = instance ? 'Delete deployment instance' : 'Remove deployment history';
  $('delete-description').textContent = instance
    ? 'This stops the app and permanently deletes its Incus instance and local data. The history entry is retained as Deleted. Back up data you need first.'
    : 'This removes the history entry only. It does not stop or delete the instance.';
  $('delete-confirm').textContent = instance ? 'Delete instance permanently' : 'Remove history entry';
  $('delete-confirm').disabled = deletingDeployment || !deleteRecord || $('delete-name').value !== deleteRecord.instanceName || (instance && !controlUrl);
}
$('delete-close').onclick = closeDelete;
$('delete-cancel').onclick = closeDelete;
$('delete-name').oninput = updateDeleteConfirmation;
$('delete-mode').onchange = updateDeleteConfirmation;
$('delete-form').onsubmit = async event => {
  event.preventDefault();
  if (!deleteRecord || deletingDeployment || $('delete-confirm').disabled) return;
  const record = deleteRecord, mode = $('delete-mode').value;
  deletingDeployment = true; $('delete-confirm').disabled = true; $('delete-mode').disabled = true;
  $('delete-name').disabled = true; $('delete-cancel').disabled = true; $('delete-close').disabled = true;
  $('delete-error').textContent = mode === 'instance' ? 'Deleting instance through Incus Control…' : 'Removing history entry…';
  try {
    const result = await api(`/api/deployments/${encodeURIComponent(record.id)}`, { method: 'DELETE', body: JSON.stringify({ mode, confirmInstanceName: $('delete-name').value, confirmControlUrl: controlUrl }) });
    deletingDeployment = false; closeDelete();
    await loadDeployments(); renderStats();
    notice(result.warning || (mode === 'instance' ? `${record.instanceName} deleted. Its history is retained.` : `${record.instanceName}: history entry removed. No instance was deleted.`), !!result.warning);
  } catch (error) {
    $('delete-error').textContent = error.message;
    await loadDeployments(); renderStats();
  } finally {
    deletingDeployment = false; $('delete-mode').disabled = false; $('delete-name').disabled = false;
    $('delete-cancel').disabled = false; $('delete-close').disabled = false;
    updateDeleteConfirmation(); renderDeployments();
  }
};
$('logout-btn').onclick = doLogout;
$('deploy-close').onclick = closeModal;
$('deploy-cancel').onclick = closeModal;
$('deploy-confirm').onclick = executeDeploy;
$('refresh-history').onclick = async () => {
  $('refresh-history').disabled = true;
  try {
    const result = await api('/api/deployments/refresh', { method: 'POST' });
    allDeployments = result.records; renderDeployments(); renderStats();
    notice(result.errors.length ? result.errors.map(e => `${e.serverId}: ${e.error}`).join(' · ') : 'Instance status refreshed. Readiness checks run automatically; use Recheck readiness for an immediate check.', !!result.errors.length);
  } catch (error) { notice(error.message, true); }
  finally { $('refresh-history').disabled = false; }
};
document.addEventListener('keydown', event => {
  const modal = ['delete-modal', 'import-modal', 'deploy-modal'].map($).find(el => !el.classList.contains('hidden'));
  if (!modal) return;
  if (event.key === 'Escape') { closeModal(); closeImport(); closeDelete(); }
  if (event.key === 'Tab') {
    const items = [...modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select, textarea, summary')];
    const first = items[0], last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
(async () => {
  try { const user = await api('/api/auth/me'); showApp(user); await init(); }
  catch { showLogin(); }
})();

// Read persisted check results; browser polling never executes guest commands.
setInterval(() => {
  if (currentUser && !document.hidden && location.hash === '#history' && !deletingDeployment && !document.querySelector('.verify-deployment:disabled')) loadDeployments();
}, 15000);
