// Host access → Scheduled updates: rolling OS updates that run by themselves at a weekday and
// time, inside a maintenance window, with a report to the Notifications destination. The
// Dashboard runs them with an operator API token saved here.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STATUS = {succeeded: ['Updated', 'good'], failed: ['Failed', 'bad'], skipped: ['Skipped', 'warn'], 'nothing-to-do': ['Up to date', ''], missed: ['Missed', 'warn'], running: ['Running', 'blue']};
const at = (iso) => new Date(iso).toLocaleString(undefined, {weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});
export const daysText = (days) => (days.length === 7 ? 'Every day' : days.join(',') === '1,2,3,4,5' ? 'Weekdays' : days.map((d) => DAYS[d]).join(', '));

export function createUpdateSchedules({api, panel, notify, rerender, getSnapshot, now = () => Date.now()}) {
  let data = null, error = null, loadedAt = 0, deleteArmed = null;
  // Fetched when stale (every 10 seconds while a scheduled update runs), then drawn once.
  async function load(force = false) {
    if (!force && loadedAt && now() - loadedAt < (data?.running || data?.schedules?.some((s) => s.lastRun?.status === 'running') ? 10000 : 30000)) return false;
    loadedAt = now();
    try { data = await api('/api/workspace/update-schedules'); error = null; } catch (e) { error = e.message; }
    return true;
  }
  // While a scheduled update runs, check every 5 seconds without waiting for the page refresh.
  let polling = null;
  const isRunning = () => !!(data?.running || data?.schedules?.some((s) => s.lastRun?.status === 'running'));
  function poll() {
    if (polling || !isRunning()) return;
    polling = setTimeout(async () => { polling = null; if (!document.querySelector('[data-update-schedules]')) return; await load(true); rerender(); poll(); }, 5000);
  }
  function render() {
    void load().then((fetched) => { if (fetched) rerender(); poll(); }).catch(() => {});
    return inner();
  }
  function inner() {
    const body = error ? `<div class="callout">${esc(error)}</div>` : !data ? '<p class="muted">Reading schedules…</p>' : content();
    return `<div data-update-schedules>${panel('Scheduled updates', 'Rolling OS updates that run by themselves: the same review as above, inside a maintenance window so nothing pages you, with a report to your Notifications destination.', body)}</div>`;
  }
  function content() {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const servers = getSnapshot()?.fleet?.data || [];
    const token = data.token.set
      ? `<div class="mini-row"><span class="pill good">Token saved</span><div><strong>${esc(data.token.name)}</strong><small>${esc(data.token.role)} · saved by ${esc(data.token.savedBy || 'unknown')} ${esc(data.token.savedAt || '')}</small></div><button class="secondary push" data-schedule-token-clear>Remove token</button></div>`
      : `<form class="token-form" data-schedule-token><label>Operator API token<input name="token" type="password" autocomplete="off" placeholder="anx_…" required></label><button class="secondary">Save token</button><p class="muted">Scheduled updates act in Incus Control with this token. Create one under <a href="#administration">Administration → API tokens</a> with the <b>operator</b> role and expiry <b>Never</b> (it is shown once: copy it), then paste it here. The weekly report uses it too.</p></form>`;
    const rows = data.schedules.length ? data.schedules.map((s) => {
      const [label, tone] = s.lastRun ? STATUS[s.lastRun.status] || [s.lastRun.status, ''] : ['Not run yet', ''];
      return `<div class="mini-row"><label class="schedule-toggle" title="${s.enabled ? 'Enabled' : 'Paused'}"><input type="checkbox" data-schedule-enable="${esc(s.id)}" ${s.enabled ? 'checked' : ''} aria-label="Enable ${esc(s.name)}"></label><div><strong>${esc(s.name)}</strong> · ${esc(s.serverName)}<small>${esc(daysText(s.days))} at ${esc(s.time)} (${esc(s.timeZone)}) · ${s.enabled && s.nextRunAt ? `next ${esc(at(s.nextRunAt))}` : 'paused'}</small>${s.lastRun ? `<small><span class="pill ${tone}">${esc(label)}</span> ${s.lastRun.endedAt || s.lastRun.startedAt ? esc(at(s.lastRun.endedAt || s.lastRun.startedAt)) : ''}${s.lastRun.manual ? ' (run now)' : ''} · ${esc(s.lastRun.message || '')}</small>` : ''}</div><div class="push"><button class="secondary" data-schedule-run="${esc(s.id)}" ${data.running || !data.token.set ? 'disabled' : ''}>Run now</button> <button class="secondary" data-schedule-delete="${esc(s.id)}">${deleteArmed === s.id ? 'Confirm delete' : 'Delete'}</button></div></div>`;
    }).join('') : '<p class="muted">No schedules yet.</p>';
    const form = `<form class="maintenance-form" data-schedule-form><label>Name<input name="name" maxlength="48" placeholder="For example: Sunday patching" required></label><label>Connection<select name="serverId">${servers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></label><fieldset class="schedule-days"><legend>Days</legend>${DAYS.map((d, i) => `<label><input type="checkbox" name="day" value="${i}" ${i === 0 ? 'checked' : ''}> ${d}</label>`).join('')}</fieldset><label>Time<input name="time" type="time" value="03:00" required></label><button class="secondary">Add schedule</button><p class="muted">Times are in your time zone, ${esc(tz)}. Anvilonix Hosts updates one host at a time and never the member it runs on.</p></form>`;
    const notes = [!data.hostsConfigured ? '<div class="callout">Anvilonix Hosts is not configured, so scheduled updates cannot run.</div>' : ''].join('');
    return `${notes}${token}${form}<div class="display-list">${rows}</div>`;
  }
  function bind(root = document) {
    const after = async (call, ok) => { try { await call(); if (ok) notify(ok); } catch (e) { notify(e.message, 'error'); } await load(true); rerender(); };
    const tf = root.querySelector('[data-schedule-token]');
    if (tf) tf.onsubmit = (e) => { e.preventDefault(); after(() => api('/api/workspace/update-schedules/token', {method: 'PUT', body: JSON.stringify({token: tf.elements.token.value})}), 'Token saved for scheduled updates.'); };
    root.querySelector('[data-schedule-token-clear]')?.addEventListener('click', () => after(() => api('/api/workspace/update-schedules/token', {method: 'DELETE'}), 'Token removed. Schedules will not run until one is saved.'));
    const f = root.querySelector('[data-schedule-form]');
    if (f) f.onsubmit = (e) => {
      e.preventDefault();
      const days = [...f.querySelectorAll('[name="day"]:checked')].map((x) => Number(x.value));
      after(() => api('/api/workspace/update-schedules', {method: 'POST', body: JSON.stringify({name: f.elements.name.value.trim(), serverId: f.elements.serverId.value, days, time: f.elements.time.value, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'})}), 'Schedule added.');
    };
    root.querySelectorAll('[data-schedule-enable]').forEach((b) => { b.onchange = () => after(() => api(`/api/workspace/update-schedules/${encodeURIComponent(b.dataset.scheduleEnable)}`, {method: 'PUT', body: JSON.stringify({enabled: b.checked})}), b.checked ? 'Schedule enabled.' : 'Schedule paused.'); });
    root.querySelectorAll('[data-schedule-run]').forEach((b) => { b.onclick = () => after(() => api(`/api/workspace/update-schedules/${encodeURIComponent(b.dataset.scheduleRun)}/run`, {method: 'POST', body: '{}'}), 'Scheduled update started. It scans, reviews, and updates only if the review passes.'); });
    root.querySelectorAll('[data-schedule-delete]').forEach((b) => { b.onclick = () => { const id = b.dataset.scheduleDelete; if (deleteArmed !== id) { deleteArmed = id; rerender(); return; } deleteArmed = null; after(() => api(`/api/workspace/update-schedules/${encodeURIComponent(id)}`, {method: 'DELETE'}), 'Schedule deleted.'); }; });
  }
  return {render, bind, load};
}
