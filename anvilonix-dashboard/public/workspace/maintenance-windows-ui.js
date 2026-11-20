// Maintenance windows in the workspace: a banner while one is active, the Maintenance panel
// on the Monitoring page (schedule, end early, recent history), and a note in an instance's
// overview when a window covers it. During a window, alerts for what it covers are not sent
// and Monitoring does not count failed checks against uptime. Windows are held by Control.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const DURATIONS = [[30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [480, '8 hours'], [1440, '1 day'], [4320, '3 days']];
const at = (iso) => new Date(iso).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});

export function scopeText(scope, serverName = (id) => id) {
  if (scope.kind === 'all') return 'Whole lab';
  if (scope.kind === 'server') return `Server ${serverName(scope.serverId)}`;
  if (scope.kind === 'instance') return `Instance ${scope.name} on ${serverName(scope.serverId)}`;
  return `Service ${scope.name}`;
}
// Whether a window covers an instance (the whole lab, its server, or the instance itself).
export const coversInstance = (w, serverId, name) => w.scope.kind === 'all' || (w.scope.serverId === serverId && (w.scope.kind === 'server' || w.scope.name === name));

export function createMaintenanceWindows({api, panel, notify, rerender, getSnapshot, getServices, isReadOnly, now = () => Date.now()}) {
  let windows = null, error = null, loadedAt = 0, kind = 'all', endArmed = null;
  const serverName = (id) => (getSnapshot()?.fleet?.data || []).find((s) => s.id === id)?.name || id;
  const live = () => (windows || []).filter((w) => w.state === 'active' || w.state === 'upcoming');

  async function load(force = false) {
    if (!force && now() - loadedAt < 30000) return;
    loadedAt = now();
    try { windows = await api('/api/workspace/maintenance'); error = null; } catch (e) { windows = null; error = e.status === 409 ? e.message : null; }
  }

  // Shown above every page while a window is active.
  function banner() {
    const active = (windows || []).filter((w) => w.state === 'active');
    if (!active.length) return '';
    return `<div class="callout maintenance-banner" role="status"><strong>Maintenance in progress:</strong> ${active.map((w) => `${esc(scopeText(w.scope, serverName))} until ${esc(at(w.endsAt))}${w.reason ? ` (${esc(w.reason)})` : ''}`).join('; ')}. Alerts for ${active.length === 1 ? 'it' : 'these'} are paused.</div>`;
  }

  function forInstance(serverId, name) {
    const w = live().find((x) => x.state === 'active' && coversInstance(x, serverId, name));
    return w ? `<div class="callout">Under maintenance until ${esc(at(w.endsAt))} (${esc(scopeText(w.scope, serverName))}${w.reason ? `: ${esc(w.reason)}` : ''}). Its alerts are not sent.</div>` : '';
  }

  function form() {
    const servers = getSnapshot()?.fleet?.data || [];
    const instances = servers.flatMap((s) => (s.instances || []).map((i) => ({serverId: s.id, server: s.name, name: i.name})));
    const services = getServices();
    const target = kind === 'server' ? `<label>Server<select name="server">${servers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></label>`
      : kind === 'instance' ? `<label>Instance<select name="instance">${instances.map((i) => `<option value="${esc(JSON.stringify([i.serverId, i.name]))}">${esc(i.name)} · ${esc(i.server)}</option>`).join('')}</select></label>`
      : kind === 'service' ? (services.length ? `<label>Service<select name="service">${services.map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>` : '<label>Service name<input name="service" maxlength="100" required></label>')
      : '';
    return `<form class="maintenance-form" data-maintenance-form><label>Covers<select name="kind">${[['all', 'Whole lab'], ['server', 'A server'], ['instance', 'An instance'], ['service', 'A service check']].map(([v, l]) => `<option value="${v}" ${v === kind ? 'selected' : ''}>${l}</option>`).join('')}</select></label>${target}<label>Starts<input name="startsAt" type="datetime-local" aria-describedby="maintenance-start-help"></label><label>Lasts<select name="duration">${DURATIONS.map(([m, l]) => `<option value="${m}" ${m === 60 ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label class="maintenance-reason">Reason (optional)<input name="reason" maxlength="200" placeholder="For example: Incus upgrade"></label><button class="secondary">Schedule maintenance</button><p id="maintenance-start-help" class="muted">Leave Starts empty to begin now. Ends by itself; End now stops it early.</p></form>`;
  }

  function render() {
    if (error) return panel('Maintenance', 'Planned work: alerts are paused and checks do not count against uptime.', `<div class="callout">${esc(error)}</div>`);
    if (!windows) return '';
    const shown = windows.filter((w) => w.state !== 'ended').concat(windows.filter((w) => w.state === 'ended').slice(0, 5));
    const rows = shown.length ? shown.map((w) => `<div class="mini-row"><span class="pill ${w.state === 'active' ? 'blue' : ''}">${w.state === 'active' ? 'Active' : w.state === 'upcoming' ? 'Scheduled' : 'Ended'}</span><div><strong>${esc(scopeText(w.scope, serverName))}</strong><small>${esc(at(w.startsAt))} – ${esc(at(w.endsAt))}${w.reason ? ` · ${esc(w.reason)}` : ''} · by ${esc(w.createdBy || 'unknown')}${w.endedBy ? `, ended by ${esc(w.endedBy)}` : ''}</small></div>${!isReadOnly() && w.state !== 'ended' ? `<button class="secondary push" data-maintenance-end="${esc(w.id)}">${endArmed === w.id ? (w.state === 'active' ? 'Confirm end' : 'Confirm delete') : w.state === 'active' ? 'End now' : 'Delete'}</button>` : ''}</div>`).join('') : '<p class="muted">No maintenance scheduled.</p>';
    return panel('Maintenance', 'Planned work: alerts for what a window covers are not sent, failed service checks do not count against uptime, and the status page shows the maintenance.', `${isReadOnly() ? '' : form()}<div class="display-list">${rows}</div>`);
  }

  function bind(root = document) {
    const f = root.querySelector('[data-maintenance-form]');
    if (f) {
      f.elements.kind.addEventListener('change', () => { kind = f.elements.kind.value; rerender(); });
      f.onsubmit = async (e) => {
        e.preventDefault();
        const b = f.querySelector('button'); b.disabled = true;
        const scope = {kind};
        if (kind === 'server') scope.serverId = f.elements.server?.value;
        if (kind === 'instance') { try { [scope.serverId, scope.name] = JSON.parse(f.elements.instance.value); } catch { /* left empty: refused below */ } }
        if (kind === 'service') scope.name = f.elements.service?.value.trim();
        const start = f.elements.startsAt.value ? new Date(f.elements.startsAt.value).toISOString() : undefined;
        try {
          const w = await api('/api/workspace/maintenance', {method: 'POST', body: JSON.stringify({scope, durationMinutes: Number(f.elements.duration.value), reason: f.elements.reason.value, ...(start ? {startsAt: start} : {})})});
          notify(w.state === 'active' ? `Maintenance started: ${scopeText(w.scope, serverName)} until ${at(w.endsAt)}. Its alerts are paused.` : `Maintenance scheduled for ${at(w.startsAt)}.`);
          await load(true);
        } catch (err) { notify(err.message, 'error'); b.disabled = false; }
        rerender();
      };
    }
    root.querySelectorAll('[data-maintenance-end]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.maintenanceEnd;
      if (endArmed !== id) { endArmed = id; rerender(); return; }
      endArmed = null;
      try { await api(`/api/workspace/maintenance/${encodeURIComponent(id)}/end`, {method: 'POST', body: '{}'}); notify('Maintenance ended. Alerts resume.'); await load(true); }
      catch (err) { notify(err.message, 'error'); }
      rerender();
    }));
  }
  return {load, banner, render, forInstance, bind};
}
