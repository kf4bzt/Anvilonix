const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const URL_PATH = '/api/workspace/alert-config';

export function alertRulesUI({ api, heading, panel, empty, source, rerender, notify }) {
  let config = null;
  let editing = false;
  let webhookEditing = false;

  async function load() {
    try { config = await api(URL_PATH); } catch { config = null; }
  }

  function ruleRow(name, rule) {
    const on = rule.enabled !== false;
    const pct = rule.thresholdPct != null, hours = rule.thresholdHours != null;
    if (!editing) return `<tr><td>${esc(name)}</td><td><span class="status-dot ${on ? 'ok' : 'muted'}"></span> ${on ? 'Enabled' : 'Disabled'}</td><td>${pct ? `${esc(rule.thresholdPct)}%` : 'N/A'}</td><td>${hours ? `${esc(rule.thresholdHours)}h` : 'N/A'}</td></tr>`;
    const num = (key, value, max) => value == null ? 'N/A' : `<input type="number" data-alert-${key}="${esc(name)}" value="${esc(value)}" min="1" max="${max}" required aria-label="${esc(name)} ${key}">`;
    return `<tr><td>${esc(name)}</td><td><label><input type="checkbox" data-alert-enabled="${esc(name)}" ${on ? 'checked' : ''}> Enabled</label></td><td>${num('pct', pct ? rule.thresholdPct : null, 100)}</td><td>${num('hours', hours ? rule.thresholdHours : null, 8760)}</td></tr>`;
  }

  function render() {
    if (!config) return heading('Alert rules', 'Review and configure alert thresholds.', empty('Configuration unavailable', 'Alert rule settings could not be read.'));
    const digest = config.digest || {};
    const w = config.webhook;
    const webhook = webhookEditing
      ? `<div class="workspace-form"><label>Webhook URL (leave blank to keep the current one)<input data-webhook-url placeholder="${w ? 'unchanged: ' + esc(w.host) : 'https://hooks.example.com/…'}" autocomplete="off"></label><label>Format<select data-webhook-flavor>${['generic', 'slack', 'discord'].map(f => `<option ${w?.flavor === f ? 'selected' : ''}>${f}</option>`).join('')}</select></label><label>Auth header name (optional)<input data-webhook-header value="${esc(w?.authHeader || '')}" maxlength="64" placeholder="Authorization"></label><label>Auth value (never shown again; blank keeps the stored one)<input data-webhook-secret type="password" autocomplete="new-password"></label><label>Type the webhook host to confirm<input data-webhook-confirm required autocomplete="off"></label><p class="muted">Control sends alerts to this address from the server. Changing the destination removes the stored auth value unless you enter a new one.</p><div class="actions"><button class="primary" data-webhook-save>Save webhook</button>${w ? '<button class="secondary" data-webhook-remove>Remove webhook</button>' : ''}<button class="secondary" data-webhook-cancel>Cancel</button></div></div>`
      : (w ? `${esc(w.host)} (${esc(w.flavor)}${w.authHeader ? ', auth header ' + esc(w.authHeader) : ''}) <button class="secondary" data-webhook-edit>Edit</button> <button class="secondary" data-webhook-test>Send test</button>` : 'Not configured <button class="secondary" data-webhook-edit>Add webhook</button>');
    const digestStatus = editing
      ? `<label><input type="checkbox" data-alert-digest-enabled ${digest.enabled ? 'checked' : ''}> Send digest every <input type="number" data-alert-digest-hours value="${esc(digest.intervalHours)}" min="1" max="168" required aria-label="Digest interval hours"> hours</label>`
      : esc(digest.enabled ? `Every ${digest.intervalHours} hours` : 'Disabled') + (digest.enabled && w ? ' <button class="secondary" data-digest-send>Send digest now</button>' : '');
    const actions = editing
      ? '<button class="primary" data-alert-save>Save changes</button><button class="secondary" data-alert-cancel>Cancel</button>'
      : '<button class="secondary" data-alert-edit>Edit rules</button>';
    return heading('Alert rules', 'Thresholds, notifications and digest schedule.', actions) +
      panel('Active rules', 'Control evaluates these rules every collection cycle.',
        `<div class="table-wrap"><table><thead><tr><th>RULE</th><th>STATE</th><th>THRESHOLD %</th><th>TIME THRESHOLD</th></tr></thead><tbody>${Object.entries(config.rules).map(([n, r]) => ruleRow(n, r)).join('')}</tbody></table></div>`,
        source({ status: 'connected' })) +
      panel('Notifications', 'Webhook delivery for new alerts. The URL and auth value are never shown after saving; only the host is.',
        `<dl class="fact-list"><div><dt>WEBHOOK</dt><dd>${webhook}</dd></div><div><dt>DIGEST SCHEDULE</dt><dd>${digestStatus}</dd></div></dl>`,
        source({ status: 'connected' }));
  }

  function bind() {
    const $ = s => document.querySelector(s);
    const hook = async (call, ok) => { try { const r = await call(); if (r.rules) config = r; notify(ok + (r.warnings?.length ? ' ' + r.warnings.join(' ') : '')); webhookEditing = false; } catch (err) { notify(err.message); } rerender(); };
    $('[data-webhook-edit]')?.addEventListener('click', () => { webhookEditing = true; rerender(); });
    $('[data-digest-send]')?.addEventListener('click', e => { e.target.disabled = true; hook(() => api(URL_PATH + '/digest/send-now', { method: 'POST', body: '{}' }), 'Digest sent to the webhook.'); });
    $('[data-webhook-cancel]')?.addEventListener('click', () => { webhookEditing = false; rerender(); });
    $('[data-webhook-test]')?.addEventListener('click', e => { e.target.disabled = true; hook(() => api(URL_PATH + '/webhook/test', { method: 'POST', body: '{}' }), 'Test message delivered.'); });
    $('[data-webhook-save]')?.addEventListener('click', e => { const body = { url: $('[data-webhook-url]').value.trim() || undefined, flavor: $('[data-webhook-flavor]').value, authHeader: $('[data-webhook-header]').value.trim(), secret: $('[data-webhook-secret]').value || undefined, confirmHost: $('[data-webhook-confirm]').value.trim() }; e.target.disabled = true; hook(() => api(URL_PATH + '/webhook', { method: 'PUT', body: JSON.stringify(body) }), 'Webhook saved. Use Send test to check delivery.'); });
    $('[data-webhook-remove]')?.addEventListener('click', e => { e.target.disabled = true; hook(() => api(URL_PATH + '/webhook', { method: 'DELETE', body: JSON.stringify({ confirmHost: $('[data-webhook-confirm]').value.trim() }) }), 'Webhook removed.'); });
    $('[data-alert-edit]')?.addEventListener('click', () => { editing = true; rerender(); });
    $('[data-alert-cancel]')?.addEventListener('click', () => { editing = false; rerender(); });
    $('[data-alert-save]')?.addEventListener('click', async e => {
      const rules = {};
      for (const el of document.querySelectorAll('[data-alert-enabled]')) {
        const name = el.dataset.alertEnabled, pct = $(`[data-alert-pct="${name}"]`), hours = $(`[data-alert-hours="${name}"]`);
        rules[name] = { enabled: el.checked, ...(pct ? { thresholdPct: Number(pct.value) } : {}), ...(hours ? { thresholdHours: Number(hours.value) } : {}) };
      }
      const digest = { enabled: $('[data-alert-digest-enabled]').checked, intervalHours: Number($('[data-alert-digest-hours]').value) };
      e.target.disabled = true;
      try { config = await api(URL_PATH, { method: 'PUT', body: JSON.stringify({ rules, digest }) }); editing = false; notify('Alert settings saved. Control applies them on its next collection cycle.'); }
      catch (err) { notify(err.message); }
      rerender();
    });
  }

  return { load, render, bind };
}
