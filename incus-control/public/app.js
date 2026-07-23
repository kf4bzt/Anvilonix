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
  const tbody = $('#instances tbody');
  tbody.innerHTML = '';
  if (!currentServer) {
    const isAdmin = document.body.dataset.role === 'admin';
    $('#empty').textContent = servers.length === 0
      ? (isAdmin ? 'No servers yet — click “+ Server” to add one.' : 'No servers registered. Ask an admin to add one.')
      : 'No server selected.';
    $('#empty').classList.remove('hidden');
    return;
  }
  let list = [];
  try { list = await api('GET', `/api/servers/${currentServer}/instances`); }
  catch (e) { $('#empty').textContent = `Error: ${e.message}`; $('#empty').classList.remove('hidden'); return; }
  $('#empty').classList.toggle('hidden', list.length > 0);
  for (const inst of list) tbody.append(row(inst));
}

function row(inst) {
  const tr = document.createElement('tr');
  const running = inst.status === 'Running';
  tr.innerHTML = `
    <td>${inst.name}</td>
    <td>${inst.type || ''}</td>
    <td class="status-${inst.status}">${inst.status || ''}</td>
    <td class="op-only"></td>`;
  const actions = tr.querySelector('td:last-child');
  const btn = (label, fn) => { const b = document.createElement('button'); b.className = 'act'; b.textContent = label; b.onclick = fn; actions.append(b); };
  btn(running ? 'Stop' : 'Start', () => act(inst.name, running ? 'stop' : 'start'));
  btn('Restart', () => act(inst.name, 'restart'));
  btn('Delete', () => del(inst.name));
  return tr;
}

async function act(name, action) {
  try { await api('POST', `/api/servers/${currentServer}/instances/${name}/action`, { action }); await loadInstances(); }
  catch (e) { alert(e.message); }
}
async function del(name) {
  if (!confirm(`Delete instance "${name}"? This cannot be undone.`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/instances/${name}`); await loadInstances(); }
  catch (e) { alert(e.message); }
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

$('#new-instance').addEventListener('click', () => $('#create-dialog').showModal());
$('#create-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault();
  const body = {
    name: $('#c-name').value.trim(),
    image: $('#c-image').value.trim(),
    type: $('#c-type').value,
    cpu: $('#c-cpu').value.trim() || undefined,
    memory: $('#c-mem').value.trim() || undefined,
    disk: $('#c-disk').value.trim() || undefined,
  };
  try {
    await api('POST', `/api/servers/${currentServer}/instances`, body);
    $('#create-dialog').close();
    await loadInstances();
  } catch (err) { $('#create-error').textContent = err.message; }
});

boot();
