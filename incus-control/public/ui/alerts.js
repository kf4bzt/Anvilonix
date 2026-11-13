import { appState } from './state.js';
import { $, api, escapeHtml } from './core.js';
import { confidenceByInstance } from './state.js';
import { toast } from './feedback.js';
import { relativeRecoveryTime } from './drawer.js';
import { openExplainDialog } from './explain.js';
import { askJarvisAbout } from './jarvis.js';

export async function loadAlerts() {
  try {
    const { active, history } = await api('GET', '/api/alerts');
    appState.alertsByKey = new Map([...active, ...history].map((a) => [a.key, a]));
    const badge = $('#alerts-badge');
    if (badge) { badge.textContent = String(active.length); badge.classList.toggle('hidden', active.length === 0); }
    const renderRow = (a) => `<div class="snap-row alert-${escapeHtml(a.severity)}"><div><strong>${escapeHtml(a.title)}</strong><small class="muted"> ${escapeHtml(a.message)}</small></div>${a.state !== 'resolved' ? `${['operator', 'admin'].includes(document.body.dataset.role) ? `<button class="ghost compact" data-ack="${escapeHtml(a.key)}" type="button">Ack</button>` : ''}${appState.assistantEnabled ? `<button class="ghost compact" data-explain-alert="${escapeHtml(a.key)}" type="button">Explain</button><button class="ghost compact" data-fix-alert="${escapeHtml(a.key)}" type="button">Suggest a fix</button>` : ''}` : ''}</div>`;
    const act = $('#alerts-active'); if (act) act.innerHTML = active.length ? active.map(renderRow).join('') : '<p class="events-empty">No active alerts.</p>';
    const his = $('#alerts-history'); if (his) his.innerHTML = history.length ? history.slice(0, 30).map(renderRow).join('') : '<p class="events-empty">—</p>';
    act?.querySelectorAll('[data-ack]').forEach((b) => b.addEventListener('click', () => ackAlert(b.dataset.ack)));
    act?.querySelectorAll('[data-explain-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = appState.alertsByKey.get(b.dataset.explainAlert);
      if (alert) openExplainDialog(formatAlertForExplain(alert), 'alert', alert.title);
    }));
    his?.querySelectorAll('[data-ack]').forEach((b) => b.addEventListener('click', () => ackAlert(b.dataset.ack)));
    his?.querySelectorAll('[data-explain-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = appState.alertsByKey.get(b.dataset.explainAlert);
      if (alert) openExplainDialog(formatAlertForExplain(alert), 'alert', alert.title);
    }));
    act?.querySelectorAll('[data-fix-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = appState.alertsByKey.get(b.dataset.fixAlert);
      if (alert) askJarvisAbout(`Suggest a fix for this alert:\n${formatAlertForExplain(alert)}`);
    }));
    his?.querySelectorAll('[data-fix-alert]').forEach((b) => b.addEventListener('click', () => {
      const alert = appState.alertsByKey.get(b.dataset.fixAlert);
      if (alert) askJarvisAbout(`Suggest a fix for this alert:\n${formatAlertForExplain(alert)}`);
    }));
    $('#alerts-explain-note')?.classList.toggle('hidden', !appState.assistantEnabled);
    renderOpsStrip();
  } catch { /* feed unavailable; leave badge as-is */ }
}

function formatAlertForExplain(a) {
  return `Alert: ${a.title}\nSeverity: ${a.severity}\nMessage: ${a.message}`;
}

export function openAlerts() { $('#alerts-dialog').showModal(); loadAlerts(); }

async function ackAlert(key) {
  try { await api('POST', `/api/alerts/${encodeURIComponent(key)}/ack`); await loadAlerts(); }
  catch (e) { toast(e.message, 'error'); }
}

export async function openAlertConfig() {
  $('#alert-config-dialog').showModal();
  try {
    const { config, digestState } = await api('GET', '/api/alert-config');
    const r = config.rules || {};
    $('#ac-rule-unreachable').checked = r.serverUnreachable?.enabled !== false;
    $('#ac-rule-storage').checked = r.storagePressure?.enabled !== false;
    $('#ac-storage-threshold').value = r.storagePressure?.thresholdPct ?? 85;
    $('#ac-rule-member').checked = r.memberDown?.enabled !== false;
    $('#ac-rule-member-memory').checked = r.memberMemoryPressure?.enabled !== false;
    $('#ac-member-memory-threshold').value = r.memberMemoryPressure?.thresholdPct ?? 85;
    $('#ac-rule-member-storage').checked = r.memberStoragePressure?.enabled !== false;
    $('#ac-member-storage-threshold').value = r.memberStoragePressure?.thresholdPct ?? 85;
    $('#ac-rule-instance').checked = r.instanceDown?.enabled !== false;
    $('#ac-rule-instance-disk').checked = r.instanceDiskPressure?.enabled !== false;
    $('#ac-instance-disk-threshold').value = r.instanceDiskPressure?.thresholdPct ?? 85;
    $('#ac-rule-backup').checked = r.backupFailed?.enabled !== false;
    $('#ac-webhook-url').value = config.webhook?.url || '';
    if (config.webhook?.flavor) $('#ac-webhook-flavor').value = config.webhook.flavor;
    $('#ac-webhook-authheader').value = config.webhook?.authHeader || '';
    $('#ac-digest-enabled').checked = !!config.digest?.enabled;
    $('#ac-digest-interval').value = config.digest?.intervalHours ?? 24;
    renderDigestStatus(digestState);
  } catch (e) { toast(e.message, 'error'); }
}

function renderDigestStatus(digestState) {
  const el = $('#ac-digest-status');
  if (!el) return;
  if (!digestState?.lastRunAt) { el.textContent = 'Never sent'; return; }
  el.textContent = digestState.lastOk
    ? `Last sent ${relativeRecoveryTime(digestState.lastRunAt)}`
    : `Last attempt failed (${relativeRecoveryTime(digestState.lastRunAt)}): ${digestState.lastError || 'unknown error'}`;
}

export async function saveAlertConfig() {
  const rules = {
    serverUnreachable: { enabled: $('#ac-rule-unreachable').checked },
    storagePressure: { enabled: $('#ac-rule-storage').checked, thresholdPct: Number($('#ac-storage-threshold').value) || 85 },
    memberDown: { enabled: $('#ac-rule-member').checked },
    memberMemoryPressure: { enabled: $('#ac-rule-member-memory').checked, thresholdPct: Number($('#ac-member-memory-threshold').value) || 85 },
    memberStoragePressure: { enabled: $('#ac-rule-member-storage').checked, thresholdPct: Number($('#ac-member-storage-threshold').value) || 85 },
    instanceDown: { enabled: $('#ac-rule-instance').checked },
    instanceDiskPressure: { enabled: $('#ac-rule-instance-disk').checked, thresholdPct: Number($('#ac-instance-disk-threshold').value) || 85 },
    backupFailed: { enabled: $('#ac-rule-backup').checked },
  };
  const url = $('#ac-webhook-url').value.trim();
  const webhook = url ? { url, flavor: $('#ac-webhook-flavor').value, authHeader: $('#ac-webhook-authheader').value.trim() } : null;
  if (webhook && $('#ac-webhook-token').value) webhook.secret = { token: $('#ac-webhook-token').value };
  const digest = { enabled: $('#ac-digest-enabled').checked, intervalHours: Number($('#ac-digest-interval').value) || 24 };
  try { await api('PUT', '/api/alert-config', { rules, webhook, digest }); toast('Alert config saved', 'success'); $('#ac-webhook-token').value = ''; }
  catch (e) { toast(e.message, 'error'); }
}

export async function testAlertWebhook() {
  try { await api('POST', '/api/alert-config/test'); toast('Test sent', 'success'); }
  catch (e) { toast(`Test failed: ${e.message}`, 'error'); }
}

export async function sendDigestNow() {
  try { const { digestState } = await api('POST', '/api/alert-config/digest/send-now'); toast('Digest sent', 'success'); renderDigestStatus(digestState); }
  catch (e) { toast(`Digest failed: ${e.message}`, 'error'); }
}

export function renderOpsStrip() {
  const env = $('#strip-environment');
  if (!env) return;
  const server = appState.servers.find((item) => item.id === appState.currentServer);
  env.textContent = server?.name || 'No environment';
  const score = appState.confidenceData?.infrastructure?.score;
  const scoreEl = $('#strip-confidence');
  if (scoreEl) {
    scoreEl.textContent = Number.isFinite(score) ? String(score) : '—';
    scoreEl.className = !Number.isFinite(score) ? '' : score >= 75 ? 'good' : score >= 55 ? 'warn' : 'risk';
  }
  const pools = appState.dashboardHealth?.pools || [];
  const total = pools.reduce((sum, pool) => sum + (pool.total || 0), 0);
  const used = pools.reduce((sum, pool) => sum + (pool.used || 0), 0);
  const storage = $('#strip-storage');
  if (storage) {
    const pct = total > 0 ? Math.round((used / total) * 100) : null;
    storage.textContent = pct == null ? '—' : `${pct}%`;
    storage.className = pct == null ? '' : pct >= 90 ? 'risk' : pct >= 75 ? 'warn' : 'good';
  }
  const alerts = $('#strip-alert-count');
  const badge = $('#alerts-badge');
  if (alerts) alerts.textContent = badge && !badge.classList.contains('hidden') ? badge.textContent : '0';
}

export function renderConfidence() {
  const data = appState.confidenceData?.infrastructure;
  const scoreEl = $('#confidence-score');
  if (!scoreEl) return;
  const score = Number.isFinite(data?.score) ? Math.max(0, Math.min(100, Math.round(data.score))) : null;
  const available = score !== null;
  const state = available ? confidenceClass(score) : 'unknown';
  const label = available ? data.label : 'Unavailable';
  scoreEl.textContent = available ? String(score) : '—';
  $('#confidence-gauge-score').textContent = scoreEl.textContent;
  $('#confidence-label').textContent = label;
  $('#confidence-label').dataset.confidence = state;
  $('#confidence-summary').textContent = available
    ? `Explainable confidence across ${data.workloadCount} workload${data.workloadCount === 1 ? '' : 's'}.`
    : 'Operational confidence could not be evaluated for this environment.';
  const orb = document.querySelector('.confidence-score-orb');
  if (orb) {
    orb.dataset.confidence = state;
    orb.style.setProperty('--confidence-value', available ? score : 0);
  }
  for (const key of ['state','recovery','host','storage','network','resources']) {
    const el = $(`#confidence-${key}`);
    if (!el) continue;
    const value = available && Number.isFinite(data.categories?.[key])
      ? Math.max(0, Math.min(100, Math.round(data.categories[key]))) : null;
    el.textContent = value === null ? '—' : `${value}%`;
    el.closest('article').dataset.confidence = value === null ? 'unknown' : confidenceClass(value);
  }
  const top = available ? data.recommendations?.[0] : null;
  $('#confidence-advisor-message').innerHTML = !available
    ? 'Recommendations are unavailable until operational confidence can be evaluated.'
    : top
      ? `<b>${escapeHtml(top.workload)}:</b> ${escapeHtml(top.title || top.category)} — ${escapeHtml(top.text)} <span class="confidence-gain">Workload potential +${escapeHtml(top.potentialGain)} · ≈${escapeHtml(top.estimatedMinutes || 5)} min</span>`
      : 'No immediate confidence improvements were identified.';
  // Placement risk is advisory; it is not a scored factor or an assumed Low state.
  const risk = available ? data.placementRisk : null;
  $('#confidence-placement-risk')?.classList.toggle('hidden', !risk);
  $('#confidence-placement-risk-text').textContent = risk?.message || '';
  const why = $('#confidence-why');
  why.disabled = !available;
  if (!available) {
    $('#confidence-details').classList.add('hidden');
    why.setAttribute('aria-expanded', 'false');
  }
  why.onclick = () => {
    const hidden = $('#confidence-details').classList.toggle('hidden');
    why.setAttribute('aria-expanded', String(!hidden));
  };
  const jarvis = $('#confidence-jarvis');
  jarvis.disabled = !available || !top || !appState.assistantEnabled;
  jarvis.title = !appState.assistantEnabled ? 'Configure Jarvis to request a fix proposal.' : !top ? 'No confidence improvement is currently recommended.' : 'Ask Jarvis to propose a fix for this recommendation.';
  jarvis.onclick = () => {
    if (jarvis.disabled) return;
    askJarvisAbout(`Review this Confidence Advisor recommendation and propose a fix. Explain the steps and use the existing approval flow before changes.\n${JSON.stringify({ workload: top.workload, recommendation: top.title || top.category, reason: top.text, signal: top.signal, workloadPotentialGain: top.potentialGain, infrastructureScore: score })}`);
  };
}

export function confidenceClass(score) { return score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 55 ? 'attention' : 'risk'; }

export function renderDrawerConfidence(inst) {
  const data = confidenceByInstance.get(inst.name);
  if (!data) {
    $('#drawer-confidence-score').textContent = '—'; $('#drawer-confidence-label').textContent = 'Unavailable';
    $('#drawer-confidence-reason').textContent = 'Confidence data is not available for this workload.';
    $('#drawer-confidence-factors').innerHTML = ''; $('#drawer-confidence-recommendations').innerHTML = '';
    $('#drawer-confidence-explain')?.classList.add('hidden');
    $('#drawer-confidence-suggest')?.classList.add('hidden');
    $('#drawer-confidence-explain-note')?.classList.add('hidden');
    return;
  }
  $('#drawer-confidence-score').textContent = String(data.score);
  $('#drawer-confidence-label').textContent = data.label;
  const card = document.querySelector('.workload-confidence-card'); if (card) card.dataset.confidence = confidenceClass(data.score);
  const weakest = [...data.factors].sort((a,b) => (a.earned/a.maximum) - (b.earned/b.maximum))[0];
  $('#drawer-confidence-reason').textContent = weakest?.reason || 'All evaluated signals are healthy.';
  $('#drawer-confidence-factors').innerHTML = data.factors.map((factor) => `<div class="confidence-factor"><span><b>${escapeHtml(factor.label)}</b><small>${escapeHtml(factor.reason)}</small></span><strong>${factor.earned}/${factor.maximum}</strong></div>`).join('');
  $('#drawer-confidence-recommendations').innerHTML = data.recommendations.length
    ? `<h4>Recommended next actions</h4>${data.recommendations.map((rec) => `<p><b>${escapeHtml(rec.title || rec.category)}</b>: ${escapeHtml(rec.text)} <span class="confidence-gain">+${rec.potentialGain} · ≈${rec.estimatedMinutes || 5} min</span></p>`).join('')}`
    : '<h4>Recommended next actions</h4><p>No action is currently required.</p>';
  const showExplain = appState.assistantEnabled && confidenceClass(data.score) !== 'excellent';
  const explainBtn = $('#drawer-confidence-explain');
  explainBtn?.classList.toggle('hidden', !showExplain);
  $('#drawer-confidence-explain-note')?.classList.toggle('hidden', !showExplain);
  if (explainBtn) explainBtn.onclick = () => openExplainDialog(formatConfidenceForExplain(inst.name, data), 'confidence', inst.name);
  const suggestBtn = $('#drawer-confidence-suggest');
  suggestBtn?.classList.toggle('hidden', !showExplain);
  if (suggestBtn) suggestBtn.onclick = () => askJarvisAbout(`Suggest how to improve this workload's confidence score:\n${formatConfidenceForExplain(inst.name, data)}`);
}

function formatConfidenceForExplain(name, data) {
  const factorLines = data.factors.map((f) => `- ${f.label}: ${f.earned}/${f.maximum} — ${f.reason}`).join('\n');
  return `Workload: ${name}\nConfidence score: ${data.score}/100 (${data.label})\nFactor breakdown:\n${factorLines}`;
}
