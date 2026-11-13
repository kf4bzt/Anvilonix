import { $, escapeHtml } from './core.js';
import { appState } from './state.js';
import { alertContextFreshness, topologyNodeAlertContext } from '/topologyAlertContext.js';
import { topologyDependencies } from '/topologyGraph.js';

const date = value => value ? new Date(value).toLocaleString() : 'Unknown';
export function topologySignalSummary(context) {
  return `Alert source: ${alertContextFreshness(context)}. Evaluation started: ${date(context?.evaluatedAt)}. Reading this view does not run new probes. No alerts does not establish health.`;
}
const cardClass = (alert, context) => `topo-alert-card topo-alert-card-${alertContextFreshness(context) !== 'recent' ? 'unconfirmed' : ['critical','warning','info'].includes(alert.severity) ? alert.severity : 'info'}`;
const alertRow = alert => `<strong>${escapeHtml(alert.severity)} · ${escapeHtml(alert.title || alert.rule)}</strong><p>${escapeHtml(alert.message)}</p><small>Last reported: ${escapeHtml(date(alert.lastSeen))}</small>${alert.note ? `<p>${escapeHtml(alert.note)}</p>` : ''}`;

export function topologyAlertDetails(graph, model, context, nodeId, { includeInferred = false } = {}) {
  const signals = topologyNodeAlertContext(graph, model, nodeId, { includeInferred });
  return `<section class="topo-relationship-section topo-alert-context"><h3>Alert context</h3><p class="topo-scope-note">${escapeHtml(topologySignalSummary(context))}</p>
    <h4>On this resource (${signals.direct.length})</h4>${signals.direct.length ? signals.direct.map(alert => `<article class="${cardClass(alert, context)}">${alertRow(alert)}</article>`).join('') : '<p>No direct alert signal recorded in this view.</p>'}
    <h4>On prerequisites (${signals.upstream.length})</h4><p class="topo-scope-note">Related signals through dependency paths, not a proven root cause.${includeInferred ? ' Inferred paths included.' : ' Inferred paths excluded.'}</p>
    ${signals.upstream.map(alert => `<article class="${cardClass(alert, context)}">${alertRow(alert)}<p>From ${escapeHtml(alert.nodeName)} · ${alert.steps} step(s) · ${escapeHtml(alert.evidence)}</p><small>${alert.path.map(edge => `${escapeHtml(graph.nodes.find(node => node.id === edge.source)?.label)} → ${escapeHtml(graph.nodes.find(node => node.id === edge.target)?.label)} (${escapeHtml(edge.kind)})`).join('<br>')}</small></article>`).join('') || '<p>No prerequisite alert signal found on included paths.</p>'}</section>`;
}

export function renderTopologyHealth(graph, model, context, { inspect, refresh }) {
  if (appState.activeCenter !== 'topology') return;
  const panel = $('#center-health');
  const available = context.status !== 'unavailable';
  panel.innerHTML = `<div class="topo-health-head"><h3>Dependency-aware alert context</h3><button type="button" id="topo-health-refresh" class="ghost">Refresh topology and signals</button><button type="button" id="topo-health-open-alerts" class="ghost">Open alert feed</button></div>
    <p id="topo-health-source" role="status">${escapeHtml(topologySignalSummary(context))}</p>
    ${context.message ? `<p>${escapeHtml(context.message)}</p>` : ''}
    <p>Signals come from the existing alert evaluator. They may be stale, acknowledged, disabled, or incomplete. Related alerts are not proof of an outage or its root cause. Workload incarnation is not verified by a name match.</p>
    <h4>Resource signals (${model.mapped.length})</h4>${model.mapped.length ? model.mapped.map(alert => {
      const dependents = topologyDependencies(graph, alert.nodeId).dependents;
      return `<article class="${cardClass(alert, context)}">${alertRow(alert)}<p>Resource: ${escapeHtml(alert.nodeName)} · ${dependents.length} potential dependent(s) on observed/declared paths. Redundancy and application health are not assessed.</p><button type="button" data-alert-inspect="${escapeHtml(alert.nodeId)}">Inspect resource on map</button></article>`;
    }).join('') : `<p>${available ? 'No directly mapped active signals in this view. This does not establish that resources are healthy.' : 'Resource alert state is unknown because the source is unavailable.'}</p>`}
    <h4>Environment-level signals (${model.environment.length})</h4>${model.environment.map(alert => `<article class="${cardClass(alert, context)}">${alertRow(alert)}</article>`).join('') || '<p>No environment-level signal recorded in this view.</p>'}
    <h4>Unmatched signals (${model.unmatched.length})</h4>${model.unmatched.map(alert => `<article class="${cardClass(alert, context)}">${alertRow(alert)}<p>Subject: ${escapeHtml(alert.subject || '(none)')}</p></article>`).join('') || '<p>No unmatched signal recorded in this view.</p>'}`;
  $('#topo-health-refresh').addEventListener('click', refresh);
  $('#topo-health-open-alerts').addEventListener('click', async () => { const { openAlerts } = await import('./alerts.js'); openAlerts(); });
  panel.querySelectorAll('[data-alert-inspect]').forEach(button => button.addEventListener('click', () => inspect(button.dataset.alertInspect)));
}
