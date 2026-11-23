// Insights from the measurement history:
//   - capacity forecasts: when a storage pool or an instance's root disk fills up, from a
//     straight-line fit over the last 7 days of 15-minute averages;
//   - right-sizing: limits far above what a workload used over 30 days, or repeatedly hit;
//   - sustained usage: CPU or memory above a share of the workload's limit for a while.
// Thresholds come from Control's alert rules (Alert rules in the Dashboard); Monitoring
// reports alerts to Control, which delivers them to the configured destination.
const DAY = 86400000, MIN = 60000, MiB = 1048576;
export const DEFAULT_RULES = {
  instanceCpuSustained: { enabled: true, thresholdPct: 90, thresholdMinutes: 15 },
  instanceMemorySustained: { enabled: true, thresholdPct: 95, thresholdMinutes: 10 },
  capacityForecast: { enabled: true, thresholdDays: 14 },
  certificateExpiry: { enabled: true, thresholdDays: 14 },
};
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

// Least-squares line through [t, value] points: the latest fitted value and the change per day.
// Needs at least 8 points spanning 24 hours, so a few minutes of noise forecast nothing.
export function trend(points) {
  if (points.length < 8 || points[points.length - 1][0] - points[0][0] < DAY) return null;
  const n = points.length, t0 = points[0][0];
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [t, v] of points) { const x = (t - t0) / DAY; sx += x; sy += v; sxx += x * x; sxy += x * v; }
  const denom = n * sxx - sx * sx;
  if (!denom) return null;
  const perDay = (n * sxy - sx * sy) / denom, intercept = (sy - perDay * sx) / n;
  return { perDay, fitted: intercept + perDay * ((points[n - 1][0] - t0) / DAY) };
}

// Days until 100%, or null when usage is flat or shrinking (less than 0.05 points a day).
export function daysToFull(current, perDay) {
  if (!finite(current) || !finite(perDay) || perDay < 0.05) return null;
  return Math.max(0, (100 - current) / perDay);
}

const nodeServer = (snapshot) => new Map((snapshot?.nodes || []).map((n) => [n.id, n]));
function workloadRef(w, nodes) {
  const node = nodes.get(w.nodeId);
  return { id: w.id, name: w.name, project: w.project || 'default', node: w.node || node?.name || null, serverId: node?.serverId || null, serverName: node?.serverName || null };
}

export function capacityForecasts(history, snapshot) {
  const out = [], nodes = nodeServer(snapshot);
  const add = (base, key) => {
    const points = history.query(key, '7d').points.map((p) => [p[0], p[1]]);
    if (!points.length) return;
    const current = points[points.length - 1][1], fit = trend(points);
    const days = fit ? daysToFull(current, fit.perDay) : null;
    out.push({ ...base, current: round(current), perDay: fit ? round(fit.perDay, 2) : null, daysToFull: days === null ? null : round(days), enoughHistory: !!fit });
  };
  for (const p of snapshot?.storage || []) add({ kind: 'pool', id: p.id, name: p.name, node: p.node || null, serverName: p.serverName || null }, `pool:${p.id}:used`);
  for (const w of snapshot?.workloads || []) if (w.status === 'Running' && finite(w.diskAllocated) && w.diskAllocated > 0) add({ kind: 'disk', ...workloadRef(w, nodes) }, `workload:${w.id}:disk`);
  return out.sort((a, b) => (a.daysToFull ?? Infinity) - (b.daysToFull ?? Infinity) || b.current - a.current);
}

// A memory size Incus accepts, rounded up to 256 MiB.
export function memorySize(mib) {
  const v = Math.max(256, Math.ceil(mib / 256) * 256);
  return v % 1024 === 0 ? `${v / 1024}GiB` : `${v}MiB`;
}

// Suggestions need 7 days of history; peaks are the highest 15-minute peak in 30 days.
export function rightsizing(history, snapshot) {
  const out = [], nodes = nodeServer(snapshot);
  for (const w of snapshot?.workloads || []) {
    if (w.status !== 'Running') continue;
    const ref = workloadRef(w, nodes);
    const mem = history.query(`workload:${w.id}:memory`, '30d').points;
    const limitMiB = finite(w.memoryAllocated) && w.memoryAllocated > 0 ? w.memoryAllocated / MiB : null;
    if (limitMiB && mem.length && mem[mem.length - 1][0] - mem[0][0] >= 7 * DAY) {
      const peak = Math.max(...mem.map((p) => p[2])), hits = mem.filter((p) => p[2] >= limitMiB * 0.95).length, days = round((mem[mem.length - 1][0] - mem[0][0]) / DAY, 0);
      if (hits >= 3) out.push({ ...ref, resource: 'memory', direction: 'up', current: memorySize(limitMiB), suggested: memorySize(limitMiB * 1.5), peak: round(peak, 0), unit: 'MiB', days, reason: `Reached 95% of its memory limit in ${hits} of ${mem.length} 15-minute periods.` });
      else if (peak < limitMiB * 0.4 && limitMiB - Math.max(256, Math.ceil((peak * 1.5) / 256) * 256) >= 512) out.push({ ...ref, resource: 'memory', direction: 'down', current: memorySize(limitMiB), suggested: memorySize(peak * 1.5), peak: round(peak, 0), unit: 'MiB', days, reason: `Peak memory in ${days} days was ${Math.round((peak / limitMiB) * 100)}% of the limit.` });
    }
    const cpu = history.query(`workload:${w.id}:cpu`, '30d').points, alloc = finite(w.cpuAllocated) && w.cpuAllocated > 0 ? w.cpuAllocated : null;
    if (alloc && cpu.length && cpu[cpu.length - 1][0] - cpu[0][0] >= 7 * DAY) {
      const peak = Math.max(...cpu.map((p) => p[2])), busy = cpu.filter((p) => p[1] >= alloc * 0.9).length, days = round((cpu[cpu.length - 1][0] - cpu[0][0]) / DAY, 0);
      if (busy >= 3) out.push({ ...ref, resource: 'cpu', direction: 'up', current: String(alloc), suggested: String(Math.ceil(alloc * 1.5)), peak: round(peak, 2), unit: 'cores', days, reason: `Averaged over 90% of its ${alloc}-CPU limit in ${busy} 15-minute periods.` });
      else if (alloc >= 2 && peak <= alloc * 0.25 && Math.max(1, Math.ceil(peak * 2)) < alloc) out.push({ ...ref, resource: 'cpu', direction: 'down', current: String(alloc), suggested: String(Math.max(1, Math.ceil(peak * 2))), peak: round(peak, 2), unit: 'cores', days, reason: `Peak CPU in ${days} days was ${round(peak, 2)} of ${alloc} CPUs.` });
    }
  }
  return out;
}

// Tracks workloads above a share of their limit, sample by sample. Returns alert events
// ({state: 'firing' | 'resolved', ...}) when a condition has lasted the rule's minutes, and
// when it ends. A workload that stops or disappears resolves its alerts.
export function createSustainedTracker() {
  const tracked = new Map(); // key -> {since, sum, count, firing, ref, metric, firedAt}
  const RULE = { cpu: ['instanceCpuSustained', 'instance-cpu-sustained', 'CPU'], memory: ['instanceMemorySustained', 'instance-memory-sustained', 'Memory'] };
  function observe(snapshot, rules, at = Date.now()) {
    const events = [], seen = new Set(), nodes = nodeServer(snapshot);
    for (const w of snapshot?.workloads || []) {
      if (w.status !== 'Running') continue;
      const values = {
        cpu: finite(w.cpuPercent) && finite(w.cpuAllocated) ? { pct: w.cpuPercent, limit: `${w.cpuAllocated}-CPU limit` } : null,
        memory: finite(w.memoryUsed) && finite(w.memoryAllocated) && w.memoryAllocated > 0 ? { pct: (w.memoryUsed / w.memoryAllocated) * 100, limit: `${memorySize(w.memoryAllocated / MiB)} limit` } : null,
      };
      for (const metric of ['cpu', 'memory']) {
        const [ruleName, rule, label] = RULE[metric], r = rules?.[ruleName], v = values[metric], key = `${metric}:${w.id}`;
        if (!r?.enabled || !v || v.pct < r.thresholdPct) continue;
        seen.add(key);
        const t = tracked.get(key) || { since: at, sum: 0, count: 0, firing: false };
        t.sum += v.pct; t.count += 1; t.ref = workloadRef(w, nodes); t.limit = v.limit; t.rule = rule; t.label = label; t.threshold = r.thresholdPct; t.minutes = r.thresholdMinutes;
        tracked.set(key, t);
        if (!t.firing && at - t.since >= r.thresholdMinutes * MIN) {
          t.firing = true; t.firedAt = at;
          events.push(event(key, t, 'firing'));
        }
      }
    }
    for (const [key, t] of tracked) {
      if (seen.has(key)) continue;
      if (t.firing) events.push(event(key, t, 'resolved'));
      tracked.delete(key);
    }
    return events;
  }
  function event(key, t, state) {
    const avg = Math.round(t.sum / t.count);
    return { key, rule: t.rule, subject: t.ref.name, severity: 'warning', state, ref: t.ref, since: new Date(t.since).toISOString(),
      title: `${t.ref.name}: ${t.label} above ${t.threshold}% of its limit${state === 'resolved' ? '' : ` for ${t.minutes} minutes`}`,
      message: state === 'resolved' ? `Back below ${t.threshold}% (averaged ${avg}% of its ${t.limit} while high).` : `Averaging ${avg}% of its ${t.limit} since ${new Date(t.since).toISOString()}.` };
  }
  const active = () => [...tracked].filter(([, t]) => t.firing).map(([key, t]) => event(key, t, 'firing'));
  return { observe, active };
}

// Forecast alerts: firing when a pool or disk is forecast to fill within the rule's days
// (critical within 3 days); resolved once the forecast is beyond 1.25 times that, or gone.
export function createForecastAlerts() {
  const firing = new Map();
  function evaluate(forecasts, rule) {
    const events = [], present = new Set();
    for (const f of forecasts) {
      const key = `forecast:${f.kind}:${f.id}`;
      present.add(key);
      const soon = rule?.enabled && f.daysToFull !== null && f.daysToFull <= rule.thresholdDays;
      const was = firing.get(key);
      if (soon) {
        const severity = f.daysToFull <= 3 ? 'critical' : 'warning';
        if (!was || (was.severity !== severity && severity === 'critical')) { firing.set(key, { severity, f }); events.push(forecastEvent(key, f, severity, 'firing')); }
        else firing.set(key, { ...was, f });
      } else if (was && (f.daysToFull === null || f.daysToFull > (rule?.thresholdDays ?? 0) * 1.25 || !rule?.enabled)) {
        firing.delete(key); events.push(forecastEvent(key, f, was.severity, 'resolved'));
      }
    }
    for (const [key, was] of firing) if (!present.has(key)) { firing.delete(key); events.push(forecastEvent(key, was.f, was.severity, 'resolved')); }
    return events;
  }
  return { evaluate, active: () => [...firing].map(([key, { severity, f }]) => forecastEvent(key, f, severity, 'firing')) };
}

export function forecastEvent(key, f, severity, state) {
  const what = f.kind === 'pool' ? `Storage pool ${f.name}${f.node ? ` (${f.node})` : ''}` : `${f.name}'s root disk`;
  const days = f.daysToFull === null ? null : f.daysToFull < 1 ? 'within a day' : `in about ${Math.round(f.daysToFull)} days`;
  return { key, rule: 'capacity-forecast', subject: f.name, severity, state, ref: f,
    title: state === 'resolved' ? `${what}: no longer forecast to fill soon` : `${what} forecast to fill ${days}`,
    message: `${f.current}% used${f.perDay !== null ? `, growing ${f.perDay} points a day over the last 7 days` : ''}.` };
}
