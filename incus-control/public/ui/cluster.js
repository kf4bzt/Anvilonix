import { reviewMaintenanceAction } from './maintenanceActionReview.js';
import { cephMigrationBlock } from '../cephMigrationBlock.js';
import { appState } from './state.js';
import { $, alertDialog, api, confirmDialog, escapeHtml, promptDialog } from './core.js';
import { selectedInstances } from './state.js';
import { summarizeBulkResults, updateBulkBar } from './bulk.js';
import { logEvent, toast } from './feedback.js';
import { loadServers } from './dashboard.js';
import { dashboardPoller } from './widgets.js';
import { setActiveNav } from './nav.js';

export function showCluster() {
  if (!appState.currentServer) { alertDialog('Select a server first.'); return; }
  appState.activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode', 'fleet-mode', 'jarvis-mode');
  main.classList.add('cluster-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#cluster-view').classList.remove('hidden');
  $('.topbar .eyebrow').textContent = 'Infrastructure workspace';
  $('.topbar h1').textContent = 'Cluster';
  setActiveNav('nav-cluster');
  dashboardPoller.poke();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadCluster();
}

const CLUSTER_WARNING = '<div class="cluster-warning" role="note">⚠️ <strong>Destructive operations.</strong> Enabling clustering, joining a host, and removing a member all reconfigure real Incus hosts and can cause data loss. Back up and test on non-production hosts first.</div>';

async function loadCluster() {
  const view = $('#cluster-view');
  view.innerHTML = '<p class="muted">Loading cluster…</p>';
  let data;
  try { data = await api('GET', `/api/servers/${appState.currentServer}/cluster`); }
  catch (e) {
    const isAdmin = document.body.dataset.role === 'admin';
    view.innerHTML = `${CLUSTER_WARNING}<div class="cluster-head"><h2>Cluster</h2></div><p class="error">Could not reach this environment: ${escapeHtml(e.message)}</p>${isAdmin ? '<button class="ghost" id="cluster-refresh-fp" type="button">Refresh fingerprint</button><p class="muted">If you just enabled clustering or the host certificate changed, refresh the pinned fingerprint.</p>' : ''}<button class="ghost" id="cluster-recovery-link" type="button">See recovery steps</button>`;
    $('#cluster-refresh-fp')?.addEventListener('click', refreshFingerprint);
    $('#cluster-recovery-link')?.addEventListener('click', openClusterRecovery);
    return;
  }
  if (!data.enabled) {
    appState.clusterMembers = [];
    const isAdmin = document.body.dataset.role === 'admin';
    view.innerHTML = `${CLUSTER_WARNING}<div class="cluster-head"><h2>Cluster</h2></div><p class="muted">This server is a standalone Incus host (clustering is not enabled).</p>${isAdmin ? '<button class="primary" id="cluster-enable-btn" type="button">Enable clustering…</button>' : ''}`;
    $('#cluster-enable-btn')?.addEventListener('click', openEnableCluster);
    return;
  }
  appState.clusterMembers = data.members || [];
  const isAdmin = document.body.dataset.role === 'admin';
  const counts = {};
  for (const inst of appState.currentInstances) { const h = inst.host || ''; counts[h] = (counts[h] || 0) + 1; }
  const clusterMemberHost = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
  // Fixed 85/95 bands mirroring the member pressure alert rules' own defaults (lib/alertRules.js
  // memberMemoryPressure/memberStoragePressure), so a card's color matches what would actually
  // fire an alert — this is a glance-level visual cue, not a live read of a server's own
  // (possibly customized) threshold, which would need an extra API call per card render.
  const pctSeverity = (pct) => (pct >= 95 ? 'risk' : pct >= 85 ? 'warn' : 'good');
  const cards = appState.clusterMembers.map((m) => {
    const memPct = m.memoryTotal ? Math.round((m.memoryUsed / m.memoryTotal) * 100) : 0;
    const storagePct = m.storageTotal ? Math.round((m.storageUsed / m.storageTotal) * 100) : null;
    const online = m.status === 'Online';
    const actions = isAdmin
      ? `<div class="cluster-actions"><button class="ghost compact" data-evac="${escapeHtml(m.name)}">Evacuate</button><button class="ghost compact" data-restore="${escapeHtml(m.name)}">Restore</button><button class="ghost compact danger" data-remove="${escapeHtml(m.name)}">Remove</button></div>`
      : '';
    const cpuRow = m.cpuModel ? `<div><span>CPU</span><strong>${escapeHtml(m.cpuModel)}</strong></div>` : '';
    const storageRow = storagePct == null ? '' : `<div><span>Storage</span><strong class="${pctSeverity(storagePct)}">${storagePct}%</strong></div>`;
    return `<article class="cluster-card"><header><h3>${escapeHtml(m.name)}</h3><span class="fleet-dot ${online ? 'good' : 'risk'}"></span></header><div class="fleet-metrics"><div><span>Status</span><strong>${escapeHtml(m.status)}</strong></div><div><span>Roles</span><strong>${escapeHtml(m.roles.join(', ') || '—')}</strong></div><div><span>Instances</span><strong>${Number(counts[m.name] || 0)}</strong></div><div><span>CPU threads</span><strong>${Number(m.cpuThreads)}</strong></div>${cpuRow}<div><span>Memory</span><strong class="${pctSeverity(memPct)}">${memPct}%</strong></div>${storageRow}<div><span>Incus version</span><strong>${escapeHtml(m.incusVersion || 'unknown')}</strong></div><div><span>IP address</span><strong>${escapeHtml(clusterMemberHost(m.url) || 'unknown')}</strong></div></div>${actions}</article>`;
  }).join('');
  view.innerHTML = `${CLUSTER_WARNING}<div class="cluster-head"><div><p class="eyebrow">Infrastructure workspace</p><h2>Cluster · ${appState.clusterMembers.length} members</h2></div>${isAdmin ? '<button class="ghost" id="cluster-add-member" type="button">+ Add member</button><button class="ghost" id="cluster-refresh-fp" type="button">Refresh fingerprint</button>' : ''}<button class="ghost" id="cluster-recovery-btn" type="button">Cluster recovery</button><button class="ghost" id="cluster-refresh" type="button">↻ Refresh</button></div><div class="fleet-grid">${cards}</div>`;
  $('#cluster-refresh')?.addEventListener('click', loadCluster);
  $('#cluster-add-member')?.addEventListener('click', openAddMember);
  $('#cluster-refresh-fp')?.addEventListener('click', refreshFingerprint);
  $('#cluster-recovery-btn')?.addEventListener('click', openClusterRecovery);
  document.querySelectorAll('[data-evac]').forEach((b) => b.addEventListener('click', () => memberAction(b.dataset.evac, 'evacuate')));
  document.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', () => memberAction(b.dataset.restore, 'restore')));
  document.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => removeMember(b.dataset.remove)));
}

export async function memberAction(member, action, { serverId = appState.currentServer } = {}) {
  if (serverId !== appState.currentServer) return;
  const review = action === 'evacuate' ? await reviewMaintenanceAction({ serverId, nodeId: `host:${encodeURIComponent(member)}`, action }) : null;
  if ((action === 'evacuate' && !review) || serverId !== appState.currentServer) return;
  const lastMember = action === 'evacuate' && isLastAvailableMember(member);
  if (lastMember || review?.lastMember) {
    if (!(await confirmEvacuateLastMember(member))) return;
  } else if (!(await confirmDialog(`${action === 'evacuate' ? 'Evacuate' : 'Restore'} member ${member}?`))) {
    return;
  }
  try {
    if (serverId !== appState.currentServer) throw new Error('The selected environment changed. Review this action again.');
    const result = await api('POST', `/api/servers/${encodeURIComponent(serverId)}/cluster/members/${encodeURIComponent(member)}/${action}`, review ? { maintenanceReviewToken: review.reviewToken, ...(review.lastMember ? { confirmMember: member } : {}) } : undefined); toast(`${member} ${action} requested.`, 'success'); if (appState.currentServer === serverId) { await loadCluster(); if (result?.maintenanceRunId) { await import('./maintenanceHistory.js').then(({ openMaintenanceRun }) => openMaintenanceRun(serverId, result.maintenanceRunId)).catch(() => toast('Follow-up is recorded under Topology → Maintenance history.', 'info')); } } }
  catch (e) { toast(e.message, 'error'); if (e.maintenanceRunId && appState.currentServer === serverId) { await import('./maintenanceHistory.js').then(({ openMaintenanceRun }) => openMaintenanceRun(serverId, e.maintenanceRunId)).catch(() => toast('Follow-up is recorded under Topology → Maintenance history.', 'info')); } }
}

// Evacuating the last available member strands the cluster (nothing to migrate to and
// the panel may lose contact until it is restored) — require a typed confirmation.
function isLastAvailableMember(member) {
  const available = appState.clusterMembers.filter((m) => m.available);
  return available.length <= 1 && available.some((m) => m.name === member);
}

function confirmEvacuateLastMember(member) {
  const dialog = $('#evac-guard-dialog');
  const input = $('#evac-guard-input');
  const confirmBtn = $('#evac-guard-confirm');
  $('#evac-guard-copy').textContent = `This stops every instance on '${member}'. There is no other member to migrate them to, and the panel may lose contact with this environment until you restore it.`;
  input.value = '';
  confirmBtn.disabled = true;
  const onInput = () => { confirmBtn.disabled = input.value.trim() !== member; };
  input.addEventListener('input', onInput);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      input.removeEventListener('input', onInput);
      resolve(dialog.returnValue === 'confirm' && input.value.trim() === member);
    }, { once: true });
    dialog.showModal();
  });
}

function openClusterRecovery() { $('#cluster-recovery-dialog')?.showModal(); }

function openEnableCluster() {
  $('#cluster-enable-name').value = ''; $('#cluster-enable-addr').value = ''; $('#cluster-enable-confirm').value = '';
  $('#cluster-enable-error').textContent = '';
  const go = $('#cluster-enable-go'); go.disabled = true;
  $('#cluster-enable-confirm').oninput = (e) => { go.disabled = e.target.value.trim() !== 'enable'; };
  go.onclick = doEnableCluster;
  $('#cluster-enable-cancel').onclick = () => $('#cluster-enable-dialog').close();
  $('#cluster-enable-dialog').showModal();
}
async function doEnableCluster() {
  const serverName = $('#cluster-enable-name').value.trim();
  const httpsAddress = $('#cluster-enable-addr').value.trim();
  try {
    const res = await api('POST', `/api/servers/${appState.currentServer}/cluster/enable`, { serverName, httpsAddress });
    $('#cluster-enable-dialog').close();
    if (res.fingerprintError) toast(`Clustering enabled, but the new certificate could not be read (${res.fingerprintError}). Use “Refresh fingerprint” once the cluster is reachable.`, 'error');
    else toast('Clustering enabled — this environment was updated automatically.', 'success');
    await loadServers(appState.currentServer); // pick up the updated apiUrl/fingerprint
    await loadCluster();
  } catch (e) { $('#cluster-enable-error').textContent = e.message; }
}

async function refreshFingerprint() {
  if (!(await confirmDialog('Re-read this environment’s certificate fingerprint and update the pinned value? Only do this if you trust the current network path to the host.'))) return;
  try {
    const r = await api('POST', `/api/servers/${appState.currentServer}/refresh-fingerprint`);
    toast(`Fingerprint refreshed (${r.fingerprint.slice(0, 12)}…).`, 'success');
    await loadServers(appState.currentServer);
    await loadCluster();
  } catch (e) { toast(e.message, 'error'); }
}
async function openAddMember() {
  const name = await promptDialog('New member name (the host that will join):');
  if (!name) return;
  doAddMember(name.trim());
}
async function doAddMember(name) {
  try {
    const res = await api('POST', `/api/servers/${appState.currentServer}/cluster/members`, { serverName: name });
    const token = typeof res.token === 'string' ? res.token : JSON.stringify(res.token, null, 2);
    $('#cluster-join-token').value = token;
    $('#cluster-join-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(token); toast('Token copied.', 'success'); }
      catch { toast('Your browser blocked clipboard access — select and copy the token manually.', 'error'); }
    };
    $('#cluster-join-close').onclick = () => $('#cluster-join-dialog').close();
    $('#cluster-join-dialog').showModal();
  } catch (e) { toast(e.message, 'error'); }
}
async function removeMember(member, force = false) {
  const message = force
    ? `Force-remove member ${member}? This does NOT evacuate its instances and can lose data on that member.`
    : `Remove member ${member} from the cluster? Evacuate it first if it still runs instances.`;
  if (!(await confirmDialog(message))) return;
  const url = `/api/servers/${appState.currentServer}/cluster/members/${encodeURIComponent(member)}${force ? '?force=1' : ''}`;
  try { await api('DELETE', url); toast(`${member} removed.`, 'success'); await loadCluster(); }
  catch (e) {
    if (!force && (await confirmDialog(`${e.message}\n\nForce-remove ${member} anyway? (skips evacuation)`))) return removeMember(member, true);
    toast(e.message, 'error');
  }
}

// Migrate one or more instances to a chosen cluster member — the row menu's "Move…" calls
// this with a single-item array, the bulk-action bar's "Migrate" button with however many
// instances are checked; both share the same dialog, target-member picker, and per-item
// move logic below.
export async function openMove(names) {
  $('#move-title').textContent = names.length > 1 ? `Migrate ${names.length} instances` : 'Migrate instance';
  const list = $('#move-list'); list.innerHTML = '';
  names.forEach((n) => { const li = document.createElement('li'); li.textContent = n; list.append(li); });
  const sel = $('#move-target'); sel.innerHTML = '';
  // Fetched directly here (not from the shared clusterMembers global) so the picker works
  // even if the human opens this without having visited the Cluster view first — and so the
  // load/CPU info is as fresh as possible at decision time, same reasoning as the
  // create-instance target picker.
  let members = [];
  try { const cluster = await api('GET', `/api/servers/${appState.currentServer}/cluster`); members = cluster.enabled ? (cluster.members || []) : []; } catch { members = []; }
  for (const m of members) {
    const o = document.createElement('option'); o.value = m.name;
    // Storage %, not just CPU model: a migration target that's out of space fails with a
    // cryptic Incus "no space left on device" error at move time — showing it here lets a
    // human catch that before triggering the move, not after.
    const storagePct = m.storageTotal ? Math.round((m.storageUsed / m.storageTotal) * 100) : null;
    const bits = [m.cpuModel, storagePct == null ? '' : `${storagePct}% storage`].filter(Boolean);
    o.textContent = bits.length ? `${m.name} — ${bits.join(', ')}` : m.name;
    sel.append(o);
  }
  const verb = names.length > 1 ? 'Stopped instances relocate; running instances attempt live migration.' : 'Stopped instances relocate; a running instance attempts live migration.';
  $('#move-msg').textContent = verb;
  $('#move-go').disabled = !members.length;
  if (!members.length) $('#move-msg').textContent = 'This server has no other cluster members to migrate to.';
  let health = null;
  try { health = await api('GET', `/api/servers/${appState.currentServer}/ceph/health`); } catch { health = null; }
  const block = cephMigrationBlock(health);
  if (block.blocked) {
    $('#move-go').disabled = true;
    $('#move-msg').textContent = block.reason;
  }
  $('#move-go').onclick = () => doMove(names);
  $('#move-cancel').onclick = () => $('#move-dialog').close();
  $('#move-dialog').showModal();
}
async function doMove(names) {
  const target = $('#move-target').value;
  $('#move-dialog').close();
  const results = [];
  for (const name of names) {
    try { await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(name)}/move`, { target }); results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, error: e.message }); logEvent(`Migrate ${name} to ${target} failed: ${e.message}`, 'error'); }
  }
  const summary = summarizeBulkResults(results);
  toast(`Migrate to ${target}: ${summary.message}`, summary.failed ? 'error' : 'success', 'Migration');
  logEvent(`Migrate to ${target}: ${summary.message}`, summary.failed ? 'error' : 'success');
  if (names.length > 1) {
    selectedInstances.clear();
    const selectAll = $('#select-all-instances'); if (selectAll) selectAll.checked = false;
    updateBulkBar();
  }
  await dashboardPoller.poke({ force: true });
}

export function wireCluster() {
  $('#cluster-recovery-dialog')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-copy-target]');
    if (!btn) return;
    const pre = document.getElementById(btn.dataset.copyTarget);
    if (!pre) return;
    if (!navigator.clipboard) { toast('Your browser blocked clipboard access — select and copy manually.', 'error'); return; }
    navigator.clipboard.writeText(pre.textContent).then(() => toast('Copied', 'success')).catch(() => toast('Your browser blocked clipboard access — select and copy manually.', 'error'));
  });
}
