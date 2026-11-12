import { $, api, escapeHtml } from './core.js';
import { appState } from './state.js';

let wired = false, generation = 0, controller = null, ageTimer = null, context = null, report = null;
const labels = { passed: 'Observed', warning: 'Needs review', unknown: 'Unknown', info: 'Information' };
const list = items => `<ul>${items.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;

function updateAge() {
  if (!report) return;
  const age = Date.now() - Date.parse(report.generatedAt);
  $('#maintenance-age').textContent = age >= 5 * 60 * 1000
    ? 'This preview is over five minutes old. Refresh before relying on it; conditions may have changed.'
    : 'Point-in-time preview. Refresh immediately before maintenance; live conditions can change.';
  $('#maintenance-age').classList.toggle('maintenance-stale', age >= 5 * 60 * 1000);
}

function renderReport() {
  $('#maintenance-content').innerHTML = `
    <p class="maintenance-summary">${escapeHtml(report.summary)}</p>
    <p><strong>Intended action:</strong> ${escapeHtml(report.intendedAction)}</p>
    <p class="muted">Collected ${escapeHtml(new Date(report.generatedAt).toLocaleString())}. ${report.includeInferred ? 'Inferred impact paths included.' : 'Inferred impact paths excluded.'}</p>
    <section><h3>Readiness checks</h3><div class="maintenance-checks">${report.checks.map(check => `
      <article class="maintenance-check ${check.status}" data-maintenance-check="${escapeHtml(check.id)}"><h4>${escapeHtml(check.label)} <span>${labels[check.status] || 'Unknown'}</span></h4><p>${escapeHtml(check.detail)}</p></article>`).join('')}</div></section>
    <section><h3>Workload baseline (${report.workloads.length})</h3>${report.workloads.length ? list(report.workloads.map(item => `${item.name}: ${item.baselineStatus || 'Unknown'} · host ${item.location || 'standalone or unknown'}`)) : '<p>No workloads discovered. Missing inventory or placement can understate this list.</p>'}</section>
    <section><h3>Potential dependents (${report.dependents.length})</h3><p>${report.loadedInventoryComplete ? 'Loaded source inventory is available; undeclared dependencies can still be missing.' : 'Inventory is incomplete. This list may understate impact.'}</p>
      ${report.dependents.length ? `<ul class="maintenance-impact">${report.dependents.map(item => `<li><strong>${escapeHtml(item.name)}</strong> · ${escapeHtml(item.type)} · ${escapeHtml(item.evidence)}${item.known ? '' : ' · details unknown'}
        <small>${item.path.map(edge => `${escapeHtml(edge.from)} → ${escapeHtml(edge.to)}: ${escapeHtml(edge.relationship)} (${escapeHtml(edge.evidence)})`).join('<br>')}</small></li>`).join('')}</ul>` : '<p>No dependents discovered within this preview. This is not proof that none exist.</p>'}</section>
    <section><h3>Reported recovery information</h3><p>Source: ${escapeHtml(report.recovery.status)}. Archive freshness uses a ${report.recovery.referenceHours}-hour planning reference, not your recovery policy. Restore success remains unverified.</p>
      ${report.recovery.workloads.length ? `<ul>${report.recovery.workloads.map(item => `<li><strong>${escapeHtml(item.name)}</strong> · ${escapeHtml(item.state)}${item.latestBackupAt ? ` · ${escapeHtml(new Date(item.latestBackupAt).toLocaleString())}` : ''}<p>${escapeHtml(item.detail)}</p></li>`).join('')}</ul>` : '<p>No workload recovery records to assess.</p>'}</section>
    <section><h3>Uncertainties to resolve</h3>${list(report.uncertainties)}</section>
    ${['admin','operator'].includes(document.body.dataset.role) ? `<section><h3>Continue with a reviewed action</h3><p>Each option collects a fresh action review and opens the existing confirmation. Checklist ticks do not authorize actions.</p><div class="maintenance-actions">${report.target.type === 'instance' ? '<button type="button" data-maintenance-action="stop">Review stop…</button><button type="button" data-maintenance-action="restart">Review restart…</button>' : document.body.dataset.role === 'admin' && report.target.id !== 'host:standalone' ? '<button type="button" data-maintenance-action="evacuate">Review evacuation…</button>' : '<p>Standalone host shutdown has no action in this workflow. Use your independent host controls.</p>'}</div></section>` : ''}
    <section><h3>Maintenance checklist</h3>${report.checklist.map((phase, phaseIndex) => `<fieldset><legend>${escapeHtml(phase.phase)}</legend>${phase.items.map((item, index) => `<label class="maintenance-task"><input type="checkbox" data-maintenance-task="${phaseIndex}:${index}" /><span>${escapeHtml(item)}</span></label>`).join('')}</fieldset>`).join('')}</section>
  `;
  $('#maintenance-content').querySelectorAll('[data-maintenance-action]').forEach(button => button.addEventListener('click', async () => {
    if (!context || !report) return;
    const target = report.target, serverId = context.serverId, action = button.dataset.maintenanceAction;
    $('#maintenance-dialog').close();
    if (action === 'evacuate') { const { memberAction } = await import('./cluster.js'); memberAction(target.name, action, { serverId }); }
    else { const { openProtectedAction } = await import('./actions.js'); openProtectedAction(target.name, action, { serverId }); }
  }));
  updateAge();
}

async function refreshPreview() {
  if (!context || !$('#maintenance-dialog').open) return;
  const target = { ...context }, request = ++generation;
  controller?.abort(); controller = new AbortController();
  report = null;
  $('#maintenance-content').replaceChildren();
  $('#maintenance-age').textContent = '';
  $('#maintenance-status').textContent = 'Collecting fresh topology and reported recovery information…';
  $('#maintenance-refresh').disabled = true;
  $('#maintenance-download').disabled = true;
  $('#maintenance-doctor').disabled = true;
  try {
    const result = await api('GET', `/api/servers/${encodeURIComponent(target.serverId)}/topology/maintenance-plan?nodeId=${encodeURIComponent(target.nodeId)}&includeInferred=${target.includeInferred}`, undefined,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]) });
    if (request !== generation || !$('#maintenance-dialog').open) return;
    if (appState.currentServer !== target.serverId) throw new Error('The selected environment changed. Close this preview and select the resource again.');
    if (result?.schemaVersion !== 1 || result.readOnly !== true || result.target?.id !== target.nodeId || result.server?.id !== target.serverId) throw new Error('The maintenance preview did not match the selected resource. Refresh the map and retry.');
    report = result;
    $('#maintenance-status').textContent = 'Preview collected. Review all uncertainties before proceeding with separate management controls.';
    renderReport();
    $('#maintenance-download').disabled = false;
    $('#maintenance-doctor').disabled = false;
  } catch (error) {
    if (request === generation && $('#maintenance-dialog').open) $('#maintenance-status').textContent = `Unable to collect preview: ${error.message}`;
  } finally { if (request === generation) $('#maintenance-refresh').disabled = false; }
}

function wireMaintenance() {
  if (wired) return;
  wired = true;
  $('#maintenance-close').addEventListener('click', () => $('#maintenance-dialog').close());
  $('#maintenance-dialog').addEventListener('close', () => {
    if ($('#maintenance-dialog').open) return;
    generation++; controller?.abort(); clearInterval(ageTimer); ageTimer = null; report = null; context = null;
    $('#maintenance-content').replaceChildren();
  });
  $('#maintenance-refresh').addEventListener('click', refreshPreview);
  $('#maintenance-doctor').addEventListener('click', async () => {
    if (!report || !context) return;
    const options = { serverId: context.serverId, ...(report.target.type === 'instance' ? { instanceName: report.target.name } : {}) };
    $('#maintenance-dialog').close();
    const { openConnectionDoctor } = await import('./connectionDoctor.js'); openConnectionDoctor(options);
  });
  $('#maintenance-download').addEventListener('click', () => {
    if (!report) return;
    const checked = new Set([...$('#maintenance-content').querySelectorAll('[data-maintenance-task]:checked')].map(input => input.dataset.maintenanceTask));
    const exportReport = { ...report, exportedAt: new Date().toISOString(), checklistNotes: 'Completion marks are user-reported notes, not automated verification.',
      checklist: report.checklist.map((phase, phaseIndex) => ({ phase: phase.phase, items: phase.items.map((text, index) => ({ text, userChecked: checked.has(`${phaseIndex}:${index}`) })) })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(exportReport, null, 2) + '\n'], { type: 'application/json' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'maintenance-plan.json'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

export function openMaintenancePlan({ serverId = appState.currentServer, nodeId, label, includeInferred = false }) {
  if (serverId !== appState.currentServer) return;
  wireMaintenance();
  if ($('#maintenance-dialog').open) $('#maintenance-dialog').close();
  context = { serverId, nodeId, includeInferred };
  const server = appState.servers.find(server => server.id === context.serverId);
  $('#maintenance-target').textContent = `${server?.name || 'Selected environment'} · ${label}`;
  $('#maintenance-dialog').showModal();
  clearInterval(ageTimer); ageTimer = setInterval(updateAge, 15000);
  refreshPreview();
}
