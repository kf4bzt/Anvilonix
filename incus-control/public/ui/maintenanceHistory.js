import { $, api, escapeHtml } from './core.js';
import { appState } from './state.js';

let wired = false, context = null, run = null, generation = 0, listGeneration = 0, controller = null, notesVersion = null;
const date = value => value ? new Date(value).toLocaleString() : 'Not recorded';
const outcome = value => value === 'not-submitted' ? 'Baseline recorded only; no infrastructure action was submitted.' : value === 'returned' ? 'Request returned successfully; service recovery is not established.' : value === 'unknown' ? 'Request failed or its outcome is unknown. Check state before retrying.' : 'Submission was recorded, but no final request outcome was recorded. Check state before retrying.';
const endpoint = target => `/api/servers/${encodeURIComponent(target.serverId)}/topology/maintenance-runs/${encodeURIComponent(target.id)}`;

export async function loadMaintenanceHistory() {
  if (appState.activeCenter !== 'topology' || !appState.currentServer) return;
  const serverId = appState.currentServer, request = ++listGeneration;
  const panel = $('#center-activity'); panel.textContent = 'Loading maintenance history…';
  try {
    const rows = await api('GET', `/api/servers/${encodeURIComponent(serverId)}/topology/maintenance-runs`);
    if (request !== listGeneration || appState.currentServer !== serverId || appState.activeCenter !== 'topology') return;
    panel.innerHTML = `<h3>Maintenance history</h3><p>Recent guided actions and recorded baselines for this environment. Request outcomes, state observations and human-reported checks are separate. Only retained records since history was enabled are included.</p><button type="button" id="maintenance-history-refresh" class="ghost">Refresh history</button>
      ${rows.length ? rows.map(item => `<article class="maintenance-run-card"><strong>${escapeHtml(item.action)} · ${escapeHtml(item.target.name)}</strong><p>${escapeHtml(date(item.submittedAt))} · requested by ${escapeHtml(item.username)}</p><p>${escapeHtml(outcome(item.requestOutcome))}</p><p>Latest state check: ${escapeHtml(item.verification?.summary || 'Not checked')} · ${escapeHtml(date(item.verification?.checkedAt))}</p><button type="button" data-maintenance-run="${escapeHtml(item.id)}">View follow-up</button></article>`).join('') : '<p>No maintenance runs have been recorded for this environment.</p>'}`;
    $('#maintenance-history-refresh').addEventListener('click', loadMaintenanceHistory);
    panel.querySelectorAll('[data-maintenance-run]').forEach(button => button.addEventListener('click', () => openMaintenanceRun(serverId, button.dataset.maintenanceRun)));
  } catch (error) { if (request === listGeneration && appState.currentServer === serverId && appState.activeCenter === 'topology') panel.textContent = `Unable to load maintenance history: ${error.message}`; }
}
function draftNotes() {
  if (!$('#maintenance-notes-form')) return null;
  return { checks: Object.fromEntries(['applications','console','owners'].map(key => [key, $(`#maintenance-note-${key}`).checked])), note: $('#maintenance-note-text').value };
}
function render(draft = null) {
  const adminOrOperator = ['admin','operator'].includes(document.body.dataset.role);
  if (!draft) notesVersion = run.notes?.updatedAt || null;
  const notes = draft || run.notes || { checks: {}, note: '' };
  $('#maintenance-run-title').textContent = `${run.action} ${run.target.name} — follow-up`;
  $('#maintenance-run-content').innerHTML = `
    <p>${escapeHtml(run.serverName)} · requested by ${escapeHtml(run.username)} · ${escapeHtml(date(run.submittedAt))}</p>
    <p class="maintenance-summary">${escapeHtml(outcome(run.requestOutcome))}</p>
    <h3>Reviewed workload baseline</h3><ul>${run.workloads.map(item => `<li>${escapeHtml(item.name)}: ${escapeHtml(item.baselineStatus || 'Unknown')} · ${escapeHtml(item.location || 'Standalone or unknown')}</li>`).join('')}</ul>
    <h3>Potential dependents in the review (${run.dependents.length})</h3><ul>${run.dependents.map(item => `<li>${escapeHtml(item.name)} · ${escapeHtml(item.type)} · ${escapeHtml(item.evidence)}</li>`).join('')}</ul>
    <h3>Latest state observation</h3>${run.verification ? `<p>${escapeHtml(run.verification.summary)} · checked by ${escapeHtml(run.verification.checkedBy)} at ${escapeHtml(date(run.verification.checkedAt))}. This is a point-in-time observation.</p><ul class="maintenance-observations">${run.verification.rows.map(row => `<li><strong>${escapeHtml(row.name)} · ${escapeHtml(row.status)}</strong>: ${escapeHtml(row.detail)}${row.location ? ` · host ${escapeHtml(row.location)}` : ''}</li>`).join('')}</ul><p>${escapeHtml(run.verification.services)}</p><p>${escapeHtml(run.verification.identityLimit || '')}</p>${run.verification.sourceIssues.length ? `<ul>${run.verification.sourceIssues.map(issue => `<li>${escapeHtml(issue)}</li>`).join('')}</ul>` : ''}` : '<p>Not checked. A successful request is not proof that the intended state or services recovered.</p>'}
    <h3>Human-reported service checks</h3><p>These notes are supplied by an operator. They are not automated tests or proof of application health.</p>
    <form id="maintenance-notes-form"><fieldset ${adminOrOperator ? '' : 'disabled'}>
      ${[['applications','I checked the intended application/network behavior (including planned downtime).'],['console','I checked the required console or independent host access.'],['owners','I notified affected service owners of the outcome.']].map(([key, label]) => `<label class="maintenance-task"><input id="maintenance-note-${key}" type="checkbox" ${notes.checks[key] ? 'checked' : ''} /><span>${label}</span></label>`).join('')}
      <label for="maintenance-note-text">Follow-up notes</label><textarea id="maintenance-note-text" maxlength="500" rows="3">${escapeHtml(notes.note)}</textarea><button type="submit" class="op-only">Save verification notes</button>
    </fieldset></form>
    <p>${run.notes ? `Notes last saved by ${escapeHtml(run.notes.updatedBy)} at ${escapeHtml(date(run.notes.updatedAt))}.` : 'No human-reported checks have been saved.'}</p>`;
  $('#maintenance-notes-form').addEventListener('submit', event => { event.preventDefault(); requestRun('notes'); });
  $('#maintenance-run-download').disabled = false;
  $('#maintenance-run-verify').disabled = false;
}
async function requestRun(mode = 'read') {
  if (!context || !$('#maintenance-run-dialog').open) return;
  const target = { ...context }, request = ++generation, draft = mode === 'verify' ? draftNotes() : null;
  const payload = mode === 'notes' ? { ...draftNotes(), expectedUpdatedAt: notesVersion } : undefined;
  controller?.abort(); controller = new AbortController();
  $('#maintenance-run-verify').disabled = true;
  $('#maintenance-run-download').disabled = true;
  const fieldset = $('#maintenance-notes-form fieldset'); if (fieldset) fieldset.disabled = true;
  $('#maintenance-run-status').textContent = mode === 'verify' ? 'Reading current Incus state. No workload actions or service probes are performed…' : mode === 'notes' ? 'Saving human-reported notes…' : 'Loading maintenance record…';
  try {
    if (appState.currentServer !== target.serverId) throw new Error('The selected environment changed. Close and reopen the follow-up.');
    const value = await api(mode === 'verify' ? 'POST' : mode === 'notes' ? 'PUT' : 'GET', endpoint(target) + (mode === 'read' ? '' : `/${mode}`), payload,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]) });
    if (request !== generation || !$('#maintenance-run-dialog').open) return;
    if (appState.currentServer !== target.serverId || value?.serverId !== target.serverId || value.id !== target.id) throw new Error('The selected environment or maintenance record changed. Close and reopen this follow-up.');
    run = value; render(draft);
    $('#maintenance-run-status').textContent = mode === 'verify' ? 'State observation saved. Review the result and complete service checks separately.' : mode === 'notes' ? 'Human-reported notes saved.' : 'Record loaded. Check current state and record service observations separately.';
  } catch (error) {
    if (request === generation && $('#maintenance-run-dialog').open) {
      $('#maintenance-run-status').textContent = `Unable to ${mode}: ${error.message}`;
      $('#maintenance-run-verify').disabled = !run;
      $('#maintenance-run-download').disabled = !run;
      if (fieldset) fieldset.disabled = !['admin','operator'].includes(document.body.dataset.role);
    }
  }
}
function wire() {
  if (wired) return; wired = true;
  $('#maintenance-run-close').addEventListener('click', () => $('#maintenance-run-dialog').close());
  $('#maintenance-run-dialog').addEventListener('close', () => {
    if ($('#maintenance-run-dialog').open) return;
    generation++; controller?.abort(); run = null; context = null; $('#maintenance-run-content').replaceChildren();
    loadMaintenanceHistory();
  });
  $('#maintenance-run-verify').addEventListener('click', () => requestRun('verify'));
  $('#maintenance-run-download').addEventListener('click', () => {
    if (!run) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify({ ...run, exportedAt: new Date().toISOString(), note: 'Manual checks are human-reported. State observations do not prove service recovery.' }, null, 2) + '\n'], { type: 'application/json' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'maintenance-follow-up.json'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
export function openMaintenanceRun(serverId, id) {
  if (appState.currentServer !== serverId) return;
  wire(); if ($('#maintenance-run-dialog').open) $('#maintenance-run-dialog').close();
  context = { serverId, id }; run = null; $('#maintenance-run-content').replaceChildren();
  $('#maintenance-run-dialog').showModal(); requestRun();
}
