// Per-instance live figures and one health verdict, built only from data the workspace
// already has: Control's inventory, Monitoring's measurements, Backups' coverage, Control's
// alerts and update tracker, and Deploy's readiness. Missing sources are said to be
// missing; they never count as healthy.
import {deploymentFor} from './model.js';

const HOUR = 3600000;
const LEVELS = ['good', 'off', 'unknown', 'warn', 'bad'];
const worse = (a, b) => (LEVELS.indexOf(b) > LEVELS.indexOf(a) ? b : a);
const num = (v) => (Number.isFinite(v) ? v : null);

// Monitoring's workload for this instance: same name, on a node of the same connection.
export function workloadFor(snapshot, i) {
  const d = snapshot?.monitoring?.status === 'connected' || snapshot?.monitoring?.status === 'partial' ? snapshot.monitoring.data : null;
  if (!d) return null;
  const nodes = new Map((d.nodes || []).map((n) => [n.id, n]));
  const matches = (d.workloads || []).filter((w) => w.name === i.name && (!w.project || w.project === 'default')
    && (nodes.get(w.nodeId)?.serverId ? nodes.get(w.nodeId).serverId === i.serverId : true));
  return matches.length === 1 ? matches[0] : null;
}

export function instanceMetrics(snapshot, i) {
  const w = workloadFor(snapshot, i);
  const running = i.status === 'Running';
  return {
    cpuPercent: running ? num(w?.cpuPercent) : null,
    memoryUsed: running ? (num(w?.memoryUsed) ?? num(i.memoryUsed)) : null,
    memoryLimit: num(w?.memoryAllocated),
    diskUsed: num(i.diskUsed) ?? num(w?.diskUsed),
    diskTotal: num(i.diskTotal) ?? num(w?.diskAllocated),
    ipv4: running ? i.ipv4 || null : null,
    startedAt: running ? i.startedAt || null : null,
    measured: !!w,
  };
}

const ago = (ms) => (ms < HOUR ? `${Math.max(1, Math.round(ms / 60000))}m` : ms < 48 * HOUR ? `${Math.round(ms / HOUR)}h` : `${Math.round(ms / (24 * HOUR))}d`);
export const duration = ago;

// One verdict for the row: the worst of its reasons. Each reason is {level, text}.
export function instanceHealth(snapshot, i, now = Date.now()) {
  const reasons = [];
  const add = (level, text) => reasons.push({level, text});
  if (i.status === 'Running') add('good', 'Running');
  else if (i.status === 'Stopped') add('off', 'Stopped');
  else add('bad', `State: ${i.status || 'unknown'}`);

  if (snapshot?.alerts?.status === 'connected') {
    for (const a of snapshot.alerts.data?.active || []) {
      if (a.serverId === i.serverId && a.subject === i.name) add(a.severity === 'critical' ? 'bad' : 'warn', a.title || a.rule || 'Active alert');
    }
  } else add('unknown', 'Alerts could not be read');

  const backups = snapshot?.backups;
  if (backups?.status === 'connected') {
    const c = (backups.data?.coverage || []).find((x) => x.serverId === i.serverId && x.instance === i.name);
    if (!c || c.coverage === 'unmapped') add('unknown', 'Backups are not mapped to this connection');
    else if (c.coverage === 'missing') add('warn', 'No backup or schedule');
    else if (c.coverage === 'scheduled-empty') add('warn', 'Scheduled, no copy yet');
    else {
      const age = now - Date.parse(c.latestBackup?.createdAt);
      if (!Number.isFinite(age)) add('unknown', 'Backup time not reported');
      else add(age > 7 * 24 * HOUR ? 'bad' : age > 48 * HOUR ? 'warn' : 'good', `Last backup ${ago(age)} ago`);
    }
  } else if (backups && backups.status !== 'unconfigured') add('unknown', 'Backups could not be read');

  const guest = snapshot?.updates?.data?.guests?.[i.serverId]?.[i.name];
  if (guest?.pending > 0) add('warn', `${guest.pending} package update${guest.pending === 1 ? '' : 's'} pending`);

  const d = deploymentFor(snapshot, i);
  if (d?.serviceStatus === 'ready') add('good', 'Service ready');
  else if (['setup-failed', 'timed-out', 'not-running'].includes(d?.serviceStatus)) add('bad', `Service ${d.serviceStatus.replace('-', ' ')}`);

  const m = instanceMetrics(snapshot, i);
  const pressure = (used, total, what) => {
    if (used === null || !total) return;
    const p = (used / total) * 100;
    if (p >= 95) add('bad', `${what} ${Math.round(p)}% full`);
    else if (p >= 85) add('warn', `${what} ${Math.round(p)}% full`);
  };
  pressure(m.memoryUsed, m.memoryLimit, 'Memory');
  pressure(m.diskUsed, m.diskTotal, 'Disk');

  let level = reasons.reduce((l, r) => worse(l, r.level), 'good');
  const order = (r) => -LEVELS.indexOf(r.level);
  return {level, reasons: reasons.slice().sort((a, b) => order(a) - order(b))};
}

export const HEALTH_LABEL = {good: 'Healthy', warn: 'Needs attention', bad: 'Problem', unknown: 'Partly unknown', off: 'Stopped'};

// Recent samples per instance, kept in this browser tab only (a trend while you watch,
// not stored history).
export function createHistory(limit = 60) {
  const series = new Map();
  return {
    record(snapshot, instances, now = Date.now()) {
      for (const i of instances) {
        const key = `${i.serverId}/${i.name}`, m = instanceMetrics(snapshot, i), list = series.get(key) || [];
        if (list.length && now - list[list.length - 1].t < 5000) continue;
        list.push({t: now, cpu: m.cpuPercent, mem: m.memoryUsed});
        if (list.length > limit) list.shift();
        series.set(key, list);
      }
    },
    get: (i) => series.get(`${i.serverId}/${i.name}`) || [],
  };
}

// A small trend line as inline SVG (the page's CSP allows no inline style attributes).
export function sparkline(values, {width = 120, height = 28, max} = {}) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) return '';
  const top = max ?? Math.max(...v, 1), step = width / (v.length - 1);
  const pts = v.map((x, n) => `${(n * step).toFixed(1)},${(height - 2 - (Math.min(x, top) / top) * (height - 4)).toFixed(1)}`).join(' ');
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}
