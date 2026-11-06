'use strict';

const state = { me: null, sources: [], selectedSource: null, selectedInstance: null, selectedMember: '', targets: [] };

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
  show($('#snapshot-now-form'), canOperate());
  show($('#snapshot-schedule-form'), canOperate());
  show($('#targets-section'), isAdmin());
  show($('#notifications-section'), isAdmin());
  show($('#instances-section'), true);
  show($('#cluster-policy-form'), canOperate());
  await loadSources();
  await loadInstances();
  await loadRuns();
  if (isAdmin()) { await loadTargets(); await loadNotificationConfig(); await loadBackupLock(); }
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
  fillPolicySources();
}

function fillPolicySources() {
  const sel = $('#policy-source-select');
  if (!sel) return;
  const current = sel.value;
  const incus = state.sources.filter((src) => src.type === 'incus');
  sel.innerHTML = incus.map((src) => `<option value="${escapeHtml(src.id)}">${escapeHtml(src.name)}</option>`).join('');
  if (current && [...sel.options].some((opt) => opt.value === current)) sel.value = current;
  if (sel.value) loadPolicy(sel.value);
}

async function loadPolicy(sourceId) {
  const form = $('#cluster-policy-form');
  if (!form || !sourceId) return;
  try {
    const { policy } = await api('GET', `/api/sources/${sourceId}/backup-policy`);
    const entry = policy || { enabled: false, kind: 'daily', hour: 3, minute: 0, retention: { keepLast: 7 }, portable: true };
    form.elements.enabled.checked = !!entry.enabled;
    form.elements.kind.value = entry.kind || 'daily';
    form.elements.hour.value = entry.hour ?? 3;
    form.elements.minute.value = entry.minute ?? 0;
    form.elements.keepLast.value = (entry.retention && entry.retention.keepLast) || 7;
    form.elements.portable.checked = entry.portable !== false;
    form.elements.targetId.value = entry.targetId || '';
  } catch { /* leave the form as the operator last set it */ }
}

async function loadSources() {
  state.sources = (await api('GET', '/api/sources')).sources;
  renderSources();
}

function renderInstances(sourceEntries) {
  const tbody = $('#instances-table tbody');
  tbody.innerHTML = '';
  for (const entry of sourceEntries) {
    if (!entry.reachable) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(entry.sourceName)}</td><td class="muted" colspan="7">Unreachable${entry.error ? `: ${escapeHtml(entry.error)}` : ''}</td>`;
      tbody.appendChild(tr);
      continue;
    }
    for (const inst of entry.instances) {
      const tr = document.createElement('tr');
      const statusClass = inst.status === 'Running' ? 'running' : '';
      const protection = inst.protection || {};
      const scheduleText = protection.scheduleLabel ? `${protection.scheduleLabel}${protection.portable ? ' · portable' : ''}` : '—';
      const offsiteText = protection.offsite === 'success' ? 'copied' : protection.offsite === 'failed' ? 'failed' : '—';
      if (protection.attention) tr.className = 'needs-attention';
      tr.innerHTML = `<td>${escapeHtml(entry.sourceName)}</td><td>${escapeHtml(inst.member || '—')}</td><td><a href="#" data-select-instance="${escapeHtml(entry.sourceId)}" data-instance-name="${escapeHtml(inst.name)}" data-member="${escapeHtml(inst.member || '')}">${escapeHtml(inst.name)}</a></td><td>${escapeHtml(inst.type)}</td><td><span class="status-pill ${statusClass}">${escapeHtml(inst.status)}</span></td><td class="protection">${escapeHtml(shortTime(protection.lastSuccessAt))}</td><td class="protection">${escapeHtml(scheduleText)}</td><td class="protection">${escapeHtml(offsiteText)}</td>`;
      tbody.appendChild(tr);
    }
  }
}

async function loadInstances() {
  show($('#instances-error'), false);
  try {
    const { sources } = await api('GET', '/api/instances');
    renderInstances(sources);
  } catch (err) {
    $('#instances-error').textContent = err.message;
    show($('#instances-error'), true);
  }
}

function shortTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

function whereText(target) {
  if (target.type === 's3') return `${(target.config && target.config.bucket) || ''} @ ${(target.config && target.config.endpoint) || ''}`;
  if (target.type === 'sftp') return `${(target.config && target.config.username) || ''}@${(target.config && target.config.host) || ''}:${(target.config && target.config.path) || ''}`;
  return '';
}

function renderTargets() {
  const tbody = $('#targets-table tbody');
  tbody.innerHTML = '';
  for (const t of state.targets) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escapeHtml(t.name)}</td><td>${escapeHtml(t.type)}</td><td class="muted">${escapeHtml(whereText(t))}</td>
      <td><button type="button" data-test-target="${t.id}">Test</button> ${t.type==='s3'?`<button type="button" data-discover-target="${t.id}">Discover S3 archives</button>`:''} <button type="button" class="danger" data-delete-target="${t.id}">Delete</button></td>`;
    tbody.appendChild(tr);
  }
  for (const sel of [$('#schedule-target-select'), $('#manual-target-select'), $('#policy-target-select')]) {
    const current = sel.value;
    sel.innerHTML = '<option value="">Local only</option>' + state.targets.map((t) => `<option value="${t.id}">${escapeHtml(t.name)} (${escapeHtml(t.type)})</option>`).join('');
    sel.value = current; // keep the current selection if it still exists, else falls back to "Local only"
  }
}

async function loadTargets() {
  state.targets = (await api('GET', '/api/backup-targets')).targets;
  renderTargets();
}

let currentLock = null;
async function loadBackupLock() {
  if (!isAdmin()) return;
  try {
    const status = await api('GET', '/api/backup-safety');
    currentLock = status.blocked ? status.active : null;
    show($('#lock-section'), !!currentLock);
    if (currentLock) show($('#lock-form'), true);
    if (currentLock) $('#lock-summary').textContent = `Held since ${new Date(currentLock.startedAt).toLocaleString()} by the ${currentLock.instance} export on ${currentLock.host || 'an unknown host'}.`;
  } catch { show($('#lock-section'), false); }
}

async function loadNotificationConfig() {
  try {
    const { config } = await api('GET', '/api/notification-config');
    const form = $('#notification-form');
    form.elements.url.value = (config && config.url) || '';
    form.elements.flavor.value = (config && config.flavor) || 'generic';
    form.elements.authHeader.value = (config && config.authHeader) || '';
  } catch { /* leave the form blank */ }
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
  show($('#snapshots-section'), false);
}

function populateScheduleForm(schedule) {
  const form = $('#schedule-form');
  const s = schedule || { enabled: false, kind: 'daily', hour: 3, minute: 0, weekday: 0, retention: { keepLast: 0, keepDays: 0 } };
  const submit=form.querySelector('button[type=submit],button:not([type])');if(submit)submit.disabled=s.destinationMode==='s3';
  if(s.destinationMode==='s3'){ $('#schedule-error').textContent='This S3-only schedule is managed in Dashboard Protection. Use its reviewed workflow to change destinations.';show($('#schedule-error'),true);}
  form.elements.enabled.checked = !!s.enabled;
  form.elements.kind.value = s.kind || 'daily';
  form.elements.hour.value = s.hour ?? 3;
  form.elements.minute.value = s.minute ?? 0;
  form.elements.weekday.value = s.weekday ?? 0;
  form.elements.keepLast.value = (s.retention && s.retention.keepLast) ?? 0;
  form.elements.keepDays.value = (s.retention && s.retention.keepDays) ?? 0;
  form.elements.targetId.value = s.targetId || '';
  if (form.elements.portable) form.elements.portable.checked = !!s.portable;
}

function populateSnapshotScheduleForm(schedule) {
  const form = $('#snapshot-schedule-form');
  const s = schedule || { enabled: false, kind: 'hourly', hour: 3, minute: 0, weekday: 0, retention: { keepLast: 24, keepDays: 0 } };
  form.elements.enabled.checked = !!s.enabled;
  form.elements.kind.value = s.kind || 'hourly';
  form.elements.hour.value = s.hour ?? 3;
  form.elements.minute.value = s.minute ?? 0;
  form.elements.weekday.value = s.weekday ?? 0;
  form.elements.keepLast.value = (s.retention && s.retention.keepLast) ?? 24;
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
      <td><span class="status-pill ${r.status === 'success' ? 'success' : r.status === 'failed' ? 'failed' : ''}">${escapeHtml(r.status || '')}</span></td><td class="protection">${escapeHtml(r.remoteStatus === 'success' ? 'copied' : r.remoteStatus === 'failed' ? 'failed' : '—')}</td><td class="muted">${escapeHtml(r.startedAt || r.timestamp || '')}</td>
      <td>${r.file ? escapeHtml(r.file) : `<span class="error">${escapeHtml(r.error || '')}</span>`}</td>
      <td class="run-location"><div><strong>Local:</strong> ${escapeHtml(r.location?.local || 'Not recorded')}</div>
      <div class="muted">${escapeHtml(r.location?.availability || '')}</div>
      <div><strong>Off-site:</strong> ${escapeHtml(r.remoteDestination || (r.remoteStatus ? 'Destination not recorded for this run' : 'No off-site copy recorded'))}</div></td>
      <td class="muted">${escapeHtml(formatBytes(r.bytes))}</td>`;
    tbody.appendChild(tr);
  }
}

async function loadRuns() {
  const { runs } = await api('GET', '/api/backup-runs');
  renderRuns(runs);
  return runs;
}

// The create route now responds as soon as the run is recorded (fire-and-poll,
// same reason as Incus Control's own "Create Backup" button: a large backup's
// export + off-site upload can run well past any proxy's timeout, and blocking
// the response on it reports a false failure even when the backup goes on to
// succeed). Poll /api/backup-runs for this run's id until it's no longer
// 'running', then refresh the backups list so the finished backup appears.
async function pollRunUntilDone(runId, { sourceId, instance }) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const runs = await loadRuns();
    const run = runs.find((r) => r.id === runId);
    if (!run || !['running','queued'].includes(run.status)) break;
  }
  if (state.selectedSource?.id === sourceId && state.selectedInstance === instance) {
    const { backups } = await api('GET', `/api/sources/${sourceId}/instances/${encodeURIComponent(instance)}/backups`);
    renderBackups(backups, instance);
  }
}

function renderBackups(backups, instance) {
  const tbody = $('#backups-table tbody');
  tbody.innerHTML = '';
  for (const b of backups) {
    const tr = document.createElement('tr');
    const actions = canOperate()
      ? `<a href="/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(b.name)}/download">Download</a>
         <button type="button" class="danger" data-restore-backup="${b.name}">Restore</button>
         <button type="button" class="danger" data-delete-backup="${b.name}">Delete</button>`
      : '';
    tr.innerHTML = `<td>${escapeHtml(b.name)}</td><td class="muted">${escapeHtml(b.file || '')}</td><td class="muted">${escapeHtml(formatBytes(b.bytes))}</td><td class="muted">${escapeHtml(b.createdAt || '')}</td><td>${actions}</td>`;
    tbody.appendChild(tr);
  }
}

function renderSnapshots(snapshots) {
  const tbody = $('#snapshots-table tbody');
  tbody.innerHTML = '';
  for (const s of snapshots) {
    const tr = document.createElement('tr');
    const actions = canOperate()
      ? `<button type="button" class="danger" data-restore-snapshot="${escapeHtml(s.name)}">Restore</button>
         <button type="button" class="danger" data-delete-snapshot="${escapeHtml(s.name)}">Delete</button>`
      : '';
    tr.innerHTML = `<td>${escapeHtml(s.name)}</td><td class="muted">${escapeHtml(s.createdAt || '')}</td><td>${actions}</td>`;
    tbody.appendChild(tr);
  }
}

async function loadSnapshots(instance) {
  if (!state.selectedSource) return;
  $('#snapshots-source-name').textContent = state.selectedSource.name;
  show($('#snapshots-section'), true);
  show($('#snapshots-error'), false);
  try {
    const { snapshots } = await api('GET', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/snapshots`);
    renderSnapshots(snapshots);
    const { schedule } = await api('GET', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/snapshot-schedule`);
    populateSnapshotScheduleForm(schedule);
  } catch (err) {
    $('#snapshots-error').textContent = err.message;
    show($('#snapshots-error'), true);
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

$('#source-type-select').addEventListener('change', (e) => {
  for (const el of document.querySelectorAll('[data-source-fields]')) show(el, el.dataset.sourceFields === e.target.value);
});

$('#add-source-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  show($('#source-error'), false);
  const form = new FormData(e.target);
  const type = form.get('type');
  const body = type === 'docker'
    ? { name: form.get('name'), type, host: form.get('host'), port: form.get('port') || undefined, ca: form.get('ca') || undefined, clientCert: form.get('clientCert'), clientKey: form.get('clientKey') }
    : { name: form.get('name'), type, apiUrl: form.get('apiUrl'), fingerprint: form.get('fingerprint'), clientCert: form.get('clientCert'), clientKey: form.get('clientKey') };
  try {
    await withBusy(e.submitter, 'Adding…', () => api('POST', '/api/sources', body));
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

$('#instances-refresh').addEventListener('click', loadInstances);

// Clicking a listed instance is the whole point of the inventory: select its
// source and load its backups without ever having to type the name in.
$('#instances-table').addEventListener('click', (e) => {
  const sourceId = e.target.getAttribute?.('data-select-instance');
  if (!sourceId) return;
  e.preventDefault();
  selectSource(sourceId);
  const form = $('#load-instance-form');
  form.elements.instance.value = e.target.getAttribute('data-instance-name');
  state.selectedMember = e.target.getAttribute('data-member') || '';
  form.querySelector('button[type="submit"]:not([name="create"])').click();
});

$('#load-instance-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedSource) return;
  show($('#backups-error'), false);
  const form = new FormData(e.target);
  const instance = form.get('instance');
  const targetId = form.get('targetId') || null;
  const portable = form.get('portable') === 'on';
  const isCreate = e.submitter && e.submitter.name === 'create';
  const sourceId = state.selectedSource.id;
  try {
    let startedRunId = null;
    await withBusy(e.submitter, isCreate ? 'Starting backup…' : 'Loading…', async () => {
      if (isCreate) {
        const started = await api('POST', `/api/sources/${sourceId}/instances/${encodeURIComponent(instance)}/backups`, { targetId, portable });
        startedRunId = started.runId;
      }
      const { backups } = await api('GET', `/api/sources/${sourceId}/instances/${encodeURIComponent(instance)}/backups`);
      renderBackups(backups, instance);
      state.selectedInstance = instance;
      const { schedule } = await api('GET', `/api/sources/${sourceId}/instances/${encodeURIComponent(instance)}/backup-schedule`);
      populateScheduleForm(schedule);
      await loadSnapshots(instance);
    });
    if (isCreate) {
      await loadRuns();
      // Deliberately not awaited: the backup itself (export + optional
      // off-site upload) can run long past this handler's own return —
      // polling continues in the background and refreshes the backups
      // list on completion, same reasoning as the backend fix above.
      pollRunUntilDone(startedRunId, { sourceId, instance }).catch(() => {});
    }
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
      targetId: form.get('targetId') || null,
      portable: form.get('portable') === 'on',
    }));
  } catch (err) {
    $('#schedule-error').textContent = err.message;
    show($('#schedule-error'), true);
  }
});

$('#policy-source-select')?.addEventListener('change', (e) => loadPolicy(e.target.value));
$('#cluster-policy-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  show($('#policy-error'), false);
  const form = new FormData(e.target);
  const sourceId = form.get('sourceId');
  if (!sourceId) return;
  try {
    await withBusy(e.submitter, 'Saving…', () => api('PUT', `/api/sources/${sourceId}/backup-policy`, {
      enabled: form.get('enabled') === 'on',
      kind: form.get('kind'),
      hour: Number(form.get('hour')),
      minute: Number(form.get('minute')),
      keepLast: Number(form.get('keepLast')),
      keepDays: 0,
      weekday: 0,
      targetId: form.get('targetId') || null,
      portable: form.get('portable') === 'on',
    }));
    await loadInstances();
  } catch (err) {
    $('#policy-error').textContent = err.message;
    show($('#policy-error'), true);
  }
});

$('#snapshot-now-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedSource || !state.selectedInstance) return;
  show($('#snapshots-error'), false);
  try {
    await withBusy(e.submitter, 'Snapshotting…', () =>
      api('POST', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(state.selectedInstance)}/snapshots`));
    await loadSnapshots(state.selectedInstance);
  } catch (err) {
    $('#snapshots-error').textContent = err.message;
    show($('#snapshots-error'), true);
  }
});

$('#snapshot-schedule-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedSource || !state.selectedInstance) return;
  show($('#snapshot-schedule-error'), false);
  const form = new FormData(e.target);
  try {
    await withBusy(e.submitter, 'Saving…', () => api('PUT', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(state.selectedInstance)}/snapshot-schedule`, {
      enabled: form.get('enabled') === 'on',
      kind: form.get('kind'),
      hour: Number(form.get('hour')),
      minute: Number(form.get('minute')),
      weekday: Number(form.get('weekday')),
      keepLast: Number(form.get('keepLast')),
      keepDays: Number(form.get('keepDays')),
    }));
  } catch (err) {
    $('#snapshot-schedule-error').textContent = err.message;
    show($('#snapshot-schedule-error'), true);
  }
});

$('#snapshots-table').addEventListener('click', async (e) => {
  if (!state.selectedSource || !state.selectedInstance) return;
  const instance = state.selectedInstance;

  const restoreName = e.target.getAttribute?.('data-restore-snapshot');
  if (restoreName) {
    // Incus restores in place; Docker recreates the container and drops
    // volumes — the confirmation names exactly what will happen for this
    // source's type rather than one generic warning for both.
    const isDocker = state.selectedSource.type === 'docker';
    const msg = isDocker
      ? `Restore "${restoreName}"?\n\nThis will recreate "${instance}" on ${state.selectedSource.name} from this snapshot's committed image. Named volumes are NOT part of a snapshot and will not be restored. This cannot be undone.`
      : `Restore "${restoreName}"?\n\nThis restores "${instance}" on ${state.selectedSource.name} in place from this snapshot.`;
    if (!confirm(msg)) return;
    try {
      await withBusy(e.target, 'Restoring…', () =>
        api('POST', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/snapshots/${encodeURIComponent(restoreName)}/restore`));
      alert(`Restored "${instance}" from "${restoreName}".`);
    } catch (err) {
      alert(`Restore failed: ${err.message}`);
    }
    return;
  }

  const name = e.target.getAttribute?.('data-delete-snapshot');
  if (!name) return;
  if (!confirm(`Delete snapshot "${name}"? This cannot be undone.`)) return;
  await api('DELETE', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/snapshots/${encodeURIComponent(name)}`);
  await loadSnapshots(instance);
});

$('#target-type-select').addEventListener('change', (e) => {
  for (const el of document.querySelectorAll('[data-target-fields]')) show(el, el.dataset.targetFields === e.target.value);
});

$('#add-target-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  show($('#target-error'), false);
  const form = new FormData(e.target);
  const type = form.get('type');
  const config = type === 's3'
    ? { endpoint: form.get('s3_endpoint'), port: form.get('s3_port') || undefined, bucket: form.get('s3_bucket'), region: form.get('s3_region') || undefined, useSSL: form.get('s3_useSSL') === 'on' }
    : { host: form.get('sftp_host'), port: form.get('sftp_port') || undefined, path: form.get('sftp_path'), username: form.get('sftp_username') };
  const secret = type === 's3'
    ? { accessKey: form.get('s3_accessKey'), secretKey: form.get('s3_secretKey') }
    : { password: form.get('sftp_password') };
  try {
    await withBusy(e.submitter, 'Adding…', () => api('POST', '/api/backup-targets', { name: form.get('name'), type, config, secret }));
    e.target.reset();
    await loadTargets();
  } catch (err) {
    $('#target-error').textContent = err.message;
    show($('#target-error'), true);
  }
});

$('#targets-table').addEventListener('click', async (e) => {
  const discoverId=e.target.getAttribute?.('data-discover-target');
  if(discoverId){await withBusy(e.target,'Scanning…',async()=>{try{const result=await api('POST',`/api/backup-targets/${discoverId}/archives/discover`);alert(`${result.imported} archive records imported. Refresh Dashboard Protection to view them.`);}catch(err){alert(err.message);}});return;}
  const testId = e.target.getAttribute?.('data-test-target');
  if (testId) {
    await withBusy(e.target, 'Testing…', async () => {
      try { await api('POST', `/api/backup-targets/${testId}/test`); alert('Target reachable.'); }
      catch (err) { alert(`Target test failed: ${err.message}`); }
    });
    return;
  }
  const deleteId = e.target.getAttribute?.('data-delete-target');
  if (deleteId) {
    if (!confirm('Delete this target? Backups already copied there are not removed.')) return;
    await api('DELETE', `/api/backup-targets/${deleteId}`);
    await loadTargets();
  }
});

$('#lock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  show($('#lock-error'), false);
  $('#lock-status').textContent = '';
  if (!currentLock) return;
  const form = new FormData(e.target);
  try {
    await withBusy(e.submitter, 'Releasing…', () => api('POST', '/api/backup-safety/release', { leaseId: currentLock.leaseId, confirmInstance: form.get('confirmInstance'), note: form.get('note') }));
    e.target.reset();
    currentLock = null;
    show($('#lock-form'), false);
    $('#lock-summary').textContent = 'Lock released. Deferred backups retry within 15 minutes.';
  } catch (err) {
    $('#lock-error').textContent = err.message;
    show($('#lock-error'), true);
  }
});

$('#notification-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  show($('#notification-error'), false);
  $('#notification-status').textContent = '';
  const form = new FormData(e.target);
  const token = form.get('token');
  const body = { url: form.get('url'), flavor: form.get('flavor'), authHeader: form.get('authHeader') || '' };
  if (token) body.secret = { token };
  try {
    await withBusy(e.submitter, 'Saving…', () => api('PUT', '/api/notification-config', body));
    e.target.elements.token.value = '';
    $('#notification-status').textContent = 'Saved.';
  } catch (err) {
    $('#notification-error').textContent = err.message;
    show($('#notification-error'), true);
  }
});

$('#notification-test-btn').addEventListener('click', async () => {
  show($('#notification-error'), false);
  $('#notification-status').textContent = '';
  try {
    await withBusy($('#notification-test-btn'), 'Sending…', () => api('POST', '/api/notification-config/test'));
    $('#notification-status').textContent = 'Test sent.';
  } catch (err) {
    $('#notification-error').textContent = err.message;
    show($('#notification-error'), true);
  }
});

$('#refresh-runs-btn').addEventListener('click', () => loadRuns());

$('#backups-table').addEventListener('click', async (e) => {
  const instance = new FormData($('#load-instance-form')).get('instance');

  const restoreName = e.target.getAttribute?.('data-restore-backup');
  if (restoreName && state.selectedSource) {
    const restoreAs = prompt(`Restore "${restoreName}" as which instance?\n\nLeave "${instance}" to replace the live copy. A different name keeps it.`, instance);
    if (restoreAs === null || !restoreAs.trim()) return;
    const target = state.selectedSource.type === 'incus'
      ? prompt('Cluster node to restore onto. Leave blank and Incus chooses.', state.selectedMember || '')
      : '';
    if (target === null) return;
    const replacing = restoreAs.trim() === instance;
    if (replacing) {
      const sure = confirm(`Restore "${restoreName}"?\n\nThis will DELETE the current "${instance}" on ${state.selectedSource.name}${target ? ` and import it onto ${target}` : ''}. This cannot be undone.`);
      if (!sure) return;
    }
    try {
      await withBusy(e.target, 'Restoring… (large instances can take a while)', () =>
        api('POST', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(restoreName)}/restore`, { restoreAs: restoreAs.trim(), target: (target || '').trim(), replace: replacing }));
      alert(`Restored "${restoreAs.trim()}" from "${restoreName}".`);
    } catch (err) {
      alert(`Restore failed: ${err.message}`);
    }
    return;
  }

  const name = e.target.getAttribute?.('data-delete-backup');
  if (!name || !state.selectedSource) return;
  if (!confirm(`Delete backup "${name}"? This cannot be undone.`)) return;
  await api('DELETE', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups/${encodeURIComponent(name)}`);
  const { backups } = await api('GET', `/api/sources/${state.selectedSource.id}/instances/${encodeURIComponent(instance)}/backups`);
  renderBackups(backups, instance);
});

checkSession();
