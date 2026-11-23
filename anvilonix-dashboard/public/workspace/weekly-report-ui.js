// Administration → Weekly report: a short summary of the week sent to the Notifications
// destination on a chosen day and time, with a preview and Send now.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const at = (iso) => new Date(iso).toLocaleString(undefined, {weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});

export function createWeeklyReportUI({api, panel, notify, rerender, now = () => Date.now()}) {
  let data = null, error = null, loadedAt = 0, preview = null, busy = null;
  async function load(force = false) {
    if (!force && loadedAt && now() - loadedAt < 60000) return false;
    loadedAt = now();
    try { data = await api('/api/workspace/weekly-report'); error = null; } catch (e) { error = e.message; }
    return true;
  }
  function render() {
    void load().then((fetched) => { if (fetched) rerender(); });
    let body;
    if (error) body = `<div class="callout">${esc(error)}</div>`;
    else if (!data) body = '<p class="muted">Reading…</p>';
    else {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const needToken = data.tokenSet ? '' : '<div class="callout" data-report-need-token>The report is sent through Incus Control with an operator API token. Create one under <a href="#administration" data-goto-api-tokens>Administration → API tokens</a> (role <b>operator</b>, expiry <b>Never</b>), copy it, then save it under <a href="#hosts">Host access → Scheduled updates</a>. Scheduled updates use the same token.</div>';
      const last = data.lastSent ? (data.lastSent.delivered ? `Last sent ${esc(at(data.lastSent.at))}: delivered.` : `Last attempt ${esc(at(data.lastSent.at))}: not delivered.`) : 'Not sent yet.';
      const failed = data.lastSent && !data.lastSent.delivered ? `<div class="callout" data-report-failed>The last report (${esc(at(data.lastSent.at))}) was not delivered: ${esc(data.lastSent.reason || 'unknown reason')}.</div>` : '';
      body = `${needToken}${failed}<form class="maintenance-form" data-report-form><label class="report-enable"><input type="checkbox" name="enabled" ${data.enabled ? 'checked' : ''}> Send every week</label><label>Day<select name="day">${DAYS.map((d, i) => `<option value="${i}" ${i === data.day ? 'selected' : ''}>${d}</option>`).join('')}</select></label><label>Time<input name="time" type="time" value="${esc(data.time)}" required></label><button class="secondary">Save</button><p class="muted">In your time zone, ${esc(tz)}. ${data.enabled && data.nextRunAt ? `Next: ${esc(at(data.nextRunAt))}.` : 'Off.'} ${last} It is sent as info, or as a warning when something needs attention; a destination set to warnings and critical only drops quiet weeks.</p></form><div class="report-actions"><button class="secondary" data-report-preview ${busy || !data.tokenSet ? 'disabled' : ''}>${busy === 'preview' ? 'Gathering…' : 'Preview'}</button><button class="secondary" data-report-send ${busy || !data.tokenSet ? 'disabled' : ''}>${busy === 'send' ? 'Sending…' : 'Send now'}</button></div>${preview ? `<div class="report-preview"><strong>${esc(preview.title)}</strong> <span class="pill ${preview.severity === 'warning' ? 'warn' : ''}">${esc(preview.severity)}</span><pre>${esc(preview.message)}</pre></div>` : ''}`;
    }
    return panel('Weekly report', 'A short summary of the week sent to your Notifications destination: uptime and outages, certificates, alerts, capacity forecasts, right-sizing, backups and scheduled updates.', body);
  }
  function bind(root = document) {
    // The API tokens panel is on this page: scroll to it rather than reload the page.
    root.querySelector('[data-goto-api-tokens]')?.addEventListener('click', (e) => { const t = [...root.querySelectorAll('.panel h2')].find((h) => h.textContent === 'API tokens'); if (t) { e.preventDefault(); t.scrollIntoView({behavior: 'smooth', block: 'start'}); } });
    const f = root.querySelector('[data-report-form]');
    if (f) f.onsubmit = async (e) => {
      e.preventDefault();
      try {
        data = {...data, ...await api('/api/workspace/weekly-report', {method: 'PUT', body: JSON.stringify({enabled: f.elements.enabled.checked, day: Number(f.elements.day.value), time: f.elements.time.value, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'})})};
        notify(data.enabled ? `Weekly report on: next ${at(data.nextRunAt)}.` : 'Weekly report off.');
      } catch (err) { notify(err.message, 'error'); }
      rerender();
    };
    const act = async (kind, path, done) => {
      busy = kind; rerender();
      try { const r = await api(path, {method: 'POST', body: '{}', timeoutMs: 120000}); preview = r; done(r); } catch (err) { notify(err.message, 'error'); }
      busy = null; await load(true); rerender();
    };
    root.querySelector('[data-report-preview]')?.addEventListener('click', () => act('preview', '/api/workspace/weekly-report/preview', () => {}));
    root.querySelector('[data-report-send]')?.addEventListener('click', () => act('send', '/api/workspace/weekly-report/send', (r) => notify(r.delivered ? 'Weekly report sent.' : `Report not delivered: ${r.reason || 'unknown reason'}.`, r.delivered ? undefined : 'error')));
  }
  // Leaving Administration forgets the preview, and the next visit reloads (the token may have been saved meanwhile).
  const leave = () => { preview = null; loadedAt = 0; };
  return {render, bind, leave};
}
