import { appState } from './state.js';
import { $, api, confirmDialog, escapeHtml } from './core.js';
import { eventsLog, toast } from './feedback.js';
import { dashboardPoller } from './widgets.js';
import { centerMetric } from './fleet.js';
import { openExplainDialog } from './explain.js';

const JARVIS_ACTION_LABELS = [
  ['create_instance', 'Create instance'],
  ['recreate_instance', 'Recreate instance (destructive)'],
  ['create_backup', 'Create backup'],
  ['create_snapshot', 'Create snapshot'],
  ['delete_snapshot', 'Delete snapshot'],
  ['restore_snapshot', 'Restore snapshot'],
  ['start_instance', 'Start instance'],
  ['stop_instance', 'Stop instance'],
  ['restart_instance', 'Restart instance'],
  ['delete_instance', 'Delete instance'],
  ['set_instance_profiles', 'Change instance profiles'],
  ['update_instance_config', 'Update instance configuration'],
  ['create_network', 'Create network'],
  ['create_storage_pool', 'Create storage pool'],
  ['create_profile', 'Create profile'],
  ['move_instance', 'Move instance'],
  ['evacuate_member', 'Evacuate cluster member'],
  ['restore_member', 'Restore cluster member'],
];
function jarvisBaseUrlPlaceholder(provider) {
  return provider === 'openai' ? 'https://api.groq.com/openai/v1' : 'http://ollama.local:11434';
}
async function renderJarvisTab() {
  const isAdmin = document.body.dataset.role === 'admin';
  let status = { enabled: false };
  try { status = await api('GET', '/api/assistant/status'); } catch (_e) { /* leave default */ }
  let cfg = null;
  if (isAdmin) {
    try { cfg = await api('GET', '/api/assistant/config'); } catch (_e) { cfg = null; }
  }
  const statusLine = status.enabled
    ? `<p class="eyebrow">Jarvis AI</p><h3>Enabled${cfg?.provider ? ` — ${escapeHtml(cfg.provider)}` : ''}</h3>`
    : `<p class="eyebrow">Jarvis AI</p><h3>Not configured</h3>`;
  if (!isAdmin) {
    $('#center-jarvis').innerHTML = `<div class="center-grid"><article class="center-card center-wide">${statusLine}<p>Log and error explanations are available wherever this indicator shows Enabled. Ask an administrator to configure a provider.</p></article></div>`;
    return;
  }
  const providerOptions = ['', 'anthropic', 'openai', 'gemini', 'ollama', 'openrouter']
    .map((p) => `<option value="${p}" ${cfg?.provider === p ? 'selected' : ''}>${p === '' ? 'Not configured' : p}</option>`).join('');
  const needsKey = cfg && ['anthropic', 'openai', 'gemini', 'openrouter'].includes(cfg.provider);
  // "openai" isn't just OpenAI itself — it's this app's generic OpenAI-compatible-API
  // provider (the same adapter Ollama already rides on via a custom baseUrl below), so
  // a custom base URL lets it target any OpenAI-compatible endpoint, e.g. a free-tier
  // host like Groq (https://api.groq.com/openai/v1) or Cerebras, with the user's own
  // key from that service — no separate provider entry needed.
  const needsBaseUrl = cfg && ['ollama', 'openai'].includes(cfg.provider);
  $('#center-jarvis').innerHTML = `<div class="center-grid">
    <article class="center-card center-wide">
      ${statusLine}
      <form id="jarvis-config-form" class="jarvis-form">
        <label>Provider<select id="jarvis-provider">${providerOptions}</select></label>
        <label id="jarvis-key-row" class="${needsKey ? '' : 'hidden'}">API key<input id="jarvis-apikey" type="password" placeholder="${cfg?.hasCredential ? '(unchanged — leave blank to keep)' : ''}" autocomplete="off" /></label>
        <label id="jarvis-baseurl-row" class="${needsBaseUrl ? '' : 'hidden'}">Base URL (optional)<input id="jarvis-baseurl" type="text" value="${escapeHtml(cfg?.baseUrl || '')}" placeholder="${jarvisBaseUrlPlaceholder(cfg?.provider)}" /><small class="muted">For "openai", point this at any OpenAI-compatible endpoint (e.g. a free-tier host like Groq — include the full path, such as https://api.groq.com/openai/v1) with that service's own API key above. Leave blank for the real OpenAI API.</small></label>
        <label>Model override (optional)<input id="jarvis-model" type="text" value="${escapeHtml(cfg?.model || '')}" placeholder="provider default" /></label>
        <label>$ per 1M input tokens (optional)<input id="jarvis-price-input" type="number" min="0" step="0.01" value="${cfg?.pricePerMillionInputTokens ?? ''}" placeholder="e.g. 3.00" /></label>
        <label>$ per 1M output tokens (optional)<input id="jarvis-price-output" type="number" min="0" step="0.01" value="${cfg?.pricePerMillionOutputTokens ?? ''}" placeholder="e.g. 15.00" /></label>
        <div class="jarvis-actions">
          <button class="primary" type="submit">Save</button>
          <button class="ghost" type="button" id="jarvis-test">Test connection</button>
          <button class="ghost" type="button" id="jarvis-clear">Clear</button>
        </div>
        <p id="jarvis-result" class="muted"></p>
      </form>
    </article>
    <article class="center-card center-wide">
      <p class="eyebrow">Jarvis AI</p>
      <h3>Allowed actions</h3>
      <p class="muted">Jarvis always proposes an action for a human to approve — it never executes anything on its own. Uncheck an action here to stop Jarvis from proposing it at all; approval of an already-issued proposal is also blocked if policy changes before it's approved.</p>
      <form id="jarvis-policy-form" class="jarvis-policy-form">
        ${JARVIS_ACTION_LABELS.map(([kind, label]) => `<label class="jarvis-policy-row"><input type="checkbox" data-action-kind="${kind}" ${cfg?.disabledActions?.includes(kind) ? '' : 'checked'} /> ${escapeHtml(label)}</label>`).join('')}
        <div class="jarvis-actions">
          <button class="primary" type="submit">Save allowed actions</button>
        </div>
        <p id="jarvis-policy-result" class="muted"></p>
      </form>
    </article>
    <article class="center-card center-wide">
      <p class="eyebrow">Jarvis AI</p>
      <h3>Usage</h3>
      <div id="jarvis-usage-body"><p class="muted">Loading…</p></div>
      <div class="jarvis-actions">
        <button class="ghost" type="button" id="jarvis-usage-reset">Reset usage</button>
      </div>
      <p id="jarvis-usage-result" class="muted"></p>
    </article>
  </div>`;
  const providerSel = $('#jarvis-provider');
  providerSel.addEventListener('change', () => {
    const p = providerSel.value;
    $('#jarvis-key-row').classList.toggle('hidden', !['anthropic', 'openai', 'gemini', 'openrouter'].includes(p));
    $('#jarvis-baseurl-row').classList.toggle('hidden', !['ollama', 'openai'].includes(p));
    $('#jarvis-baseurl').placeholder = jarvisBaseUrlPlaceholder(p);
  });
  $('#jarvis-config-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inPrice = $('#jarvis-price-input').value.trim();
    const outPrice = $('#jarvis-price-output').value.trim();
    const body = {
      provider: providerSel.value, baseUrl: $('#jarvis-baseurl').value.trim(), model: $('#jarvis-model').value.trim(),
      pricePerMillionInputTokens: inPrice === '' ? null : Number(inPrice),
      pricePerMillionOutputTokens: outPrice === '' ? null : Number(outPrice),
    };
    const key = $('#jarvis-apikey').value;
    if (key) body.apiKey = key;
    try { await api('PUT', '/api/assistant/config', body); $('#jarvis-result').textContent = 'Saved.'; await renderJarvisTab(); }
    catch (err) { $('#jarvis-result').textContent = `Save failed: ${err.message}`; }
  });
  $('#jarvis-policy-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const disabledActions = [...document.querySelectorAll('#jarvis-policy-form input[data-action-kind]')]
      .filter((el) => !el.checked)
      .map((el) => el.dataset.actionKind);
    try { await api('PUT', '/api/assistant/policy', { disabledActions }); $('#jarvis-policy-result').textContent = 'Saved.'; }
    catch (err) { $('#jarvis-policy-result').textContent = `Save failed: ${err.message}`; }
  });
  $('#jarvis-test').addEventListener('click', async () => {
    const body = { provider: providerSel.value, baseUrl: $('#jarvis-baseurl').value.trim(), model: $('#jarvis-model').value.trim() };
    const key = $('#jarvis-apikey').value;
    if (key) body.apiKey = key;
    $('#jarvis-result').textContent = 'Testing…';
    try {
      const res = await api('POST', '/api/assistant/config/test', body);
      $('#jarvis-result').textContent = res.ok ? 'Connection succeeded.' : `Connection failed: ${res.error}`;
    } catch (err) { $('#jarvis-result').textContent = `Test failed: ${err.message}`; }
  });
  $('#jarvis-clear').addEventListener('click', async () => {
    if (!(await confirmDialog('Clear the configured Jarvis AI provider?'))) return;
    try { await api('DELETE', '/api/assistant/config'); await renderJarvisTab(); }
    catch (err) { $('#jarvis-result').textContent = `Clear failed: ${err.message}`; }
  });
  $('#jarvis-usage-reset').addEventListener('click', async () => {
    if (!(await confirmDialog('Reset all recorded Jarvis token usage?'))) return;
    try { await api('POST', '/api/assistant/usage/reset'); $('#jarvis-usage-result').textContent = 'Reset.'; await loadJarvisUsage(); }
    catch (err) { $('#jarvis-usage-result').textContent = `Reset failed: ${err.message}`; }
  });
  await loadJarvisUsage();
}

async function loadJarvisUsage() {
  const body = $('#jarvis-usage-body');
  if (!body) return;
  let usage;
  try { usage = await api('GET', '/api/assistant/usage'); }
  catch (e) { body.innerHTML = `<p class="muted">Unable to load usage: ${escapeHtml(e.message)}</p>`; return; }
  const fmtCost = (c) => (c == null ? '—' : `$${c.toFixed(2)}`);
  // Cache tokens only ever come from the Anthropic provider (see lib/assistantProviders/
  // anthropic.js) — every other provider's totals carry 0 for both, so this fragment is
  // silently omitted for them rather than cluttering the row with "0 cached".
  const cacheFragment = (t) => (t.cacheWriteTokens || t.cacheReadTokens)
    ? ` (${t.cacheWriteTokens.toLocaleString()} cache-write, ${t.cacheReadTokens.toLocaleString()} cache-read)`
    : '';
  const providerRows = Object.entries(usage.byProvider)
    .map(([p, t]) => `<div><span>${escapeHtml(p)}</span><strong>${t.inputTokens.toLocaleString()} in${cacheFragment(t)} / ${t.outputTokens.toLocaleString()} out · ${t.turns} turn${t.turns === 1 ? '' : 's'} · ${fmtCost(t.estimatedCostUsd)}</strong></div>`)
    .join('');
  body.innerHTML = `<div class="fleet-metrics">
    <div><span>Total</span><strong>${usage.totals.inputTokens.toLocaleString()} in / ${usage.totals.outputTokens.toLocaleString()} out · ${usage.totals.turns} turn${usage.totals.turns === 1 ? '' : 's'}</strong></div>
    <div><span>Estimated cost</span><strong>${usage.totals.estimatedCostUsd == null ? 'Set pricing above to estimate cost' : fmtCost(usage.totals.estimatedCostUsd)}</strong></div>
    ${providerRows}
  </div>`;
}
async function refreshOperationsCenter() {
  try { await dashboardPoller.poke({ force: true }); await renderOperationsCenter(); }
  catch (error) { toast(error.message, 'error'); }
}
export async function renderOperationsCenter() {
  const infrastructure = appState.confidenceData.infrastructure;
  const recommendations = infrastructure?.recommendations || [];
  const score = infrastructure?.score;
  $('#center-health-score').textContent = Number.isFinite(score) ? String(score) : '—';
  $('#center-health-label').textContent = infrastructure?.label || 'Not evaluated';
  $('#center-overview').innerHTML = `<div class="center-grid">
    ${centerMetric('Infrastructure confidence', Number.isFinite(score) ? `${score}%` : '—', infrastructure?.label || 'Awaiting operational signals')}
    ${centerMetric('Workloads evaluated', infrastructure?.workloadCount ?? 0, 'Explainable workload confidence results')}
    ${centerMetric('Recommended actions', recommendations.length, recommendations.length ? 'Prioritized by urgency and confidence gain' : 'No immediate actions identified')}
    ${centerMetric('Session activity', eventsLog.length, 'Meaningful actions recorded during this session')}
  </div>`;
  $('#center-health').innerHTML = `<div class="center-grid">${Object.entries(infrastructure?.categories || {}).map(([key, value]) => centerMetric(key.replace(/^./, (c) => c.toUpperCase()), `${value}%`, 'Category confidence')).join('') || '<div class="center-empty center-wide">Confidence categories are not available.</div>'}</div>`;
  $('#center-resources').innerHTML = `<div class="recommendation-list">${recommendations.map((rec) => `<article class="recommendation-card"><header><div><p class="eyebrow priority-${escapeHtml(rec.priority || 'medium')}">${escapeHtml(rec.priority || 'medium')} priority</p><h3>${escapeHtml(rec.title || rec.category)}</h3></div><strong>+${rec.potentialGain}</strong></header><p><b>${escapeHtml(rec.workload)}:</b> ${escapeHtml(rec.text)}</p><div class="recommendation-meta"><span>${escapeHtml(rec.category)}</span><span>≈ ${Number(rec.estimatedMinutes || 5)} min</span><span>Potential confidence gain +${rec.potentialGain}</span></div></article>`).join('') || '<div class="center-empty">No immediate confidence improvements were identified.</div>'}</div>`;
  const timeline = eventsLog.map((event) => `<article class="operations-event ${escapeHtml(event.kind)}"><span class="operations-event-icon">${event.kind === 'error' ? '!' : event.kind === 'success' ? '✓' : '•'}</span><div><strong>${escapeHtml(event.text)}</strong><p>${event.kind === 'error' ? 'Action requires review.' : event.kind === 'success' ? 'Operation completed successfully.' : 'Operational activity recorded.'}</p></div><time>${new Date(event.ts).toLocaleString()}</time></article>`).join('');
  $('#center-activity').innerHTML = `<div class="operations-timeline">${timeline || '<div class="center-empty">No operational activity has been recorded in this session.</div>'}</div>`;
  $('#center-actions').innerHTML = `<div class="center-grid"><article class="center-card center-wide"><p class="eyebrow">Operating principle</p><h3>Observe → Understand → Prioritize → Act → Verify</h3><p>Use recommendations to address the highest-value issue, then refresh confidence to verify improvement.</p><button class="primary" type="button" id="operations-refresh">↻ Refresh operational picture</button></article></div>`;
  $('#operations-refresh')?.addEventListener('click', refreshOperationsCenter);
  const top = recommendations[0];
  $('#center-recommendation-title').textContent = top ? `${top.workload}: ${top.title || top.category}` : 'No urgent action identified';
  $('#center-recommendation-text').textContent = top ? `${top.text} Estimated time ${top.estimatedMinutes || 5} minutes; potential confidence gain +${top.potentialGain}.` : 'The evaluated operational signals do not currently identify a high-value next action.';
  try { await renderJarvisTab(); } catch (_e) { $('#center-jarvis').innerHTML = '<div class="center-empty">Unable to load Jarvis AI status.</div>'; }
}
const AUDIT_TYPES = ['auth', 'server', 'user', 'instance', 'snapshot', 'resource', 'recommendation', 'api'];
export async function loadAuditCenter() {
  $('#center-health-label').textContent = 'Recorded'; $('#center-health-score').textContent = '✓';
  $('#center-recommendation-title').textContent = 'Audit history';
  $('#center-recommendation-text').textContent = 'Every change, login, and denied attempt is recorded here.';
  ['center-health', 'center-resources', 'center-actions'].forEach((id) => { $('#' + id).innerHTML = '<div class="center-empty">The audit history is shown in the Overview tab.</div>'; });
  const typeOpts = ['<option value="">All types</option>', ...AUDIT_TYPES.map((t) => `<option value="${t}">${t}</option>`)].join('');
  $('#center-overview').innerHTML = `
    <div class="audit-filters">
      <select id="audit-type">${typeOpts}</select>
      <input id="audit-user" placeholder="user" />
      <select id="audit-outcome"><option value="">Any outcome</option><option value="success">success</option><option value="failure">failure</option></select>
      <button type="button" id="audit-refresh">Refresh</button>
    </div>
    ${appState.assistantEnabled ? '<p class="muted">Explanations are generated by the configured AI provider\'s API — the selected audit entry is sent for processing.</p>' : ''}
    <div class="center-table-wrap">
      <table><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th><th>Resource</th><th>Result</th><th></th></tr></thead><tbody id="audit-rows"></tbody></table>
    </div>`;
  $('#audit-refresh').addEventListener('click', refreshAudit);
  $('#audit-type').addEventListener('change', refreshAudit);
  $('#audit-outcome').addEventListener('change', refreshAudit);
  $('#audit-user').addEventListener('keydown', (e) => { if (e.key === 'Enter') refreshAudit(); });
  await refreshAudit();
}
async function refreshAudit() {
  const type = $('#audit-type').value, username = $('#audit-user').value.trim(), outcome = $('#audit-outcome').value;
  const qs = new URLSearchParams({ limit: '500' });
  if (type) qs.set('type', type);
  if (username) qs.set('username', username);
  if (outcome) qs.set('outcome', outcome);
  let rows;
  try { rows = await api('GET', `/api/operations/audit?${qs.toString()}`); }
  catch (e) { $('#audit-rows').innerHTML = `<tr><td colspan="7" class="center-empty">${escapeHtml(e.message)}</td></tr>`; return; }
  appState.lastAuditRows = Array.isArray(rows) ? rows : [];
  $('#audit-rows').innerHTML = renderAuditRows(appState.lastAuditRows);
  $('#audit-rows').querySelectorAll('[data-explain-audit]').forEach((b) => b.addEventListener('click', () => {
    const entry = appState.lastAuditRows[Number(b.dataset.explainAudit)];
    if (entry) openExplainDialog(formatAuditEntryForExplain(entry), 'audit', entry.action);
  }));
}

// Shared <tr> template for an audit row — used by both the general Audit Center
// (refreshAudit) and the GitOps Center's per-server audit tab (loadGitopsAuditTab), so the
// audit-fail styling and Explain-button wiring only exist in one place. The caller is
// responsible for indexing its own row array by the same position for the Explain click
// handler (data-explain-audit="i"), since the two tabs show different row sets.
export function renderAuditRows(rows) {
  return rows.map((e, i) => `<tr class="${e.outcome === 'failure' ? 'audit-fail' : ''}"><td>${escapeHtml(new Date(e.timestamp).toLocaleString())}</td><td>${escapeHtml(e.username)}</td><td>${escapeHtml(e.role || '')}</td><td>${escapeHtml(e.action)}</td><td>${escapeHtml(e.resource || '')}</td><td>${escapeHtml(e.outcome)} (${escapeHtml(String(e.status))})</td><td>${e.outcome === 'failure' && appState.assistantEnabled ? `<button class="ghost compact" data-explain-audit="${i}" type="button">Explain</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="center-empty">No audit events match.</td></tr>';
}

export function formatAuditEntryForExplain(e) {
  return `Action: ${e.action}\nUser: ${e.username} (${e.role || 'unknown role'})\nResource: ${e.resource || 'n/a'}\nOutcome: ${e.outcome} (status ${e.status})\nTime: ${new Date(e.timestamp).toLocaleString()}`;
}
