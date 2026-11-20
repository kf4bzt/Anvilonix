// The shared status page. The key is the part of the link after #: it is sent in a header,
// so it never appears in a request URL or server log, and it stays out of Referer headers.
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const OVERALL = {maintenance: 'Scheduled maintenance in progress', operational: 'All systems operational', degraded: 'Some checks are failing', partial: 'Partial outage', major: 'Major outage', checking: 'Checking services…', none: 'No services are checked yet'};
const STATE = {up: 'Operational', failing: 'Failing checks', down: 'Down', pending: 'Checking', maintenance: 'Maintenance'};
const pct = (v) => (v === null || v === undefined ? '—' : `${v >= 100 ? 100 : v.toFixed(v >= 99.9 ? 2 : 1)}%`);
const when = (iso) => new Date(iso).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});
function duration(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
}
const key = location.hash.slice(1);

function render(d) {
  if (d.title) { $('#status-title').textContent = d.title; document.title = `${d.title} · Status`; }
  const services = d.services.length
    ? `<ul class="services">${d.services.map((s) => `<li><span class="dot ${esc(s.state)}" aria-hidden="true"></span><div><div class="name">${esc(s.name)}</div><div class="state">${esc(STATE[s.state] || s.state)}${s.maintenanceUntil ? ` until ${esc(when(s.maintenanceUntil))}` : ''}</div></div><div class="uptime" aria-label="Uptime"><span>24h <b>${pct(s.uptime['24h'])}</b></span><span>7d <b>${pct(s.uptime['7d'])}</b></span><span>30d <b>${pct(s.uptime['30d'])}</b></span></div></li>`).join('')}</ul>`
    : '';
  const incidents = d.incidents.length
    ? `<ul class="incidents incident-list">${d.incidents.map((i) => `<li><strong>${esc(i.name)}</strong>${i.maintenance ? ' <span class="muted">(planned maintenance)</span>' : ''} ${i.end ? `was down for ${duration(Date.parse(i.end) - Date.parse(i.start))}` : '<b>is down</b>'}<div class="muted">${esc(when(i.start))}${i.end ? ` – ${esc(when(i.end))}` : ' – now'}</div></li>`).join('')}</ul>`
    : '<p class="muted">No incidents in the last 30 days.</p>';
  const now = Date.now(), windows = d.maintenance || [];
  const what = (w) => (w.scope.kind === 'all' ? 'All services' : esc(w.scope.name));
  const planned = windows.length ? `<h2>Maintenance</h2><ul class="incidents maintenance-list">${windows.map((w) => `<li><strong>${what(w)}</strong> ${Date.parse(w.startsAt) <= now ? 'under maintenance' : 'scheduled maintenance'}<div class="muted">${esc(when(w.startsAt))} – ${esc(when(w.endsAt))}</div></li>`).join('')}</ul>` : '';
  $('#status-body').innerHTML = `<div class="banner ${esc(d.overall)}"><span class="dot" aria-hidden="true"></span>${esc(OVERALL[d.overall] || '')}</div>${planned}<h2>Services</h2>${services}<h2>Incidents, last 30 days</h2>${incidents}`;
  $('#status-updated').textContent = `Updated ${new Date().toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'})}`;
}

async function load() {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(key)) { clearInterval(timer); $('#status-body').innerHTML = '<p class="error">This status link is incomplete. Ask for the full link.</p>'; return; }
  try {
    const res = await fetch('/api/public/status', {headers: {'x-status-key': key}, cache: 'no-store'});
    const body = await res.json().catch(() => ({}));
    // A rejected link stops refreshing: wrong keys count toward the Dashboard's sign-in limit.
    if (res.status === 401) clearInterval(timer);
    if (!res.ok) throw new Error(body.error || 'Status is unavailable.');
    render(body);
  } catch (e) {
    $('#status-body').innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}
const timer = setInterval(load, 60000);
load();
