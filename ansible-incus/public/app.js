const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const api = async (url, opts = {}) => {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (res.status === 401) { showLogin(); throw new Error('unauthorized'); }
  return res;
};

let folders = [], curFolder = null, curFile = null, cm = null;

function showLogin() { $('app').hidden = true; $('login').style.display = 'flex'; }
function showApp() { $('login').style.display = 'none'; $('app').hidden = false; }

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: $('loginUser').value, password: $('loginPw').value }),
  });
  if (res.ok) { $('loginPw').value = ''; await boot(); }
  else $('loginErr').textContent = 'Invalid username or password';
});

$('logout').addEventListener('click', async () => { await fetch('/logout', { method: 'POST' }); showLogin(); });

document.querySelectorAll('.nav a').forEach((a) => a.addEventListener('click', () => {
  document.querySelectorAll('.nav a').forEach((x) => x.classList.remove('active'));
  a.classList.add('active');
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(a.dataset.view).classList.add('active');
}));

async function boot() {
  const res = await fetch('/api/config');
  if (!res.ok) return showLogin();
  showApp();
  const me = await (await api('/api/me')).json();
  document.body.dataset.role = me.role;                 // CSS hides controls above this role
  if (me.role === 'admin') loadUsers();
  const cfg = await res.json();
  $('ip').value = cfg.controllerIp || '';
  if (cfg.notify) { $('ntUrl').value = cfg.notify.webhookUrl || ''; $('ntOn').value = cfg.notify.on || 'failure'; }
  if (!cm) {
    cm = CodeMirror.fromTextArea($('pbbody'), { mode: 'yaml', theme: 'material-darker', lineNumbers: true });
    cm.on('change', validateYaml);
  }
  await loadFolders();
  await loadInventory();
}

function validateYaml() {
  const el = $('yamlState');
  try { jsyamlCheck(cm.getValue()); el.textContent = '✓ valid YAML'; el.className = 'valid ok'; }
  catch (e) { el.textContent = '✗ invalid YAML'; el.className = 'valid bad'; }
}
// Minimal client-side YAML sanity check (server is source of truth).
function jsyamlCheck(text) { if (/:\s*:/.test(text)) throw new Error('bad'); }

$('saveIp').addEventListener('click', async () => {
  const res = await api('/api/config', { method: 'PUT', body: JSON.stringify({ controllerIp: $('ip').value }) });
  $('pbMsg').textContent = res.ok ? 'IP saved' : ((await res.json()).error || 'Save failed');
});

async function loadFolders() {
  folders = await (await api('/api/folders')).json();
  const sel = $('folderSel');
  sel.innerHTML = folders.map((f) => `<option value="${f.id}">${esc(f.label)}</option>`).join('');
  if (!curFolder || !folders.find((f) => f.id === curFolder)) curFolder = folders[0]?.id || null;
  sel.value = curFolder;
  renderFoldersTable();
  await loadList();
}
$('folderSel').addEventListener('change', async (e) => { curFolder = e.target.value; curFile = null; await loadList(); });

function renderFoldersTable() {
  $('foldersTable').innerHTML = '<tr><th>Label</th><th>Path</th><th></th></tr>' +
    folders.map((f) => `<tr><td>${esc(f.label)}</td><td>${esc(f.path)}</td><td>${
      f.id === 'default' ? '<span class="hint">default</span>'
      : `<button class="btn tiny red" data-id="${f.id}">Remove</button>`}</td></tr>`).join('');
  $('foldersTable').querySelectorAll('button[data-id]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api(`/api/folders/${b.dataset.id}`, { method: 'DELETE' });
      if (curFolder === b.dataset.id) curFolder = null;
      await loadFolders();
    }));
}
$('addFolder').addEventListener('click', async () => {
  const res = await api('/api/folders', { method: 'POST',
    body: JSON.stringify({ label: $('newLabel').value, path: $('newPath').value }) });
  if (res.ok) { $('newLabel').value = ''; $('newPath').value = ''; $('folderMsg').textContent = ''; await loadFolders(); }
  else $('folderMsg').textContent = (await res.json()).error;
});

async function loadList() {
  const cur = folders.find((f) => f.id === curFolder);
  $('folderPath').textContent = cur ? '📁 ' + cur.path : '';
  const items = curFolder ? await (await api(`/api/playbooks?folderId=${curFolder}`)).json() : [];
  $('list').innerHTML = items.map((p) =>
    `<div class="pb" data-name="${esc(p.name)}"><span class="name"><span class="dot">●</span>${esc(p.name)}</span>
     <button class="btn tiny">View</button></div>`).join('') || '<p class="hint">No playbooks yet.</p>';
  $('list').querySelectorAll('.pb').forEach((row) =>
    row.addEventListener('click', () => openFile(row.dataset.name)));
  if (items.length && (!curFile || !items.find((p) => p.name === curFile))) openFile(items[0].name);
}

async function openFile(name) {
  curFile = name;
  const data = await (await api(`/api/playbooks/${encodeURIComponent(name)}?folderId=${curFolder}`)).json();
  $('pbname').value = name;
  cm.setValue(data.content);
  updateVaultBar(data.content);
  document.querySelectorAll('#list .pb').forEach((r) =>
    r.classList.toggle('active', r.dataset.name === name));
}

$('newPb').addEventListener('click', () => { curFile = null; $('pbname').value = ''; cm.setValue('---\n- name: \n  hosts: all\n  tasks: []\n'); $('vaultBar').hidden = true; $('vaultEnc').checked = false; });

$('save').addEventListener('click', async () => {
  const name = $('pbname').value.trim();
  const content = cm.getValue();
  if ($('vaultEnc').checked) {
    const res = await api('/api/vault/encrypt', { method: 'POST', body: JSON.stringify({ folderId: curFolder, name, content }) });
    if (res.ok) { curFile = name; $('pbMsg').textContent = 'Saved (encrypted)'; await loadList(); }
    else $('pbMsg').textContent = (await res.json()).error || 'error';
    return;
  }
  const exists = curFile === name;
  const res = exists
    ? await api(`/api/playbooks/${encodeURIComponent(name)}?folderId=${curFolder}`, { method: 'PUT', body: JSON.stringify({ content }) })
    : await api(`/api/playbooks?folderId=${curFolder}`, { method: 'POST', body: JSON.stringify({ name, content }) });
  if (res.ok) { curFile = name; $('pbMsg').textContent = 'Saved'; await loadList(); }
  else $('pbMsg').textContent = (await res.json()).error;
});

$('download').addEventListener('click', () => {
  if (curFile) window.location = `/api/playbooks/${encodeURIComponent(curFile)}/download?folderId=${curFolder}`;
});

// ---- Lint (Phase 5) ----
$('lint').addEventListener('click', async () => {
  if (!curFile || !curFolder) return;
  $('lintOut').hidden = false; $('lintOut').textContent = 'Linting…';
  const res = await api(`/api/playbooks/${encodeURIComponent(curFile)}/lint?folderId=${curFolder}`, { method: 'POST', body: '{}' });
  const data = await res.json();
  $('lintOut').textContent = (data.ok ? '✓ no issues\n' : '') + (data.output || (data.error ? 'error: ' + data.error : ''));
});

// ---- Vault (Phase 5) ----
function updateVaultBar(content) {
  const enc = typeof content === 'string' && content.startsWith('$ANSIBLE_VAULT');
  $('vaultBar').hidden = !enc;
  if (enc) { $('vaultDecrypt').disabled = false; $('vaultEnc').checked = true; }
}
$('vaultDecrypt').addEventListener('click', async () => {
  const res = await api('/api/vault/decrypt', { method: 'POST', body: JSON.stringify({ folderId: curFolder, name: curFile }) });
  const data = await res.json();
  if (res.ok) { cm.setValue(data.content); $('vaultDecrypt').disabled = true; }
  else $('pbMsg').textContent = data.error || 'decrypt failed';
});

$('del').addEventListener('click', async () => {
  if (!curFile) return;
  const res = await api(`/api/playbooks/${encodeURIComponent(curFile)}?folderId=${curFolder}`, { method: 'DELETE' });
  if (res.ok) { curFile = null; await loadList(); }
  else $('pbMsg').textContent = (await res.json()).error;
});

boot();

// ---- Live run streaming (Phase 2) ----
let ws = null;
const consoleEls = { playbook: () => $('console'), adhoc: () => $('ahConsole') };
const badgeEls = { playbook: () => $('runBadge'), adhoc: () => $('ahBadge') };
let activeRun = { id: null, kind: 'playbook' };

async function ensureWs() {
  if (ws && ws.readyState < 2) return;
  const { ticket } = await (await api('/api/ws-ticket')).json();
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws?ticket=${ticket}`);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.runId !== activeRun.id) return;
    const con = consoleEls[activeRun.kind]();
    const badge = badgeEls[activeRun.kind]();
    if (m.type === 'line') { con.textContent += m.line + '\n'; con.scrollTop = con.scrollHeight; }
    else if (m.type === 'status') {
      badge.textContent = m.status + (m.exitCode != null ? ` (exit ${m.exitCode})` : '');
      badge.className = 'badge ' + (m.status === 'success' ? 'ok' : 'fail');
      if (activeRun.kind === 'playbook') $('cancelRun').hidden = true;
    }
  };
}

async function startRun(kind, url, body) {
  try { await ensureWs(); } catch {
    const badge = badgeEls[kind]();
    badge.textContent = 'ws error'; badge.className = 'badge fail';
    return;
  }
  const con = consoleEls[kind](); con.textContent = '';
  const badge = badgeEls[kind](); badge.textContent = 'running…'; badge.className = 'badge run';
  const res = await api(url, { method: 'POST', body: JSON.stringify(body) });
  if (!res.ok) { badge.textContent = (await res.json()).error || 'error'; badge.className = 'badge fail'; return; }
  const { runId } = await res.json();
  activeRun = { id: runId, kind };
  if (kind === 'playbook') $('cancelRun').hidden = false;
}

$('run').addEventListener('click', () => {
  if (!curFile || !curFolder) return;
  startRun('playbook', '/api/run/playbook', { folderId: curFolder, name: curFile, check: $('dryrun').checked });
});
$('ahRun').addEventListener('click', () => {
  startRun('adhoc', '/api/run/adhoc', {
    pattern: $('ahPattern').value, module: $('ahModule').value || 'ping', args: $('ahArgs').value,
    check: false });
});
$('cancelRun').addEventListener('click', async () => {
  if (activeRun.id) await api(`/api/run/${activeRun.id}/cancel`, { method: 'POST', body: '{}' });
});

async function loadHistory() {
  const res = await api('/api/history');
  if (!res.ok) { $('historyTable').innerHTML = '<tr><td>Failed to load history</td></tr>'; return; }
  const runs = await res.json();
  $('historyTable').innerHTML = '<tr><th>When</th><th>Type</th><th>Target</th><th>Result</th><th>User</th><th></th></tr>' +
    runs.map((r) => `<tr><td>${esc(r.startedAt || '')}</td><td>${esc(r.type)}</td><td>${esc(r.target)}</td>
      <td>${esc(r.status)}${r.exitCode != null ? ' (' + esc(String(r.exitCode)) + ')' : ''}</td>
      <td>${esc(r.user || '')}</td>
      <td><button class="btn tiny" data-log="${esc(r.id)}">View log</button></td></tr>`).join('');
  $('historyTable').querySelectorAll('button[data-log]').forEach((b) =>
    b.addEventListener('click', async () => {
      const text = await (await api(`/api/history/${b.dataset.log}/log`)).text();
      const con = $('console'); con.textContent = text;
      document.querySelector('.nav a[data-view="playbooks"]').click();
    }));
}
// refresh history whenever the History tab is opened
document.querySelector('.nav a[data-view="history"]').addEventListener('click', loadHistory);

// ---- Inventory editor (Phase 3) ----
let invModel = { sections: [] };
let invActive = 0; // index into editable (plain) group sections

function invPlainGroups() {
  // editable groups = group sections whose name has no ':'
  return invModel.sections.filter((s) => s.type === 'group' && !s.name.includes(':'));
}

async function loadInventory() {
  invModel = await (await api('/api/inventory')).json();
  if (!invModel.sections) invModel = { sections: [] };
  renderInvGroups();
  renderInvHosts();
  populatePatternList();
}

function renderInvGroups() {
  const groups = invPlainGroups();
  if (invActive >= groups.length) invActive = 0;
  $('invGroups').innerHTML = groups.map((g, i) =>
    `<div class="pb invgroup${i === invActive ? ' active' : ''}" data-i="${i}">
       <span class="name">${esc(g.name)}</span>
       <span class="hint">${g.entries.filter((e) => e.type === 'host').length}</span>
     </div>`).join('') || '<p class="hint">No groups yet.</p>';
  $('invGroups').querySelectorAll('.invgroup').forEach((row) =>
    row.addEventListener('click', () => { invActive = +row.dataset.i; renderInvGroups(); renderInvHosts(); }));
}

function renderInvHosts() {
  const groups = invPlainGroups();
  const group = groups[invActive];
  $('invHostsTitle').textContent = group ? `Hosts in "${group.name}"` : 'Hosts';
  if (!group) { $('invHostsTable').innerHTML = ''; return; }
  const hosts = group.entries.filter((e) => e.type === 'host');
  let html = '<tr><th>Host</th><th>Vars (key=value, space-separated)</th><th></th></tr>';
  hosts.forEach((h, i) => {
    const vars = Object.entries(h.vars || {}).map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(' ');
    html += `<tr><td><input class="mono ihost" data-i="${i}" value="${esc(h.name)}"></td>
      <td><input class="mono ivars" data-i="${i}" value="${esc(vars)}"></td>
      <td><button class="btn tiny red irm" data-i="${i}">Remove</button></td></tr>`;
  });
  if (!hosts.length) html += '<tr><td colspan="3" class="hint" style="padding:14px">No hosts — click "+ Add host".</td></tr>';
  $('invHostsTable').innerHTML = html;
  // wire edits back into the model
  const tbl = $('invHostsTable');
  tbl.querySelectorAll('.ihost').forEach((el) => el.addEventListener('change', () => { hosts[+el.dataset.i].name = el.value.trim(); }));
  tbl.querySelectorAll('.ivars').forEach((el) => el.addEventListener('change', () => {
    const vars = {};
    for (const p of el.value.trim().split(/\s+/).filter(Boolean)) {
      const eq = p.indexOf('='); if (eq === -1) vars[p] = ''; else vars[p.slice(0, eq)] = p.slice(eq + 1);
    }
    hosts[+el.dataset.i].vars = vars;
  }));
  tbl.querySelectorAll('.irm').forEach((el) => el.addEventListener('click', () => {
    const target = hosts[+el.dataset.i];
    group.entries = group.entries.filter((e) => e !== target);
    renderInvGroups(); renderInvHosts();
  }));
}

$('invAddGroup').addEventListener('click', () => {
  const name = prompt('New group name:');
  if (!name) return;
  invModel.sections.push({ type: 'group', name: name.trim(), entries: [] });
  invActive = invPlainGroups().length - 1;
  renderInvGroups(); renderInvHosts();
});
$('invAddHost').addEventListener('click', () => {
  const group = invPlainGroups()[invActive];
  if (!group) return;
  group.entries.push({ type: 'host', name: 'newhost', vars: {} });
  renderInvHosts();
});
$('invSave').addEventListener('click', async () => {
  const res = await api('/api/inventory', { method: 'PUT', body: JSON.stringify(invModel) });
  $('invMsg').textContent = res.ok ? 'Saved' : 'Save failed';
  if (res.ok) populatePatternList();
});

function populatePatternList() {
  const groups = invPlainGroups();
  const hosts = new Set();
  groups.forEach((g) => g.entries.forEach((e) => { if (e.type === 'host') hosts.add(e.name); }));
  const names = ['all', ...groups.map((g) => g.name), ...hosts];
  $('ahPatternList').innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join('');
}

document.querySelector('.nav a[data-view="inventory"]').addEventListener('click', loadInventory);

// ---- Schedules (Phase 4) ----
async function loadSchedules() {
  // populate folder dropdown
  const folders = await (await api('/api/folders')).json();
  $('scFolder').innerHTML = folders.map((f) => `<option value="${esc(f.id)}">${esc(f.label)}</option>`).join('');
  const rows = await (await api('/api/schedules')).json();
  $('scTable').innerHTML = '<tr><th>Folder</th><th>Playbook</th><th>Cron</th><th>Enabled</th><th>Last</th><th>By</th><th></th></tr>' +
    rows.map((s) => `<tr>
      <td>${esc(s.folderId)}</td><td>${esc(s.playbook)}</td><td>${esc(s.cron)}</td>
      <td>${s.enabled ? 'yes' : 'no'}</td>
      <td>${esc(s.lastResult || '—')}</td>
      <td>${esc(s.createdBy || '')}</td>
      <td><button class="btn tiny" data-toggle="${esc(s.id)}" data-en="${s.enabled ? '0' : '1'}">${s.enabled ? 'Disable' : 'Enable'}</button>
          <button class="btn tiny red" data-del="${esc(s.id)}">Delete</button></td></tr>`).join('');
  $('scTable').querySelectorAll('button[data-toggle]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/schedules/${b.dataset.toggle}`, { method: 'PUT', body: JSON.stringify({ enabled: b.dataset.en === '1' }) });
    loadSchedules();
  }));
  $('scTable').querySelectorAll('button[data-del]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/schedules/${b.dataset.del}`, { method: 'DELETE' });
    loadSchedules();
  }));
}
$('scAdd').addEventListener('click', async () => {
  const body = { folderId: $('scFolder').value, playbook: $('scPlaybook').value.trim(), cron: $('scCron').value.trim() };
  const res = await api('/api/schedules', { method: 'POST', body: JSON.stringify(body) });
  if (res.ok) { $('scPlaybook').value = ''; $('scCron').value = ''; $('scMsg').textContent = 'Added'; loadSchedules(); }
  else $('scMsg').textContent = (await res.json()).error || 'error';
});
document.querySelector('.nav a[data-view="schedules"]').addEventListener('click', loadSchedules);

// ---- Notifications settings (Phase 4) ----
$('ntSave').addEventListener('click', async () => {
  const res = await api('/api/config', { method: 'PUT', body: JSON.stringify({ notify: { webhookUrl: $('ntUrl').value.trim() || null, on: $('ntOn').value } }) });
  $('ntMsg').textContent = res.ok ? 'Saved' : 'Save failed';
});

// ---- Users panel + change-password (Task 6) ----
async function loadUsers() {
  const rows = await (await api('/api/users')).json();
  $('usersTable').innerHTML = '<tr><th>User</th><th>Role</th><th></th></tr>' +
    rows.map((u) => `<tr><td>${esc(u.username)}</td>
      <td><select data-role-for="${esc(u.id)}">${['viewer','operator','admin'].map((r) =>
        `<option value="${r}"${r === u.role ? ' selected' : ''}>${r}</option>`).join('')}</select></td>
      <td><button class="btn tiny red" data-del-user="${esc(u.id)}">Delete</button></td></tr>`).join('');
  $('usersTable').querySelectorAll('select[data-role-for]').forEach((sel) =>
    sel.addEventListener('change', async () => {
      const res = await api(`/api/users/${sel.dataset.roleFor}`, { method: 'PUT', body: JSON.stringify({ role: sel.value }) });
      $('usersMsg').textContent = res.ok ? 'Updated' : ((await res.json()).error || 'error'); loadUsers();
    }));
  $('usersTable').querySelectorAll('button[data-del-user]').forEach((b) =>
    b.addEventListener('click', async () => {
      const res = await api(`/api/users/${b.dataset.delUser}`, { method: 'DELETE' });
      $('usersMsg').textContent = res.ok ? 'Deleted' : ((await res.json()).error || 'error'); loadUsers();
    }));
}
$('nuAdd').addEventListener('click', async () => {
  const res = await api('/api/users', { method: 'POST',
    body: JSON.stringify({ username: $('nuName').value.trim(), password: $('nuPass').value, role: $('nuRole').value }) });
  if (res.ok) { $('nuName').value = ''; $('nuPass').value = ''; $('usersMsg').textContent = ''; loadUsers(); }
  else $('usersMsg').textContent = (await res.json()).error || 'error';
});
$('cpSave').addEventListener('click', async () => {
  const res = await api('/api/me/password', { method: 'PUT',
    body: JSON.stringify({ currentPassword: $('cpCur').value, newPassword: $('cpNew').value }) });
  $('cpMsg').textContent = res.ok ? 'Password changed' : ((await res.json()).error || 'error');
  if (res.ok) { $('cpCur').value = ''; $('cpNew').value = ''; }
});
