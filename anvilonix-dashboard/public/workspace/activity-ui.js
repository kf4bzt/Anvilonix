// Activity: who changed what, what ran and what fired, across the suite, newest first.
// Filters run in the browser over the last ~1000 events the server returns.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const SOURCES = {control: 'Changes (Incus Control and Dashboard)', alerts: 'Alerts', backups: 'Backups'};
const OUTCOME = {success: ['OK', 'good'], failure: ['Problem', 'bad'], warning: ['Warning', 'warn'], info: ['Info', '']};
const PAGE = 200;

export function filterEvents(events, {source = 'all', actor = 'all', problems = false, query = ''} = {}) {
  const q = query.trim().toLowerCase();
  return events.filter((e) => (source === 'all' || e.source === source) && (actor === 'all' || e.actor === actor) &&
    (!problems || e.outcome === 'failure' || e.outcome === 'warning') &&
    (!q || [e.actor, e.action, e.subject, e.detail, e.serverId].some((v) => v && String(v).toLowerCase().includes(q))));
}

export function createActivityUI({api, heading, panel, empty, rerender, now = () => Date.now()}) {
  let data = null, error = null, loadedAt = 0, shown = PAGE;
  const filters = {source: 'all', actor: 'all', problems: false, query: ''};
  async function load(force = false) {
    if (!force && loadedAt && now() - loadedAt < 60000) return false;
    loadedAt = now();
    try { data = await api('/api/workspace/activity'); error = null; } catch (e) { error = e.message; }
    return true;
  }
  const day = (iso) => new Date(iso).toLocaleDateString(undefined, {weekday: 'long', month: 'long', day: 'numeric'});
  const time = (iso) => new Date(iso).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'});
  function render() {
    void load().then((fetched) => { if (fetched) rerender(); });
    const head = heading('Activity', 'Who changed what, what ran and what fired, across the suite, newest first.', '<button class="secondary" data-activity-refresh>Refresh</button>');
    if (error) return head + panel('Activity unavailable', '', `<div class="callout">${esc(error)}</div>`);
    if (!data) return head + panel('Activity', '', '<p class="muted">Reading…</p>');
    const gaps = Object.entries(data.sources || {}).filter(([, s]) => s !== 'ok').map(([k, s]) => `<div class="callout" data-activity-gap="${esc(k)}">${esc(SOURCES[k] || k)}: ${s === 'update' ? 'update Backups to 0.6.0 or later to include its activity.' : s === 'unconfigured' ? 'not connected to this Dashboard.' : 'did not answer; its events are missing below.'}</div>`).join('');
    const actors = [...new Set(data.events.map((e) => e.actor))].sort((a, b) => a.localeCompare(b));
    const matching = filterEvents(data.events, filters), list = matching.slice(0, shown);
    const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
    const bar = `<form class="monitor-filters" data-activity-filters><label>Search<input name="query" value="${esc(filters.query)}" placeholder="Instance, person, action…" autocomplete="off"></label><label>Source<select name="source">${opt('all', 'Everything', filters.source)}${Object.entries(SOURCES).map(([k, l]) => opt(k, l, filters.source)).join('')}</select></label><label>Who<select name="actor">${opt('all', 'Anyone', filters.actor)}${actors.map((a) => opt(a, a, filters.actor)).join('')}</select></label><label>Show<select name="problems">${opt('all', 'Everything', filters.problems ? 'problems' : 'all')}${opt('problems', 'Problems and warnings', filters.problems ? 'problems' : 'all')}</select></label></form>`;
    let lastDay = '';
    const rows = list.map((e) => {
      const d = day(e.at), sep = d !== lastDay ? `<tr class="activity-day"><th colspan="4">${esc(d)}</th></tr>` : ''; lastDay = d;
      const [label, kind] = OUTCOME[e.outcome] || OUTCOME.info;
      return `${sep}<tr data-activity-event><td>${esc(time(e.at))}<small>${esc(SOURCES[e.source]?.split(' (')[0] || e.source)}</small></td><td><strong>${esc(e.actor)}</strong></td><td>${esc(e.action)}${e.subject ? `<small>${esc(e.subject)}</small>` : ''}${e.detail ? `<small>${esc(e.detail)}</small>` : ''}</td><td><span class="pill ${kind}">${label}</span></td></tr>`;
    }).join('');
    const table = list.length ? `<div class="table-wrap"><table><thead><tr><th>TIME</th><th>WHO</th><th>WHAT</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : empty('Nothing matches', 'Change the filters, or check back after something happens.');
    const more = matching.length > shown ? `<div class="workflow-actions"><button class="secondary" data-activity-more>Show ${Math.min(PAGE, matching.length - shown)} more (${matching.length - shown} left)</button></div>` : '';
    return head + gaps + panel('Timeline', `${matching.length} of ${data.events.length} events. Sign-ins and every change through Incus Control or this Dashboard, alerts raised and resolved, and Backups runs, cancels, schedule changes and recoveries.`, bar + table + more);
  }
  function bind(root = document) {
    root.querySelector('[data-activity-refresh]')?.addEventListener('click', async () => { await load(true); rerender(); });
    root.querySelector('[data-activity-more]')?.addEventListener('click', () => { shown += PAGE; rerender(); });
    const f = root.querySelector('[data-activity-filters]');
    if (!f) return;
    f.onsubmit = (e) => e.preventDefault();
    const apply = () => { Object.assign(filters, {query: f.elements.query.value, source: f.elements.source.value, actor: f.elements.actor.value, problems: f.elements.problems.value === 'problems'}); shown = PAGE; rerender(); };
    for (const name of ['source', 'actor', 'problems']) f.elements[name].addEventListener('change', apply);
    // Search filters as you type, keeping the cursor in the box across the re-render.
    f.elements.query.addEventListener('input', () => { const pos = f.elements.query.selectionStart; apply(); const q = document.querySelector('[data-activity-filters] [name="query"]'); if (q) { q.focus(); q.setSelectionRange(pos, pos); } });
  }
  const leave = () => { loadedAt = 0; shown = PAGE; };
  return {render, bind, leave};
}
