import { $, api, escapeHtml } from './core.js';
import { appState } from './state.js';

export async function reviewMaintenanceAction({ serverId, nodeId, action }) {
  if (appState.currentServer !== serverId) return null;
  const dialog = $('#maintenance-action-dialog');
  if (dialog.open) return null;
  const controller = new AbortController();
  let review = null, ageTimer;
  const confirm = $('#maintenance-action-continue'), input = $('#maintenance-action-name'), ack = $('#maintenance-action-ack');
  input.value = ''; ack.checked = false; confirm.disabled = true;
  $('#maintenance-action-content').replaceChildren();
  $('#maintenance-action-status').textContent = 'Collecting a fresh impact review…';
  $('#maintenance-action-title').textContent = `Review ${action}`;
  const eligible = () => review && input.value === review.plan.target.name && ack.checked && appState.currentServer === serverId && Date.now() < Date.parse(review.expiresAt);
  const update = () => {
    confirm.disabled = !eligible();
    if (review && Date.now() >= Date.parse(review.expiresAt)) $('#maintenance-action-status').textContent = 'This review expired. Cancel and reopen the action to review fresh conditions.';
  };
  input.addEventListener('input', update); ack.addEventListener('change', update);
  const closed = new Promise(resolve => dialog.addEventListener('close', () => {
    controller.abort(); clearInterval(ageTimer); input.removeEventListener('input', update); ack.removeEventListener('change', update);
    resolve(dialog.returnValue === 'reviewed' && eligible() ? review : null);
  }, { once: true }));
  dialog.returnValue = ''; dialog.showModal();
  ageTimer = setInterval(update, 1000);
  try {
    const value = await api('GET', `/api/servers/${encodeURIComponent(serverId)}/topology/maintenance-action-review?nodeId=${encodeURIComponent(nodeId)}&action=${encodeURIComponent(action)}`, undefined,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]) });
    if (!dialog.open || controller.signal.aborted) return closed;
    if (appState.currentServer !== serverId || value?.plan?.target?.id !== nodeId || value.plan.server?.id !== serverId || value.action !== action || !value.reviewToken) throw new Error('The selected environment or action changed. Cancel and review again.');
    review = value;
    const plan = review.plan;
    const environment = appState.servers.find(server => server.id === serverId)?.name || 'Selected environment';
    $('#maintenance-action-content').innerHTML = `
      <p><strong>${escapeHtml(action)} ${escapeHtml(plan.target.name)}</strong> · ${escapeHtml(environment)}</p>
      <p>${action === 'evacuate' ? 'Evacuation may move or stop workloads according to Incus policy. Migration capacity, failover and cluster quorum are not verified.' : action === 'stop' ? 'The selected workload will be asked to shut down. Its dependent services may become unavailable.' : 'The selected workload will be asked to restart. Its dependent services may be interrupted.'}</p>
      ${review.lastMember ? '<p class="maintenance-summary">No other cluster member reports Online. Evacuation can stop all workloads on this member and interrupt dashboard access. The existing last-member confirmation is also required.</p>' : ''}
      <h3>Potential dependents (${plan.dependents.length})</h3>
      <p>${plan.loadedInventoryComplete ? 'Loaded inventory is available; undeclared services can still be missing.' : 'Inventory is incomplete. Impact may be understated.'} Inferred paths are excluded.</p>
      ${plan.dependents.length ? `<ul>${plan.dependents.map(item => `<li>${escapeHtml(item.name)} · ${escapeHtml(item.type)} · ${escapeHtml(item.evidence)}</li>`).join('')}</ul>` : '<p>No dependents discovered. This does not establish zero impact.</p>'}
      <details open><summary>Readiness observations and uncertainties</summary><ul>${plan.checks.map(check => `<li><strong>${escapeHtml(check.label)} (${escapeHtml(check.status)})</strong>: ${escapeHtml(check.detail)}</li>`).join('')}</ul><ul>${plan.uncertainties.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul></details>
      <p>Collected ${escapeHtml(new Date(plan.snapshotAt).toLocaleString())}. The server will check relevant conditions again immediately before submitting the action. This does not guarantee safe maintenance.</p>
      <p>Type <strong>${escapeHtml(plan.target.name)}</strong> in the confirmation field below.</p>`;
    $('#maintenance-action-status').textContent = 'Review the impact and acknowledge the disruption. Continuing opens the existing final confirmation; it does not execute the action.';
    update();
  } catch (error) {
    if (dialog.open && !controller.signal.aborted) $('#maintenance-action-status').textContent = `Review unavailable: ${error.message}`;
  }
  return closed;
}
