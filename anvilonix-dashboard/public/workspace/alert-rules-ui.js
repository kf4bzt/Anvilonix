const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function alertRulesUI({ api, getSnapshot, heading, panel, empty, source }) {
  let config = null;

  async function load() {
    try {
      const data = await api('/api/alert-config');
      config = data.config || {};
    } catch (e) {
      config = null;
    }
  }

  function renderRuleRow(name, rule) {
    const enabled = rule.enabled !== false;
    const threshold = rule.thresholdPct != null ? `${rule.thresholdPct}%` : 'N/A';
    const hours = rule.thresholdHours != null ? `${rule.thresholdHours}h` : 'N/A';
    return `<tr><td>${esc(name)}</td><td><span class="status-dot ${enabled ? 'ok' : 'muted'}"></span> ${enabled ? 'Enabled' : 'Disabled'}</td><td>${threshold}</td><td>${hours}</td></tr>`;
  }

  function render() {
    if (!config) {
      return heading('Alert rules', 'Review and configure alert thresholds.', empty('Configuration unavailable', 'Alert rule settings could not be read.'));
    }

    const rules = config.rules || {};
    const webhook = config.webhook;
    const digest = config.digest;

    const tableRows = Object.entries(rules).map(([name, rule]) => renderRuleRow(name, rule)).join('');

    let webhookStatus = 'Not configured';
    if (webhook) {
      webhookStatus = `${esc(webhook.url)} (${esc(webhook.flavor || 'generic')})`;
    }

    let digestStatus = 'Disabled';
    if (digest?.enabled) {
      digestStatus = `Every ${digest.intervalHours || 24} hours`;
    }

    return heading('Alert rules', 'Thresholds, notifications and digest schedule.', '') +
      panel('Active rules', 'Control evaluates these rules every collection cycle.',
        `<div class="table-wrap"><table><thead><tr><th>RULE</th><th>STATE</th><th>THRESHOLD %</th><th>TIME THRESHOLD</th></tr></thead><tbody>${tableRows}</tbody></table></div>`,
        source({ status: 'connected' })) +
      panel('Notifications', 'Webhook delivery for new alerts.',
        `<dl class="fact-list"><div><dt>WEBHOOK URL</dt><dd>${esc(webhookStatus)}</dd></div><div><dt>DIGEST SCHEDULE</dt><dd>${esc(digestStatus)}</dd></div></dl>`,
        source({ status: 'connected' }));
  }

  return { load, render };
}
