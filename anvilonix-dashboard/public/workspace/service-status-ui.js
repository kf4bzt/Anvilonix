// Service checks from Monitoring in the workspace: a Services panel on the Monitoring page
// (state, uptime over 24 hours, 7 days and 30 days, response time, history charts and recent
// incidents), and the Status page panel under Administration that creates or turns off the
// shared, read-only status page link.
import {icon} from './icons.js';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const STATE = {up: ['Up', 'good'], failing: ['Failing', 'warn'], down: ['Down', 'bad'], pending: ['Checking', '']};
const CERT_LEVEL = {ok: ['Valid', 'good'], warning: ['Expiring soon', 'warn'], critical: ['Expiring', 'bad'], error: ['Unreadable', 'warn'], pending: ['Checking', '']};
export const daysText = (d) => (d === null || d === undefined ? '' : d <= 0 ? 'expired' : d < 1 ? 'within a day' : `in ${Math.floor(d)} day${Math.floor(d) === 1 ? '' : 's'}`);
export const uptimeText = (v) => (v === null || v === undefined ? '—' : `${v >= 100 ? 100 : v.toFixed(v >= 99.9 ? 2 : 1)}%`);
export function durationText(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
}

export function createServiceStatus({api, panel, source, charts, notify, rerender, now = () => Date.now()}) {
  let data = null, error = null, loadedAt = 0, open = null;
  let page = null, pageLoadedAt = 0, newLink = null, offArmed = false;

  async function load(force = false) {
    if (!force && now() - loadedAt < 30000) return;
    loadedAt = now();
    try { data = await api('/api/monitoring/services'); error = null; } catch (e) { data = null; error = e.status === 503 ? null : e.message; }
  }

  // The Monitoring page panels; nothing when Monitoring checks no services or certificates.
  function render() {
    if (error) return panel('Services', 'Service checks from Monitoring.', `<div class="callout">${esc(error)}</div>`);
    if (!data) return '';
    return servicesPanel() + certificatesPanel();
  }
  function certificatesPanel() {
    const certs = data.certificates || [];
    if (!certs.length) return '';
    const rows = certs.map((c) => {
      const [label, tone] = c.level === 'critical' && c.daysLeft !== null && c.daysLeft <= 0 ? ['Expired', 'bad'] : CERT_LEVEL[c.level] || CERT_LEVEL.pending;
      const notes = [c.error, c.trusted === false ? 'Not trusted (self-signed or private CA)' : '', c.nameMatches === false ? 'Does not match the host name' : ''].filter(Boolean).join(' · ');
      return `<tr><td><strong>${esc(c.name)}</strong><small>${esc(c.host)}${c.port === 443 ? '' : `:${esc(c.port)}`}${c.source === 'service' ? ' · service check' : ''}</small></td><td><span class="pill ${tone}">${label}</span>${c.alerting ? '<small>alert sent</small>' : ''}</td><td>${c.validTo ? esc(c.validTo.slice(0, 10)) : '—'}<small>${esc(daysText(c.daysLeft))}</small></td><td>${esc(c.issuer || '—')}${notes ? `<small>${esc(notes)}</small>` : ''}</td></tr>`;
    }).join('');
    return panel('Certificates', 'HTTPS certificates Monitoring checks every 6 hours: every HTTPS service check, and hosts listed in CERTIFICATE_CHECKS_JSON. The Certificate expiring alert rule sets the warning days.',
      `<div class="table-wrap service-table"><table><thead><tr><th>HOST</th><th>STATE</th><th>EXPIRES</th><th>ISSUER</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  }
  function servicesPanel() {
    if (!data.services.length) return '';
    const rows = data.services.map((s) => {
      const [label, tone] = STATE[s.state] || STATE.pending;
      const history = open === s.name ? `<tr class="service-history-row"><td colspan="6">${charts.block('service', s.name)}</td></tr>` : '';
      return `<tr><td><strong>${esc(s.name)}</strong><small>${esc(s.url || '')}</small></td><td><span class="pill ${tone}">${label}</span>${s.state === 'down' && s.downSince ? `<small>since ${esc(s.downSince)}</small>` : s.error ? `<small>${esc(s.error)}</small>` : ''}</td><td>${uptimeText(s.uptime['24h'])}</td><td>${uptimeText(s.uptime['7d'])}</td><td>${uptimeText(s.uptime['30d'])}</td><td>${s.latencyMs === null ? '—' : `${esc(s.latencyMs)} ms`}${s.avgLatencyMs24h !== null ? `<small>24h avg ${esc(s.avgLatencyMs24h)} ms</small>` : ''}<button type="button" class="text-link" data-service-history="${esc(s.name)}" aria-expanded="${open === s.name}">${open === s.name ? 'Hide history' : 'History'}</button></td></tr>${history}`;
    }).join('');
    const incidents = data.incidents.slice(0, 5);
    const incidentList = incidents.length
      ? `<ul class="insight-list">${incidents.map((i) => `<li class="insight ${i.end ? '' : 'insight-critical'}"><div><strong>${esc(i.name)} ${i.end ? `was down for ${durationText(Date.parse(i.end) - Date.parse(i.start))}` : 'is down'}</strong><small>${esc(i.start)}${i.end ? ` – ${esc(i.end)}` : ' – now'}${i.error ? ` · ${esc(i.error)}` : ''}</small></div></li>`).join('')}</ul>`
      : '<p class="muted insight-note">No incidents in the last 30 days.</p>';
    return panel('Services', 'HTTP checks Monitoring runs. Uptime is the share of checks that passed.',
      `<div class="table-wrap service-table"><table><thead><tr><th>SERVICE</th><th>STATE</th><th>24H</th><th>7D</th><th>30D</th><th>RESPONSE</th></tr></thead><tbody>${rows}</tbody></table></div><h3 class="insight-head">Recent incidents</h3>${incidentList}`,
      source({status: 'connected'}));
  }

  function loadPage(force = false) {
    if (!force && page && now() - pageLoadedAt < 60000) return;
    pageLoadedAt = now();
    api('/api/workspace/status-page').then((p) => { page = p; rerender(); }).catch(() => {});
  }
  // Administration: create, replace or turn off the status page link.
  function statusPagePanel() {
    loadPage();
    const p = page;
    const fresh = newLink ? `<div class="callout display-link"><span><strong>Status page link</strong> (shown once). Anyone with it can see service names, whether they are up, uptime and incidents, but not addresses or errors.</span><div class="display-link-row"><code>${esc(newLink)}</code><button type="button" class="copy-button" data-copy="${esc(newLink)}" aria-label="Copy status page link" title="Copy">${icon('copy')}</button></div></div>` : '';
    let body;
    if (!p) body = '<p class="muted">Reading status page…</p>';
    else if (!p.available) body = '<div class="callout">The status page needs Anvilonix Monitoring with service checks.</div>';
    else body = `${fresh}<div class="mini-row"><span class="instance-icon">${icon('globe')}</span><div><strong>${p.enabled ? 'On' : 'Off'}</strong><small>${p.enabled ? `Link created by ${esc(p.createdBy || 'unknown')} ${esc(p.createdAt)}` : 'No link exists.'}</small></div><div class="push"><button class="secondary" data-status-page-create>${p.enabled ? 'Replace link' : 'Create link'}</button>${p.enabled ? ` <button class="secondary" data-status-page-off>${offArmed ? 'Confirm turn off' : 'Turn off'}</button>` : ''}</div></div>`;
    return panel('Status page', 'A read-only page of service status to share, without signing in. Replacing the link stops the old one.', body);
  }

  function bind(root = document) {
    root.querySelectorAll('[data-service-history]').forEach((b) => b.addEventListener('click', () => { open = open === b.dataset.serviceHistory ? null : b.dataset.serviceHistory; rerender(); }));
    root.querySelector('[data-status-page-create]')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { const r = await api('/api/workspace/status-page', {method: 'POST', body: '{}'}); newLink = `${location.origin}/status/#${r.key}`; offArmed = false; page = {available: true, enabled: true, createdAt: r.createdAt, createdBy: r.createdBy}; notify('Status page link created. Copy it now: it is shown once.'); }
      catch (err) { notify(err.message, 'error'); }
      rerender();
    });
    root.querySelector('[data-status-page-off]')?.addEventListener('click', async () => {
      if (!offArmed) { offArmed = true; rerender(); return; }
      offArmed = false;
      try { await api('/api/workspace/status-page', {method: 'DELETE'}); page = {available: true, enabled: false}; newLink = null; notify('Status page turned off. The link no longer works.'); }
      catch (err) { notify(err.message, 'error'); }
      rerender();
    });
  }
  // Leaving Administration forgets the one-time link and any armed confirmation.
  const leave = () => { newLink = null; offArmed = false; };

  const names = () => (data?.services || []).map((s) => s.name);
  return {load, render, statusPagePanel, bind, leave, names};
}
