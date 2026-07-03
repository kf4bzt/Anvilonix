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
    body: JSON.stringify({ password: $('loginPw').value }),
  });
  if (res.ok) { $('loginPw').value = ''; await boot(); }
  else $('loginErr').textContent = 'Invalid password';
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
  const cfg = await res.json();
  $('ip').value = cfg.controllerIp || '';
  if (!cm) {
    cm = CodeMirror.fromTextArea($('pbbody'), { mode: 'yaml', theme: 'material-darker', lineNumbers: true });
    cm.on('change', validateYaml);
  }
  await loadFolders();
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
  document.querySelectorAll('#list .pb').forEach((r) =>
    r.classList.toggle('active', r.dataset.name === name));
}

$('newPb').addEventListener('click', () => { curFile = null; $('pbname').value = ''; cm.setValue('---\n- name: \n  hosts: all\n  tasks: []\n'); });

$('save').addEventListener('click', async () => {
  const name = $('pbname').value.trim();
  const content = cm.getValue();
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

$('del').addEventListener('click', async () => {
  if (!curFile) return;
  const res = await api(`/api/playbooks/${encodeURIComponent(curFile)}?folderId=${curFolder}`, { method: 'DELETE' });
  if (res.ok) { curFile = null; await loadList(); }
  else $('pbMsg').textContent = (await res.json()).error;
});

boot();
