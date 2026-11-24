const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const URL_PATH = '/api/workspace/alert-config';
const FLAVORS = { ntfy: 'ntfy', slack: 'Slack', discord: 'Discord', generic: 'Generic JSON' };
const HINTS = {
  ntfy: 'The topic URL, for example https://ntfy.sh/my-lab-alerts or your own server. Pick a hard-to-guess topic: anyone who knows a public topic can read it. For a protected topic, use auth header Authorization and value "Bearer tk_…".',
  slack: 'A Slack incoming-webhook URL (https://hooks.slack.com/services/…).',
  discord: 'A Discord channel webhook URL (https://discord.com/api/webhooks/…).',
  generic: 'Any URL that accepts a JSON POST with event, severity, title, message and ts.',
};
const RULE_LABELS = {
  serverUnreachable: 'Server unreachable', storagePressure: 'Storage pool usage', memberDown: 'Cluster member down', memberMemoryPressure: 'Member memory usage',
  memberStoragePressure: 'Member storage usage', instanceDown: 'Instance stopped unexpectedly', instanceDiskPressure: 'Instance disk usage', backupFailed: 'Backup failed',
  incusOutdated: 'Incus update available', incusVersionMismatch: 'Incus versions differ', gitopsStaleDrift: 'GitOps drift unresolved',
  instanceCpuSustained: 'Instance CPU sustained (Monitoring)', instanceMemorySustained: 'Instance memory sustained (Monitoring)', capacityForecast: 'Disk or pool forecast to fill (Monitoring)', certificateExpiry: 'Certificate expiring (Monitoring)', backupSizeLimit: 'Backup nearing its transfer limit',
};
// The rule's time threshold: field, unit shown, input maximum.
const TIME_FIELDS = [['thresholdHours', 'h', 8760], ['thresholdMinutes', ' min', 1440], ['thresholdDays', ' days', 365]];
const timeOf = rule => TIME_FIELDS.find(([f]) => rule[f] != null);
const SEVERITY_LABELS = { info: 'Everything', warning: 'Warnings and critical', critical: 'Critical only' };

export function alertRulesUI({ api, heading, panel, empty, source, rerender, notify }) {
  let config = null;
  let editing = false;
  let webhookEditing = false;

  async function load() {
    try { config = await api(URL_PATH); } catch { config = null; }
  }

  function ruleRow(name, rule) {
    const on = rule.enabled !== false;
    const pct = rule.thresholdPct != null, time = timeOf(rule), label = `${esc(RULE_LABELS[name] || name)}`;
    if (!editing) return `<tr><td>${label}</td><td><span class="status-dot ${on ? 'ok' : 'muted'}"></span> ${on ? 'Enabled' : 'Disabled'}</td><td>${pct ? `${esc(rule.thresholdPct)}%` : 'N/A'}</td><td>${time ? `${esc(rule[time[0]])}${time[1]}` : 'N/A'}</td></tr>`;
    const num = (key, value, max) => value == null ? 'N/A' : `<input type="number" data-alert-${key}="${esc(name)}" value="${esc(value)}" min="1" max="${max}" required aria-label="${esc(name)} ${key}">`;
    const timeInput = time ? `<input type="number" data-alert-time="${esc(name)}" data-alert-field="${time[0]}" value="${esc(rule[time[0]])}" min="1" max="${time[2]}" required aria-label="${esc(name)} ${time[1].trim()}">${esc(time[1])}` : 'N/A';
    return `<tr><td>${label}</td><td><label><input type="checkbox" data-alert-enabled="${esc(name)}" ${on ? 'checked' : ''}> Enabled</label></td><td>${num('pct', pct ? rule.thresholdPct : null, 100)}</td><td>${timeInput}</td></tr>`;
  }

  function render() {
    if (!config) return heading('Alert rules', 'Review and configure alert thresholds.', empty('Configuration unavailable', 'Alert rule settings could not be read.'));
    const digest = config.digest || {};
    const w = config.webhook;
    const webhook = webhookEditing
      ? `<div class="workspace-form"><label>Format<select data-webhook-flavor>${Object.entries(FLAVORS).map(([f, l]) => `<option value="${f}" ${(w?.flavor || 'ntfy') === f ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>Destination URL (leave blank to keep the current one)<input data-webhook-url placeholder="${w ? 'unchanged: ' + esc(w.host) : 'https://ntfy.sh/my-lab-alerts'}" autocomplete="off"></label><p class="muted" data-webhook-hint>${esc(HINTS[w?.flavor || 'ntfy'])}</p><label>Send alerts of at least<select data-webhook-min>${Object.entries(SEVERITY_LABELS).map(([v, l]) => `<option value="${v}" ${(w?.minSeverity || 'info') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>Auth header name (optional)<input data-webhook-header value="${esc(w?.authHeader || '')}" maxlength="64" placeholder="Authorization"></label><label>Auth value (never shown again; blank keeps the stored one)<input data-webhook-secret type="password" autocomplete="new-password"></label><label>Type the webhook host to confirm<input data-webhook-confirm required autocomplete="off"></label><p class="muted">Control sends alerts to this address from the server. Changing the destination removes the stored auth value unless you enter a new one.</p><div class="actions"><button class="primary" data-webhook-save>Save webhook</button>${w ? '<button class="secondary" data-webhook-remove>Remove webhook</button>' : ''}<button class="secondary" data-webhook-cancel>Cancel</button></div></div>`
      : (w ? `${esc(w.host)} (${esc(FLAVORS[w.flavor] || w.flavor)}, ${esc(SEVERITY_LABELS[w.minSeverity || 'info'].toLowerCase())}${w.authHeader ? ', auth header ' + esc(w.authHeader) : ''}) <button class="secondary" data-webhook-edit>Edit</button> <button class="secondary" data-webhook-test>Send test</button>` : 'Not configured <button class="secondary" data-webhook-edit>Add webhook</button>');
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
      panel('Notifications', 'Where alerts go: Control\'s alert rules, backup failures and Monitoring\'s service checks. The URL and auth value are never shown after saving; only the host is.',
        `<dl class="fact-list"><div><dt>WEBHOOK</dt><dd>${webhook}</dd></div><div><dt>DIGEST SCHEDULE</dt><dd>${digestStatus}</dd></div></dl>`,
        source({ status: 'connected' }));
  }

  function bind() {
    const $ = s => document.querySelector(s);
    const hook = async (call, ok) => { try { const r = await call(); if (r.rules) config = r; notify(ok + (r.warnings?.length ? ' ' + r.warnings.join(' ') : '')); webhookEditing = false; } catch (err) { notify(err.message); } rerender(); };
    $('[data-webhook-edit]')?.addEventListener('click', () => { webhookEditing = true; rerender(); });
    $('[data-digest-send]')?.addEventListener('click', e => { e.target.disabled = true; hook(() => api(URL_PATH + '/digest/send-now', { method: 'POST', body: '{}' }), 'Digest sent to the webhook.'); });
    $('[data-webhook-flavor]')?.addEventListener('change', e => { $('[data-webhook-hint]').textContent = HINTS[e.target.value] || ''; });
    $('[data-webhook-cancel]')?.addEventListener('click', () => { webhookEditing = false; rerender(); });
    $('[data-webhook-test]')?.addEventListener('click', e => { e.target.disabled = true; hook(() => api(URL_PATH + '/webhook/test', { method: 'POST', body: '{}' }), 'Test message delivered.'); });
    $('[data-webhook-save]')?.addEventListener('click', e => { const body = { url: $('[data-webhook-url]').value.trim() || undefined, flavor: $('[data-webhook-flavor]').value, minSeverity: $('[data-webhook-min]').value, authHeader: $('[data-webhook-header]').value.trim(), secret: $('[data-webhook-secret]').value || undefined, confirmHost: $('[data-webhook-confirm]').value.trim() }; e.target.disabled = true; hook(() => api(URL_PATH + '/webhook', { method: 'PUT', body: JSON.stringify(body) }), 'Webhook saved. Use Send test to check delivery.'); });
    $('[data-webhook-remove]')?.addEventListener('click', e => { e.target.disabled = true; hook(() => api(URL_PATH + '/webhook', { method: 'DELETE', body: JSON.stringify({ confirmHost: $('[data-webhook-confirm]').value.trim() }) }), 'Webhook removed.'); });
    $('[data-alert-edit]')?.addEventListener('click', () => { editing = true; rerender(); });
    $('[data-alert-cancel]')?.addEventListener('click', () => { editing = false; rerender(); });
    $('[data-alert-save]')?.addEventListener('click', async e => {
      const rules = {};
      for (const el of document.querySelectorAll('[data-alert-enabled]')) {
        const name = el.dataset.alertEnabled, pct = $(`[data-alert-pct="${name}"]`), time = $(`[data-alert-time="${name}"]`);
        rules[name] = { enabled: el.checked, ...(pct ? { thresholdPct: Number(pct.value) } : {}), ...(time ? { [time.dataset.alertField]: Number(time.value) } : {}) };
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
