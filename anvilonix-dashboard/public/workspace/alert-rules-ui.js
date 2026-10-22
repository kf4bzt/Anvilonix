const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const URL_PATH = '/api/workspace/alert-config';

export function alertRulesUI({ api, heading, panel, empty, source, rerender, notify }) {
  let config = null;
  let editing = false;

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
    const webhook = config.webhook ? `${esc(config.webhook.host)} (${esc(config.webhook.flavor)})` : 'Not configured';
    const digestStatus = editing
      ? `<label><input type="checkbox" data-alert-digest-enabled ${digest.enabled ? 'checked' : ''}> Send digest every <input type="number" data-alert-digest-hours value="${esc(digest.intervalHours)}" min="1" max="168" required aria-label="Digest interval hours"> hours</label>`
      : esc(digest.enabled ? `Every ${digest.intervalHours} hours` : 'Disabled');
    const actions = editing
      ? '<button class="primary" data-alert-save>Save changes</button><button class="secondary" data-alert-cancel>Cancel</button>'
      : '<button class="secondary" data-alert-edit>Edit rules</button>';
    return heading('Alert rules', 'Thresholds, notifications and digest schedule.', actions) +
      panel('Active rules', 'Control evaluates these rules every collection cycle.',
        `<div class="table-wrap"><table><thead><tr><th>RULE</th><th>STATE</th><th>THRESHOLD %</th><th>TIME THRESHOLD</th></tr></thead><tbody>${Object.entries(config.rules).map(([n, r]) => ruleRow(n, r)).join('')}</tbody></table></div>`,
        source({ status: 'connected' })) +
      panel('Notifications', 'Webhook delivery for new alerts. The webhook is managed in Control; only its host is shown.',
        `<dl class="fact-list"><div><dt>WEBHOOK</dt><dd>${webhook}</dd></div><div><dt>DIGEST SCHEDULE</dt><dd>${digestStatus}</dd></div></dl>`,
        source({ status: 'connected' }));
  }

  function bind() {
    const $ = s => document.querySelector(s);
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
