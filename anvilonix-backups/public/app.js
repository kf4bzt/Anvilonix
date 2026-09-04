'use strict';

const state = { me: null, sources: [], selectedSource: null, selectedInstance: null };

const $ = (sel) => document.querySelector(sel);
const show = (el, on = true) => { el.hidden = !on; };

// A backup create/export can take real time (streaming a multi-hundred-MB tarball
// off the source) with no other visible sign of progress — without this, a slow
// request looks identical to a broken one. Disables the button and swaps its label
// for the duration; always restores, even on error.
async function withBusy(button, busyLabel, fn) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (!res.ok) throw new Error((data && data.error) || `request failed (${res.status})`);
  return data;
}

function canOperate() { return state.me && (state.me.role === 'operator' || state.me.role === 'admin'); }
function isAdmin() { return state.me && state.me.role === 'admin'; }

async function checkSession() {
  try {
    state.me = await api('GET', '/api/me');
    showApp();
  } catch {
    state.me = null;
    showLogin();
  }
}

function showLogin() {
  show($('#login-view'), true);
  show($('#app-view'), false);
}

async function showApp() {
  show($('#login-view'), false);
  show($('#app-view'), true);
  $('#whoami').textContent = `${state.me.username} (${state.me.role})`;
  show($('#add-source-form'), isAdmin());
  show($('#schedule-form'), canOperate());
  await loadSources();
  await loadRuns();
}

function renderSources() {
  const tbody = $('#sources-table tbody');
  tbody.innerHTML = '';
  for (const src of state.sources) {
    const tr = document.createElement('tr');
    const deleteCell = isAdmin()
      ? `<button type="button" class="danger" data-delete-source="${src.id}">Delete</button>`
      : '';
    tr.innerHTML = `
      <td><a href="#" data-select-source="${src.id}">${escapeHtml(src.name)}</a></td>
      <td>${escapeHtml(src.type)}</td>
      <td class="muted">${escapeHtml(src.apiUrl)}</td>
      <td>${deleteCell}</td>
    `;
    tbody.appendChild(tr);
  }
}

async function loadSources() {
  state.sources = (await api('GET', '/api/sources')).sources;
  renderSources();
}

function selectSource(id) {
  state.selectedSource = state.sources.find((s) => s.id === id) || null;
  state.selectedInstance = null;
  if (!state.selectedSource) return;
  $('#backups-source-name').textContent = state.selectedSource.name;
  show($('#backups-section'), true);
  $('#backups-table tbody').innerHTML = '';
  show($('#backups-error'), false);
  $('#schedule-form').reset();
  show($('#schedule-error'), false);
}

function populateScheduleForm(schedule) {
  const form = $('#schedule-form');
  const s = schedule || { enabled: false, kind: 'daily', hour: 3, minute: 0, weekday: 0, retention: { keepLast: 0, keepDays: 0 } };
  form.elements.enabled.checked = !!s.enabled;
  form.elements.kind.value = s.kind || 'daily';
  form.elements.hour.value = s.hour ?? 3;
  form.elements.minute.value = s.minute ?? 0;
  form.elements.weekday.value = s.weekday ?? 0;
  form.elements.keepLast.value = (s.retention && s.retention.keepLast) ?? 0;
  form.elements.keepDays.value = (s.retention && s.retention.keepDays) ?? 0;
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function renderRuns(runs) {
  const tbody = $('#runs-table tbody');
  tbody.innerHTML = '';
  for (const r of runs) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="muted">${escapeHtml(r.sourceId)}</td><td>${escapeHtml(r.instance)}</td>
      <td>${escapeHtml(r.status)}</td><td class="muted">${escapeHtml(r.startedAt || r.timestamp || '')}</td>
      <td>${r.file ? escapeHtml(r.file) : `<span class="error">${escapeHtml(r.error || '')}</span>`}</td>
      <td class="muted">${escapeHtml(formatBytes(r.bytes))}</td>`;
    tbody.appendChild(tr);
  }
}

async function loadRuns() {
  const { runs } = await api('GET', '/api/backup-runs');
  renderRuns(runs);
}

function renderBackups(backups, instance) {
  const tbody = $('#backups-table tbody');
  tbody.innerHTML = '';
  for (const b of backups) {
    const tr = document.createElement('tr');
    const actions = canOperate()
      ? `<a href="/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(b.name)}/download">Download</a>
         <button type="button" class="danger" data-delete-backup="${b.name}">Delete</button>`
      : '';
    tr.innerHTML = `<td>${escapeHtml(b.name)}</td><td class="muted">${escapeHtml(b.file || '')}</td><td class="muted">${escapeHtml(formatBytes(b.bytes))}</td><td class="muted">${escapeHtml(b.createdAt || '')}</td><td>${actions}</td>`;
    tbody.appendChild(tr);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  show($('#login-error'), false);
  const form = new FormData(e.target);
  try {
    await withBusy(e.submitter, 'Logging in…', () =>
      api('POST', '/login', { username: form.get('username'), password: form.get('password') }));
    await checkSession();
  } catch (err) {
    $('#login-error').textContent = err.message;
    show($('#login-error'), true);
  }
});

$('#logout-btn').addEventListener('click', async () => {
  await api('POST', '/logout');
  location.reload();
});

$('#add-source-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  show($('#source-error'), false);
  const form = new FormData(e.target);
  try {
    await withBusy(e.submitter, 'Adding…', () => api('POST', '/api/sources', {
      name: form.get('name'), type: 'incus', apiUrl: form.get('apiUrl'),
      fingerprint: form.get('fingerprint'), clientCert: form.get('clientCert'), clientKey: form.get('clientKey'),
    }));
    e.target.reset();
    await loadSources();
  } catch (err) {
    $('#source-error').textContent = err.message;
    show($('#source-error'), true);
  }
});

$('#sources-table').addEventListener('click', async (e) => {
  const selectId = e.target.getAttribute?.('data-select-source');
  if (selectId) { e.preventDefault(); selectSource(selectId); return; }
  const deleteId = e.target.getAttribute?.('data-delete-source');
  if (deleteId) {
    if (!confirm('Delete this source? Existing backups in storage are not removed.')) return;
    await api('DELETE', `/api/sources/${deleteId}`);
    if (state.selectedSource && state.selectedSource.id === deleteId) show($('#backups-section'), false);
    await loadSources();
  }
});

$('#load-instance-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedSource) return;
  show($('#backups-error'), false);
  const instance = new FormData(e.target).get('instance');
  const isCreate = e.submitter && e.submitter.name === 'create';
  try {
    await withBusy(e.submitter, isCreate ? 'Backing up… (large instances can take a while)' : 'Loading…', async () => {
      if (isCreate) await api('POST', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups`);
      const { backups } = await api('GET', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups`);
      renderBackups(backups, instance);
      state.selectedInstance = instance;
      const { schedule } = await api('GET', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backup-schedule`);
      populateScheduleForm(schedule);
    });
    if (isCreate) await loadRuns();
  } catch (err) {
    $('#backups-error').textContent = err.message;
    show($('#backups-error'), true);
  }
});

$('#schedule-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedSource || !state.selectedInstance) return;
  show($('#schedule-error'), false);
  const form = new FormData(e.target);
  try {
    await withBusy(e.submitter, 'Saving…', () => api('PUT', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(state.selectedInstance)}/backup-schedule`, {
      enabled: form.get('enabled') === 'on',
      kind: form.get('kind'),
      hour: Number(form.get('hour')),
      minute: Number(form.get('minute')),
      weekday: Number(form.get('weekday')),
      keepLast: Number(form.get('keepLast')),
      keepDays: Number(form.get('keepDays')),
    }));
  } catch (err) {
    $('#schedule-error').textContent = err.message;
    show($('#schedule-error'), true);
  }
});

$('#refresh-runs-btn').addEventListener('click', () => loadRuns());

$('#backups-table').addEventListener('click', async (e) => {
  const name = e.target.getAttribute?.('data-delete-backup');
  if (!name || !state.selectedSource) return;
  const instance = new FormData($('#load-instance-form')).get('instance');
  if (!confirm(`Delete backup "${name}"? This cannot be undone.`)) return;
  await api('DELETE', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(name)}`);
  const { backups } = await api('GET', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups`);
  renderBackups(backups, instance);
});

checkSession();
