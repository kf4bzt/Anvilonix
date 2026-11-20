// Monitoring insights in the workspace: what needs attention now (sustained CPU or memory,
// a disk or pool forecast to fill), capacity forecasts, and right-sizing suggestions with a
// "Review change" that opens the instance resources form pre-filled. Read from
// /api/monitoring/insights at most every 30 seconds.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const RESOURCE = {cpu: 'CPU', memory: 'Memory'};

export function fullIn(f) {
  if (!f.enoughHistory) return 'Needs a day of history';
  if (f.daysToFull === null) return 'Not growing';
  if (f.daysToFull < 1) return 'Within a day';
  return `About ${Math.round(f.daysToFull)} days`;
}
const subject = (f) => (f.kind === 'pool' ? `Pool ${f.name}${f.node ? ` · ${f.node}` : ''}` : `${f.name} root disk`);

export function createMonitoringInsights({api, panel, empty, source, isReadOnly, openResources, now = () => Date.now()}) {
  let data = null, error = null, loadedAt = 0;

  async function load(force = false) {
    if (!force && now() - loadedAt < 30000) return;
    loadedAt = now();
    try { data = await api('/api/monitoring/insights'); error = null; } catch (e) { error = e.message || 'Insights are unavailable.'; }
  }

  const alertRow = (a) => `<li class="insight insight-${a.severity}"><div><strong>${esc(a.title)}</strong><small>${esc(a.message)}</small></div></li>`;
  const changeText = (r) => `${RESOURCE[r.resource]} ${esc(r.current || '?')} → ${esc(r.suggested)}`;
  const reviewButton = (r) => (!isReadOnly() && r.serverId && r.name ? `<button class="secondary" data-rightsize="${esc(JSON.stringify({serverId: r.serverId, name: r.name, resource: r.resource, value: r.suggested}))}">Review change</button>` : '');

  // The Monitoring page panel.
  function render() {
    if (error) return panel('Insights', 'Forecasts, right-sizing and sustained usage from Monitoring\'s history.', `<div class="callout">${esc(error)}</div>`);
    if (!data) return '';
    const active = data.active.length ? `<h3 class="insight-head">Needs attention</h3><ul class="insight-list">${data.active.map(alertRow).join('')}</ul>` : '';
    const forecasts = data.forecasts.slice(0, 10);
    const forecastTable = forecasts.length
      ? `<div class="table-wrap"><table><thead><tr><th>RESOURCE</th><th>USED</th><th>GROWTH / DAY</th><th>FULL IN</th></tr></thead><tbody>${forecasts.map((f) => `<tr class="${f.daysToFull !== null && f.daysToFull <= 14 ? 'insight-soon' : ''}"><td>${esc(subject(f))}<small>${esc(f.serverName || '')}</small></td><td>${f.current === null ? '—' : `${esc(f.current)}%`}</td><td>${f.perDay === null ? '—' : `${f.perDay > 0 ? '+' : ''}${esc(f.perDay)} pts`}</td><td>${esc(fullIn(f))}</td></tr>`).join('')}</tbody></table></div>`
      : empty('No forecasts yet', 'Forecasts need a day of history for each pool or disk.');
    const sizing = data.rightsizing.length
      ? `<ul class="insight-list">${data.rightsizing.map((r) => `<li class="insight"><div><strong>${esc(r.name)}</strong> · ${changeText(r)}<small>${esc(r.reason)}</small></div>${reviewButton(r)}</li>`).join('')}</ul>`
      : `<p class="muted insight-note">No suggestions. They appear after 7 days of history, when a limit is far above what an instance uses or is reached repeatedly.</p>`;
    const note = data.rulesSource === 'control' ? '' : '<div class="callout">Alerts for these are not being sent: Monitoring cannot read the alert rules from Control. Update Incus Control to 0.2.0-alpha.66 or later.</div>';
    return panel('Insights', 'From Monitoring\'s history. Thresholds are under Alert rules; alerts go to the Notifications destination.',
      `${note}${active}<h3 class="insight-head">Capacity forecast</h3><p class="muted insight-note">Straight-line growth over the last 7 days.</p>${forecastTable}<h3 class="insight-head">Right-sizing</h3>${sizing}`,
      source({status: 'connected'}));
  }

  // What applies to one instance (its Monitoring workload id), for the instance overview.
  function forInstance(workloadId) {
    if (!data || !workloadId) return '';
    const items = [
      ...data.active.filter((a) => a.ref?.id === workloadId).map(alertRow),
      ...data.forecasts.filter((f) => f.kind === 'disk' && f.id === workloadId && f.daysToFull !== null && f.daysToFull <= 30).map((f) => `<li class="insight insight-warning"><div><strong>Root disk forecast to fill: ${esc(fullIn(f).toLowerCase())}</strong><small>${esc(f.current)}% used, +${esc(f.perDay)} points a day.</small></div></li>`),
      ...data.rightsizing.filter((r) => r.id === workloadId).map((r) => `<li class="insight"><div><strong>Suggested: ${changeText(r)}</strong><small>${esc(r.reason)}</small></div>${reviewButton(r)}</li>`),
    ];
    return items.length ? `<ul class="insight-list instance-insights">${items.join('')}</ul>` : '';
  }

  function bind(root = document) {
    root.querySelectorAll('[data-rightsize]').forEach((b) => b.addEventListener('click', () => {
      let s; try { s = JSON.parse(b.dataset.rightsize); } catch { return; }
      openResources(s.serverId, s.name, {[s.resource]: s.value});
    }));
  }

  return {load, render, forInstance, bind, hasData: () => !!data};
}
