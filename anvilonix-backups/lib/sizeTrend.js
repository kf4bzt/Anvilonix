// How close each scheduled S3 backup is to its transfer limit, and when it will reach it.
// The archive is stopped when it outgrows the limit, so a backup that grows past it fails
// every run until the limit is raised. This reads the sizes of recent successful runs
// (same coverage as the schedule now has: a change of scope or snapshots starts afresh)
// and fits a straight line through them.
const GiB = 1024 ** 3, DAY = 86400000, WINDOW_DAYS = 60;
const OVER_LIMIT = /exceeds its reviewed bound/;
const at = (r) => Date.parse(r.finishedAt || r.startedAt || r.timestamp);

// Least-squares growth in bytes per day; null without 3 samples over at least 2 days.
export function growthPerDay(samples) {
  if (samples.length < 3) return null;
  const xs = samples.map((s) => s.t / DAY), ys = samples.map((s) => s.bytes);
  if (xs[xs.length - 1] - xs[0] < 2) return null;
  const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
  const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  return den ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / den : null;
}

// One entry per enabled S3 schedule with a transfer limit.
export function sizeTrends({ schedules = {}, runs = [], now = Date.now() }) {
  const out = [];
  for (const [key, s] of Object.entries(schedules)) {
    if (!s || s.enabled === false || s.replacedBy || !Number.isInteger(s.archiveLimitGiB)) continue;
    const space = key.indexOf(' '), sourceId = key.slice(0, space), instance = key.slice(space + 1);
    const scope = s.scope === 'system' ? 'system' : 'full', snapshots = s.includeSnapshots !== false;
    const same = (r) => !r.resourceKind && r.sourceId === sourceId && r.instance === instance && Number.isFinite(at(r)) &&
      (!r.coverage || ((r.coverage.scope || 'full') === scope && (r.coverage.includeSnapshots !== false) === snapshots));
    const mine = runs.filter(same).sort((a, b) => at(a) - at(b));
    const samples = mine.filter((r) => r.status === 'success' && Number.isFinite(r.bytes) && r.bytes > 0 && at(r) >= now - WINDOW_DAYS * DAY).map((r) => ({ t: at(r), bytes: r.bytes }));
    const latest = samples[samples.length - 1] || null;
    // The newest run went over the limit (after the last success, if any).
    const over = mine.filter((r) => OVER_LIMIT.test(`${r.safetyReason || ''} ${r.error || ''}`) && (!latest || at(r) > latest.t)).pop() || null;
    if (!latest && !over) continue;
    const limitBytes = s.archiveLimitGiB * GiB, growth = growthPerDay(samples);
    const left = latest && growth > 0 ? (limitBytes - latest.bytes) / growth - (now - latest.t) / DAY : null;
    out.push({
      sourceId, instance, limitGiB: s.archiveLimitGiB, samples: samples.length,
      latestBytes: latest?.bytes ?? null, latestAt: latest ? new Date(latest.t).toISOString() : null,
      percent: latest ? Math.round((latest.bytes / limitBytes) * 1000) / 10 : null,
      growthBytesPerDay: growth === null ? null : Math.round(growth),
      daysToLimit: left === null ? null : Math.max(0, Math.round(left * 10) / 10),
      overLimitAt: over ? new Date(at(over)).toISOString() : null,
    });
  }
  return out.sort((a, b) => (b.overLimitAt ? 1 : 0) - (a.overLimitAt ? 1 : 0) || (b.percent ?? 0) - (a.percent ?? 0));
}
