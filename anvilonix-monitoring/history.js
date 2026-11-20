// Measurement history. Each fresh sample adds to 1-minute buckets kept for 24 hours and
// 15-minute buckets kept for 30 days; a bucket holds the average and the peak of the
// samples that fell in it. Values are stored per series, keyed by resource and metric:
//   node:<id>:cpu      host CPU %          node:<id>:memory     memory used, % of total
//   workload:<id>:cpu  CPU cores consumed  workload:<id>:memory memory used, MiB
//   workload:<id>:disk root disk used, % of its size (when the size is known)
//   pool:<id>:used     storage used, % of capacity
//   service:<name>:up  1 when a service check passed, 0 when it failed (the average is uptime)
//   service:<name>:latency  response time of passing checks, ms
// History is saved to a JSON file every few minutes and on shutdown, so a restart or
// upgrade loses at most a few minutes. Gaps (Monitoring stopped, a workload stopped)
// stay gaps; nothing is filled in.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export const TIERS = { fine: { step: 60000, keep: 24 * 3600000 }, coarse: { step: 15 * 60000, keep: 30 * 86400000 } };
export const RANGES = { '1h': { span: 3600000, tier: 'fine' }, '24h': { span: 24 * 3600000, tier: 'fine' }, '7d': { span: 7 * 86400000, tier: 'coarse' }, '30d': { span: 30 * 86400000, tier: 'coarse' } };
export const UNITS = { cpu: { node: 'percent', workload: 'cores' }, memory: { node: 'percent', workload: 'MiB' }, disk: { workload: 'percent' }, used: { pool: 'percent' }, up: { service: 'ratio' }, latency: { service: 'ms' } };
const KEY = /^(node|workload|pool|service):(.{1,500}):(cpu|memory|disk|used|up|latency)$/s;
const round = (v) => Number(v.toPrecision(4));
const finite = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const pct = (used, total) => (finite(used) && finite(total) && total > 0 ? Math.min(100, (used / total) * 100) : null);

export function unitOf(key) {
  const m = KEY.exec(key);
  return m ? UNITS[m[3]]?.[m[1]] || null : null;
}

// The values one monitoring snapshot contributes, as {seriesKey: number}.
export function seriesValues(snapshot) {
  const out = {};
  const put = (key, v) => { if (finite(v)) out[key] = v; };
  for (const n of snapshot?.nodes || []) {
    put(`node:${n.id}:cpu`, n.cpuPercent);
    put(`node:${n.id}:memory`, pct(n.memoryUsed, n.memoryTotal));
  }
  for (const w of snapshot?.workloads || []) {
    if (w.status !== 'Running') continue;
    put(`workload:${w.id}:cpu`, w.cpuCoresUsed);
    if (finite(w.memoryUsed)) put(`workload:${w.id}:memory`, w.memoryUsed / 1048576);
    put(`workload:${w.id}:disk`, pct(w.diskUsed, w.diskAllocated));
  }
  for (const p of snapshot?.storage || []) put(`pool:${p.id}:used`, pct(p.used, p.total));
  return out;
}

export function createHistory({ file = null, clock = Date.now, maxSeries = 2000, log = console.warn } = {}) {
  // series: key -> {fine: Map(bucketStart -> [sum, count, max]), coarse: Map(...)}
  const series = new Map();
  let dirty = false, saving = null, failing = false;

  function add(tier, buckets, t, v) {
    const { step } = TIERS[tier], start = t - (t % step);
    const b = buckets.get(start);
    if (b) { b[0] += v; b[1] += 1; if (v > b[2]) b[2] = v; } else buckets.set(start, [v, 1, v]);
  }
  // Buckets are inserted in time order, so expired ones are at the front.
  function prune(now) {
    for (const [key, s] of series) {
      for (const tier of Object.keys(TIERS)) {
        const cutoff = now - TIERS[tier].keep;
        for (const start of s[tier].keys()) { if (start + TIERS[tier].step <= cutoff) s[tier].delete(start); else break; }
      }
      if (!s.fine.size && !s.coarse.size) series.delete(key);
    }
  }

  function record(values, at = clock()) {
    for (const [key, v] of Object.entries(values)) {
      if (!KEY.test(key) || !finite(v)) continue;
      let s = series.get(key);
      if (!s) { if (series.size >= maxSeries) continue; s = { fine: new Map(), coarse: new Map() }; series.set(key, s); }
      add('fine', s.fine, at, v);
      add('coarse', s.coarse, at, v);
    }
    prune(at);
    dirty = true;
  }

  // Points [[bucketStart, average, peak], ...] in time order for one range.
  function query(key, range) {
    const r = RANGES[range];
    if (!r) throw Object.assign(new Error('range must be 1h, 24h, 7d or 30d'), { statusCode: 400 });
    const s = series.get(key), from = clock() - r.span;
    const points = [];
    if (s) for (const [start, [sum, count, max]] of s[r.tier]) if (start + TIERS[r.tier].step > from) points.push([start, round(sum / count), round(max)]);
    return { unit: unitOf(key), step: TIERS[r.tier].step, points };
  }

  // Mean of every sample in a range (sum over count, not an average of averages), with
  // the number of samples; null when nothing was recorded.
  function summary(key, range) {
    const r = RANGES[range], s = series.get(key);
    if (!r || !s) return null;
    const from = clock() - r.span;
    let sum = 0, count = 0;
    for (const [start, b] of s[r.tier]) if (start + TIERS[r.tier].step > from) { sum += b[0]; count += b[1]; }
    return count ? { mean: sum / count, samples: count } : null;
  }

  async function load() {
    if (!file) return;
    let raw;
    try { raw = JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') log(JSON.stringify({ warning: 'history-unreadable', error: e.message })); return; }
    if (raw?.schemaVersion !== 1 || typeof raw.series !== 'object' || !raw.series) return;
    for (const [key, tiers] of Object.entries(raw.series)) {
      if (!KEY.test(key) || series.size >= maxSeries) continue;
      const s = { fine: new Map(), coarse: new Map() };
      for (const tier of Object.keys(TIERS)) {
        for (const b of Array.isArray(tiers?.[tier]) ? tiers[tier] : []) {
          if (Array.isArray(b) && b.length === 4 && b.every(finite) && b[2] >= 1) s[tier].set(b[0], [b[1], b[2], b[3]]);
        }
        s[tier] = new Map([...s[tier]].sort((a, b) => a[0] - b[0]));
      }
      series.set(key, s);
    }
    prune(clock());
  }

  // Atomic replace, one write at a time.
  async function save() {
    if (!file || !dirty) return saving;
    if (saving) return saving;
    dirty = false;
    const body = { schemaVersion: 1, savedAt: new Date(clock()).toISOString(), series: {} };
    for (const [key, s] of series) body.series[key] = Object.fromEntries(Object.keys(TIERS).map((tier) => [tier, [...s[tier]].map(([t, [sum, count, max]]) => [t, round(sum), count, round(max)])]));
    saving = (async () => {
      try {
        await mkdir(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify(body), { mode: 0o600 });
        await rename(tmp, file);
        failing = false;
      } catch (e) {
        dirty = true;
        // Logged once until a save succeeds again, so an unwritable directory is not repeated every few minutes.
        if (!failing) log(JSON.stringify({ warning: 'history-save-failed', file, error: e.message }));
        failing = true;
      }
      finally { saving = null; }
    })();
    return saving;
  }

  return { record, query, summary, load, save, size: () => series.size, has: (key) => series.has(key) };
}
