// History charts from Anvilonix Monitoring: CPU and memory for a node or workload, used
// space for a storage pool, over 1 hour, 24 hours, 7 days or 30 days. The line is the
// average of each bucket (1 minute up to 24 hours, 15 minutes beyond); the dashed line is
// the peak. Gaps (Monitoring stopped, the workload stopped) are drawn as gaps.
// Responses are cached for a minute, so the page's own refresh does not refetch them.
export const RANGES = {'1h': 3600000, '24h': 86400000, '7d': 7 * 86400000, '30d': 30 * 86400000};
const RANGE_LABEL = {'1h': 'last hour', '24h': 'last 24 hours', '7d': 'last 7 days', '30d': 'last 30 days'};
const METRIC_LABEL = {cpu: 'CPU', memory: 'Memory', used: 'Used space', up: 'Uptime', latency: 'Response time'};
// The SVG holds only the plot and stretches to its box; axis labels are HTML text beside it,
// so they stay readable at any width.
const W = 600, H = 140, T = 4;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

export function formatValue(v, unit) {
  if (!Number.isFinite(v)) return '—';
  if (unit === 'percent') return `${v === 0 ? 0 : v < 10 ? v.toFixed(1) : Math.round(v)}%`;
  if (unit === 'cores') return `${v < 0.01 && v > 0 ? '<0.01' : v.toFixed(v < 1 ? 2 : 1)} cores`;
  if (unit === 'MiB') return v >= 1024 ? `${(v / 1024).toFixed(1)} GiB` : `${Math.round(v)} MiB`;
  if (unit === 'ratio') return `${v >= 1 ? 100 : v === 0 ? 0 : (v * 100).toFixed(v >= 0.99 ? 2 : 1)}%`;
  if (unit === 'ms') return v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
  return String(v);
}

// A round upper bound for the y axis: 1, 2 or 5 times a power of ten.
export function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

// Axis labels at 0, ½ and 1 of the range: relative for short ranges (a 24-hour axis would
// otherwise show the same clock time at both ends), dates for long ones.
export function timeLabel(fraction, range, from, span) {
  if (fraction === 1) return 'now';
  if (range === '1h') return `${Math.round((1 - fraction) * 60)} min ago`;
  if (range === '24h') return `${Math.round((1 - fraction) * 24)} h ago`;
  return new Date(from + fraction * span).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
}

// Polyline segments, split wherever consecutive buckets are more than 1.5 steps apart.
export function segments(points, step) {
  const out = [];
  let current = [];
  for (const p of points) {
    if (current.length && p[0] - current[current.length - 1][0] > step * 1.5) { out.push(current); current = []; }
    current.push(p);
  }
  if (current.length) out.push(current);
  return out;
}

// The chart's geometry, separate from drawing so hover and tests can use it.
export function layout({unit, step, points}, range, now) {
  const span = RANGES[range], from = now - span;
  const peak = points.reduce((m, p) => Math.max(m, p[2]), 0);
  const yMax = unit === 'percent' ? 100 : unit === 'ratio' ? 1 : niceMax(peak * 1.1);
  const x = (t) => ((t + step / 2 - from) / span) * W;
  const y = (v) => T + (1 - Math.min(v, yMax) / yMax) * (H - T);
  return {from, span, yMax, x, y};
}

export function chartSvg(metric, data, range, now = Date.now()) {
  const {unit, step, points} = data;
  const g = layout(data, range, now);
  const line = (index) => segments(points, step).map((seg) => seg.map((p, n) => `${n ? 'L' : 'M'}${g.x(p[0]).toFixed(1)} ${g.y(p[index]).toFixed(1)}`).join('')).join('');
  const area = segments(points, step).map((seg) => `M${g.x(seg[0][0]).toFixed(1)} ${g.y(0)}${seg.map((p) => `L${g.x(p[0]).toFixed(1)} ${g.y(p[1]).toFixed(1)}`).join('')}L${g.x(seg[seg.length - 1][0]).toFixed(1)} ${g.y(0)}Z`).join('');
  const grid = [0, 0.5, 1].map((f) => { const yy = g.y(g.yMax * f).toFixed(1); return `<line class="history-grid" x1="0" x2="${W}" y1="${yy}" y2="${yy}"/>`; }).join('');
  const yLabels = [1, 0.5, 0].map((f) => `<span>${esc(formatValue(g.yMax * f, unit))}</span>`).join('');
  const xLabels = [0, 0.5, 1].map((f) => `<span>${esc(timeLabel(f, range, g.from, g.span))}</span>`).join('');
  const avg = points.length ? points.reduce((s, p) => s + p[1], 0) / points.length : null, peak = points.reduce((m, p) => Math.max(m, p[2]), 0);
  const label = `${METRIC_LABEL[metric] || metric}, ${RANGE_LABEL[range]}: average ${formatValue(avg, unit)}, peak ${formatValue(peak, unit)}`;
  return `<div class="history-plot"><div class="history-y" aria-hidden="true">${yLabels}</div><svg class="history-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">${grid}<path class="history-area" d="${area}"/>${unit === 'ratio' ? '' : `<path class="history-peak" d="${line(2)}"/>`}<path class="history-line" d="${line(1)}"/><line class="history-cursor" x1="0" x2="0" y1="0" y2="${H}" visibility="hidden"/><rect class="history-hit" x="0" y="0" width="${W}" height="${H}"/></svg><span></span><div class="history-x" aria-hidden="true">${xLabels}</div></div>`;
}

// The bucket nearest a fraction (0–1) across the plot area.
export function nearest(points, data, range, now, fraction) {
  if (!points.length) return null;
  const g = layout(data, range, now), target = fraction * W;
  let best = null, dist = Infinity;
  for (const p of points) { const d = Math.abs(g.x(p[0]) - target); if (d < dist) { dist = d; best = p; } }
  return best;
}

function summary(data) {
  const {unit, points} = data;
  if (!points.length) return '';
  const last = points[points.length - 1], peak = points.reduce((m, p) => Math.max(m, p[2]), 0);
  // Uptime's peak is always 100%; its lowest point is what matters.
  if (unit === 'ratio') return `Latest ${formatValue(last[1], unit)} · lowest ${formatValue(Math.min(...points.map((p) => p[1])), unit)}`;
  return `Latest ${formatValue(last[1], unit)} · peak ${formatValue(peak, unit)}`;
}

export function createHistoryCharts({api, now = () => Date.now(), ttl = 60000}) {
  const cache = new Map(), ranges = new Map();
  const rangeOf = (kind, id) => ranges.get(`${kind}|${id}`) || '24h';
  const keyOf = (kind, id, range) => `${kind}|${id}|${range}`;

  function inner(kind, id) {
    const range = rangeOf(kind, id), entry = cache.get(keyOf(kind, id, range));
    const buttons = Object.keys(RANGES).map((r) => `<button type="button" class="chip" data-history-range="${r}" aria-pressed="${r === range}">${r}</button>`).join('');
    let body;
    if (!entry || (!entry.data && !entry.error)) body = '<p class="muted history-note">Loading history…</p>';
    else if (entry.error) body = `<p class="muted history-note">${esc(entry.error)}</p>`;
    else {
      const metrics = Object.entries(entry.data.metrics);
      const any = metrics.some(([, m]) => m.points.length);
      body = any
        ? `<div class="history-charts">${metrics.map(([metric, m]) => `<figure class="history-chart" data-history-metric="${esc(metric)}"><figcaption><span>${esc(METRIC_LABEL[metric] || metric)}</span><span class="history-readout">${esc(summary(m))}</span></figcaption>${m.points.length ? chartSvg(metric, m, range, entry.at) : '<p class="muted history-note">Nothing recorded in this range.</p>'}</figure>`).join('')}</div><p class="muted tiny-label">LINE: AVERAGE · DASHED: PEAK · ${range === '1h' || range === '24h' ? '1-MINUTE' : '15-MINUTE'} POINTS</p>`
        : '<p class="muted history-note">Nothing recorded in this range yet. Monitoring adds a point every minute while it runs.</p>';
    }
    return `<div class="history-head"><h3>History</h3><div class="history-ranges" role="group" aria-label="History range">${buttons}</div></div>${body}`;
  }

  // HTML for a history block; bind() fills it and keeps it current.
  function block(kind, id) {
    return `<section class="history" data-history-kind="${esc(kind)}" data-history-id="${esc(id)}">${inner(kind, id)}</section>`;
  }

  async function load(kind, id, range) {
    const key = keyOf(kind, id, range), old = cache.get(key);
    if (old && (old.pending || now() - old.at < ttl)) return;
    cache.set(key, {...old, pending: true});
    try {
      const data = await api(`/api/monitoring/history?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}&range=${range}`);
      cache.set(key, {data, at: now()});
    } catch (error) {
      cache.set(key, {error: error.message || 'History is unavailable.', at: now()});
    }
    // Repaint every block for this resource still on the page (the page may have re-rendered).
    for (const target of document.querySelectorAll('[data-history-kind][data-history-id]')) {
      if (target.dataset.historyKind === kind && target.dataset.historyId === id) paint(target);
    }
  }

  function paint(el) {
    const {historyKind: kind, historyId: id} = el.dataset;
    el.innerHTML = inner(kind, id);
    wire(el);
  }

  function wire(el) {
    const {historyKind: kind, historyId: id} = el.dataset;
    el.querySelectorAll('[data-history-range]').forEach((b) => b.addEventListener('click', () => {
      ranges.set(`${kind}|${id}`, b.dataset.historyRange);
      paint(el);
      void load(kind, id, b.dataset.historyRange);
    }));
    const entry = cache.get(keyOf(kind, id, rangeOf(kind, id)));
    if (!entry?.data) return;
    el.querySelectorAll('.history-chart').forEach((fig) => {
      const m = entry.data.metrics[fig.dataset.historyMetric], svg = fig.querySelector('svg'), readout = fig.querySelector('.history-readout');
      if (!m || !svg) return;
      const cursor = svg.querySelector('.history-cursor'), hit = svg.querySelector('.history-hit'), range = rangeOf(kind, id);
      const move = (e) => {
        const box = hit.getBoundingClientRect(), p = nearest(m.points, m, range, entry.at, Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)));
        if (!p) return;
        const x = layout(m, range, entry.at).x(p[0]).toFixed(1);
        cursor.setAttribute('x1', x); cursor.setAttribute('x2', x); cursor.setAttribute('visibility', 'visible');
        readout.textContent = `${new Date(p[0]).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'})} · ${formatValue(p[1], m.unit)} avg · ${formatValue(p[2], m.unit)} peak`;
      };
      hit.addEventListener('pointermove', move);
      hit.addEventListener('pointerdown', move);
      hit.addEventListener('pointerleave', () => { cursor.setAttribute('visibility', 'hidden'); readout.textContent = summary(m); });
    });
  }

  // Fill and wire every history block under root, fetching what is missing or old.
  function bind(root = document) {
    for (const el of root.querySelectorAll('[data-history-kind][data-history-id]')) {
      wire(el);
      void load(el.dataset.historyKind, el.dataset.historyId, rangeOf(el.dataset.historyKind, el.dataset.historyId));
    }
  }

  return {block, bind};
}
