import { appState } from './state.js';
import { $, alertDialog, api, escapeHtml, fmtBytes } from './core.js';
import { loadRecommendationStates, switchDashboardServer } from './dashboard.js';
import { dashboardPoller, refreshForServerChange } from './widgets.js';
import { setActiveNav, showDashboard } from './nav.js';
import { centerMeta } from './centerMeta.js';
import { loadAuditCenter, renderOperationsCenter } from './operations.js';
import { loadGitopsCenter, loadUpdatesCenter } from './updatesGitops.js';
import { loadHealthCenter, loadImageCenter, loadResourceCenter, renderCenterActivity, loadLoadBalancersCenter, loadForwardsCenter, loadTopologyCenter } from './centers.js';

export function showFleet() {
  appState.activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode', 'cluster-mode', 'jarvis-mode');
  main.classList.add('fleet-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#fleet-view').classList.remove('hidden');
  $('.topbar .eyebrow').textContent = 'Fleet overview';
  $('.topbar h1').textContent = 'Fleet Overview';
  setActiveNav('nav-fleet');
  dashboardPoller.poke();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadFleet();
}

export function showJarvisView() {
  appState.activeCenter = null;
  const main = document.querySelector('.workspace main');
  main.classList.remove('center-mode', 'workload-mode', 'recovery-mode', 'fleet-mode', 'cluster-mode');
  main.classList.add('jarvis-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#jarvis-view').classList.remove('hidden');
  const panel = $('#jarvis-panel');
  panel.classList.add('embedded', 'open');
  $('#jarvis-view').appendChild(panel);
  $('.topbar .eyebrow').textContent = 'Ask Jarvis';
  $('.topbar h1').textContent = 'Jarvis';
  setActiveNav('nav-jarvis');
  dashboardPoller.poke();
  $('#jarvis-launcher')?.classList.add('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  $('#jarvis-input')?.focus();
}

// Fleet-wide totals rendered as its own card, styled identically to the per-server
// fleet-card entries (same header/fleet-metrics structure) rather than the Dashboard's
// center-card/bar style, so it reads as one more card in the grid, not a different widget.
// No "CPU used" figure exists — Incus never exposes live host CPU utilization, only
// thread/core counts — so CPU is a plain capacity number, not a used/total pair like
// memory and storage.
function fleetCapacityCardHtml(t) {
  const memPct = t.memoryTotal ? Math.round((t.memoryUsed / t.memoryTotal) * 100) : 0;
  const storPct = t.storageTotal ? Math.round((t.storageUsed / t.storageTotal) * 100) : 0;
  return `<article class="fleet-card fleet-capacity-card"><header><h3>Total Fleet Capacity</h3><span class="fleet-dot good"></span></header><div class="fleet-metrics"><div><span>Memory</span><strong>${fmtBytes(t.memoryUsed || 0)} / ${fmtBytes(t.memoryTotal || 0)} (${memPct}%)</strong></div><div><span>Storage</span><strong>${fmtBytes(t.storageUsed || 0)} / ${fmtBytes(t.storageTotal || 0)} (${storPct}%)</strong></div><div><span>CPU threads</span><strong>${Number(t.cpuThreads || 0)} available</strong></div></div></article>`;
}
function fleetHealthCardHtml(t) {
  const alerts = t.alerts || { total: 0, critical: 0, warning: 0 };
  const alertsText = alerts.total ? `${alerts.total} active${alerts.critical ? ` (${alerts.critical} critical)` : ''}` : 'None active';
  const dotClass = alerts.critical ? 'risk' : alerts.warning ? 'warn' : 'good';
  const conf = t.confidence;
  const confText = conf == null ? '—' : `${conf.score}% (${escapeHtml(conf.label || '')})`;
  const outdated = Number(t.outdatedServers || 0);
  const updatesText = outdated ? `${outdated} server${outdated === 1 ? '' : 's'} outdated` : 'All up to date';
  return `<article class="fleet-card fleet-health-card"><header><h3>Fleet Health</h3><span class="fleet-dot ${dotClass}"></span></header><div class="fleet-metrics"><div><span>Active alerts</span><strong>${escapeHtml(alertsText)}</strong></div><div><span>Confidence</span><strong>${confText}</strong></div><div><span>Updates</span><strong>${escapeHtml(updatesText)}</strong></div></div></article>`;
}
// Read-only — Anvilonix Backups is the source of truth and the place to
// actually create/restore/manage backups now (Phase 6 of that project
// retired this dashboard's own backup UI in favor of linking out there).
function backupStatusSectionHtml(status) {
  // publicUrl is static config, present even when Anvilonix is unreachable —
  // exactly when a human most wants a link to go look directly, rather than
  // only appearing once everything's already working.
  const openLink = status && status.publicUrl
    ? `<a class="ghost" href="${escapeHtml(status.publicUrl)}" target="_blank" rel="noopener">Open Anvilonix Backups →</a>`
    : '';
  if (!status || !status.reachable) {
    return `<div class="fleet-head"><div><p class="eyebrow">Backup Server</p><h2>Anvilonix Backups</h2></div>${openLink}</div><p class="muted">Anvilonix Backups is not reachable or not configured.</p>`;
  }
  const storage = status.storage || { bytesUsed: 0, backupCount: 0 };
  const cards = (status.resources || []).map((r) => {
    const last = r.lastRun;
    const dotClass = last ? (last.status === 'success' ? 'good' : 'risk') : 'warn';
    const lastText = last ? `${last.status} · ${new Date(last.finishedAt || last.startedAt).toLocaleString()}` : 'No scheduled run yet';
    const nextText = r.schedule && r.schedule.enabled && r.schedule.nextDueAt ? new Date(r.schedule.nextDueAt).toLocaleString() : 'Not scheduled';
    const label = r.serverName ? `${r.serverName} / ${r.instance}` : `${r.sourceName} / ${r.instance}`;
    const latest = r.latestBackup || {};
    return `<article class="fleet-card" data-backup-source="${escapeHtml(r.sourceId)}"><header><h3>${escapeHtml(label)}</h3><span class="fleet-dot ${dotClass}"></span></header><div class="fleet-metrics"><div><span>Latest backup</span><strong>${fmtBytes(latest.bytes || 0)} · ${latest.createdAt ? new Date(latest.createdAt).toLocaleString() : '—'}</strong></div><div><span>Backups kept</span><strong>${Number(r.backupCount || 0)}</strong></div><div><span>Last scheduled run</span><strong>${escapeHtml(lastText)}</strong></div><div><span>Next scheduled</span><strong>${escapeHtml(nextText)}</strong></div></div></article>`;
  }).join('');
  const grid = cards || '<p class="muted">No backups yet.</p>';
  return `<div class="fleet-head"><div><p class="eyebrow">Backup Server</p><h2>Anvilonix Backups</h2></div><div class="fleet-totals"><span>${fmtBytes(storage.bytesUsed)} used</span><span>${Number(storage.backupCount || 0)} backups</span></div>${openLink}</div><div class="fleet-grid">${grid}</div>`;
}

async function loadFleet() {
  const view = $('#fleet-view');
  view.innerHTML = '<p class="muted">Loading fleet…</p>';
  let data;
  try { data = await api('GET', '/api/overview'); }
  catch (e) { view.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`; return; }
  let backupStatus = null;
  try { backupStatus = await api('GET', '/api/backup-status'); } catch { backupStatus = null; }
  const t = data.totals || { servers: 0, instances: 0, running: 0, cpuThreads: 0, memoryUsed: 0, memoryTotal: 0, storageUsed: 0, storageTotal: 0 };
  const capacityCard = (data.servers || []).length ? fleetCapacityCardHtml(t) + fleetHealthCardHtml(t) : '';
  const cards = (data.servers || []).map((s) => {
    if (!s.reachable) {
      return `<article class="fleet-card unreachable" data-fleet-server="${escapeHtml(s.id)}"><header><h3>${escapeHtml(s.name)}</h3><span class="fleet-dot risk"></span></header><p class="muted">Unreachable</p></article>`;
    }
    const memPct = s.memoryTotal ? Math.round((s.memoryUsed / s.memoryTotal) * 100) : 0;
    const conf = s.confidence || {};
    const cluster = s.cluster?.enabled
      ? `<div><span>Cluster</span><strong>${s.cluster.availableCount}/${s.cluster.memberCount} members${s.cluster.worstMemberMemoryPct == null ? '' : ` · worst ${s.cluster.worstMemberMemoryPct}% mem`}</strong></div>`
      : '';
    return `<article class="fleet-card" data-fleet-server="${escapeHtml(s.id)}"><header><h3>${escapeHtml(s.name)}</h3><span class="fleet-dot good"></span></header><div class="fleet-metrics"><div><span>Instances</span><strong>${s.instances.total} / ${s.instances.running} running</strong></div><div><span>CPU threads</span><strong>${escapeHtml(String(s.cpuThreads ?? '—'))}</strong></div><div><span>Memory</span><strong>${memPct}%</strong></div><div><span>Worst pool</span><strong>${s.worstPoolPct == null ? '—' : `${s.worstPoolPct}%`}</strong></div><div><span>Confidence</span><strong>${conf.score == null ? '—' : `${conf.score}% (${escapeHtml(conf.label || '')})`}</strong></div>${cluster}</div></article>`;
  }).join('');
  const grid = capacityCard || cards ? `${capacityCard}${cards}` : '<p class="muted">No servers registered.</p>';
  view.innerHTML = `<div class="fleet-head"><div><p class="eyebrow">Infrastructure workspace</p><h2>Fleet Overview</h2></div><div class="fleet-totals"><span>${Number(t.servers)} servers</span><span>${Number(t.instances)} instances</span><span>${Number(t.running)} running</span>${t.clusters ? `<span>${Number(t.clusters)} clustered</span>` : ''}</div><button class="ghost" id="fleet-refresh" type="button">↻ Refresh</button></div><div class="fleet-grid">${grid}</div><div class="fleet-backup-section">${backupStatusSectionHtml(backupStatus)}</div>`;
  const refresh = $('#fleet-refresh'); if (refresh) refresh.addEventListener('click', loadFleet);
  document.querySelectorAll('[data-fleet-server]').forEach((card) => card.addEventListener('click', () => selectFleetServer(card.dataset.fleetServer)));
}

async function selectFleetServer(id) {
  if (!id) return;
  switchDashboardServer(id);
  const sel = $('#server-select'); if (sel) sel.value = id;
  showDashboard();
  refreshForServerChange();
  await loadRecommendationStates();
}

export async function openCenter(kind) {
  if (kind !== 'audit' && kind !== 'updates' && kind !== 'gitops' && !appState.currentServer) { alertDialog('Select a server first.'); return; }
  // Preserve the graph and its interaction handlers before clearing center panels.
  const topologyView = $('#topology-view');
  topologyView.classList.add('hidden');
  $('#operations-center').append(topologyView);
  appState.activeCenter = kind;
  const meta = centerMeta[kind];
  const main = document.querySelector('.workspace main');
  // Centers are focused operational workspaces. Dashboard workload summaries and
  // the instance table must never remain visible behind a Center.
  main.classList.remove('workload-mode', 'recovery-mode', 'fleet-mode', 'cluster-mode', 'jarvis-mode');
  main.classList.add('center-mode');
  [...main.children].forEach((el) => el.classList.add('hidden'));
  $('#operations-center').classList.remove('hidden');
  $('#center-title').textContent = meta.title; $('#center-eyebrow').textContent = meta.eyebrow; $('#center-description').textContent = meta.description;
  $('.topbar .eyebrow').textContent = meta.eyebrow; $('.topbar h1').textContent = meta.title;
  const navId = kind === 'images' ? 'browse-images' : kind === 'health' ? 'health-btn' : `nav-${kind}`; setActiveNav(navId);
  $('#tab-topology-map').classList.toggle('hidden', kind !== 'topology');
  document.querySelector('[data-center-tab="activity"]').textContent = kind === 'topology' ? 'Maintenance history' : 'Activity';
  setCenterTab('overview');
  $('#tab-jarvis').classList.toggle('hidden', kind !== 'operations');
  $('#tab-gitops-audit').classList.toggle('hidden', kind !== 'gitops');
  ['center-overview','center-health','center-resources','center-activity','center-actions','center-jarvis','center-gitops-audit'].forEach((id) => { $('#'+id).innerHTML = '<div class="center-empty">Loading workspace…</div>'; });
  $('#center-health-label').textContent = 'Evaluating'; $('#center-health-score').textContent = '—';
  $('#center-recommendation-title').textContent = 'Reviewing this workspace'; $('#center-recommendation-text').textContent = 'Anvilonix is evaluating the available information.';
  $('#center-primary-action').classList.add('hidden');
  dashboardPoller.poke();
  try {
    if (kind === 'operations') await renderOperationsCenter();
    else if (kind === 'images') await loadImageCenter();
    else if (kind === 'health') await loadHealthCenter();
    else if (kind === 'audit') await loadAuditCenter();
    else if (kind === 'updates') await loadUpdatesCenter();
    else if (kind === 'gitops') await loadGitopsCenter();
    else if (kind === 'topology') await loadTopologyCenter();
    else if (kind === 'loadbalancers') await loadLoadBalancersCenter();
    else if (kind === 'forwards') await loadForwardsCenter();
    else await loadResourceCenter(kind);
  } catch (e) {
    ['center-overview','center-health','center-resources','center-jarvis'].forEach((id) => $('#'+id).innerHTML = `<div class="center-empty">Unable to load this workspace: ${escapeHtml(e.message)}</div>`);
    $('#center-health-label').textContent = 'Unavailable'; $('#center-health-score').textContent = '!';
  }
  if (kind !== 'operations') renderCenterActivity();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
export function setCenterTab(tab) {
  if (tab === 'map' && appState.activeCenter !== 'topology') return;
  $('.center-recommendation').classList.toggle('hidden', tab === 'map');
  document.querySelectorAll('[data-center-tab]').forEach((b) => b.classList.toggle('active', b.dataset.centerTab === tab));
  document.querySelectorAll('.center-panel').forEach((p) => p.classList.toggle('active', p.id === `center-${tab}`));
}
export function centerMetric(label, value, note='') { return `<article class="center-card"><span class="muted">${escapeHtml(label)}</span><strong class="big">${escapeHtml(value)}</strong><p>${escapeHtml(note)}</p></article>`; }
export function cephHealthCardHtml(h) {
  if (!h || !h.configured) return '';
  if (!h.reachable) {
    return `<article class="center-card center-wide"><h3>Ceph cluster health</h3><p class="error">Ceph endpoint unreachable: ${escapeHtml(h.error || 'unknown error')}</p></article>`;
  }
  const cls = h.overallStatus === 'HEALTH_OK' ? 'good' : h.overallStatus === 'HEALTH_WARN' ? 'warn' : 'risk';
  const poolRows = (h.pools || []).map((p) =>
    `<div class="status-row"><span class="status-key">${escapeHtml(p.name)}</span><span class="status-val">${fmtBytes(p.usedBytes)} / ${fmtBytes(p.totalBytes)} · ${p.pgNum} PGs</span></div>`
  ).join('') || '<p class="muted">No pools reported.</p>';
  return `<article class="center-card center-wide">
    <h3><span class="fleet-dot ${cls}"></span> Ceph cluster health — ${escapeHtml(h.overallStatus)}</h3>
    <div class="center-grid">${centerMetric('OSDs up', `${h.osds.up}/${h.osds.total}`, `${h.osds.in} in the cluster`)}${centerMetric('Placement groups', String(h.pgs.total), `${h.pgs.activeClean} active+clean`)}</div>
    <div class="status-list">${poolRows}</div>
  </article>`;
}
