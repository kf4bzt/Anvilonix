// Pure alert rule evaluation. No I/O.

export const DEFAULT_RULES = {
  serverUnreachable: { enabled: true },
  storagePressure: { enabled: true, thresholdPct: 85 },
  memberDown: { enabled: true },
  memberMemoryPressure: { enabled: true, thresholdPct: 85 },
  memberStoragePressure: { enabled: true, thresholdPct: 85 },
  instanceDown: { enabled: true },
  instanceDiskPressure: { enabled: true, thresholdPct: 85 },
  backupFailed: { enabled: true },
  incusOutdated: { enabled: true },
  incusVersionMismatch: { enabled: true },
  gitopsStaleDrift: { enabled: true, thresholdHours: 24 },
  // Evaluated by Anvilonix Monitoring from its measurements and history, which it reads
  // through /api/integrations/monitoring/v1/rules; Control delivers what it reports.
  instanceCpuSustained: { enabled: true, thresholdPct: 90, thresholdMinutes: 15 },
  instanceMemorySustained: { enabled: true, thresholdPct: 95, thresholdMinutes: 10 },
  capacityForecast: { enabled: true, thresholdDays: 14 },
  // A TLS certificate within thresholdDays of expiry (warning; critical within 3 days).
  certificateExpiry: { enabled: true, thresholdDays: 14 },
  // A scheduled S3 backup whose archive nears its transfer limit (Anvilonix Backups' size
  // trends): warning at thresholdPct or within 14 days at its growth, critical at 95%,
  // within 3 days, or once a run was stopped over the limit.
  backupSizeLimit: { enabled: true, thresholdPct: 80 },
};
export const MONITORING_RULES = ['instanceCpuSustained', 'instanceMemorySustained', 'capacityForecast', 'certificateExpiry'];

const mk = (serverId, rule, subject, severity, title, message) => ({
  key: `${serverId}:${rule}:${subject}`, rule, serverId, subject, severity, title, message,
});

export function evaluateServer(signals, config, seenRunning) {
  const rules = { ...DEFAULT_RULES, ...(config && config.rules) };
  const seen = new Set(seenRunning || []);
  const firing = [];
  const serverId = signals.serverId;
  const name = signals.serverName || serverId;

  if (!signals.reachable) {
    if (rules.serverUnreachable.enabled) firing.push(mk(serverId, 'server-unreachable', '', 'critical', `${name} is unreachable`, `The Incus API for ${name} is not responding.`));
    return { firing, seenRunning: [...seen] };
  }

  if (rules.storagePressure.enabled) {
    const th = Number(rules.storagePressure.thresholdPct) || 85;
    for (const p of signals.pools || []) {
      if (p.total > 0) {
        const pct = Math.round((p.used / p.total) * 100);
        if (pct >= th) firing.push(mk(serverId, 'storage-pressure', p.name, pct >= 95 ? 'critical' : 'warning', `Storage pool ${p.name} at ${pct}%`, `Pool ${p.name} on ${name} is ${pct}% full (threshold ${th}%).`));
      }
    }
  }

  if (rules.memberDown.enabled) {
    for (const m of signals.members || []) {
      if (m.status === 'Evacuated' || m.status === 'Offline') firing.push(mk(serverId, 'member-down', m.name, 'warning', `Cluster member ${m.name} is ${m.status}`, `Member ${m.name} on ${name} is ${m.status}.`));
    }
  }

  if (rules.memberMemoryPressure.enabled) {
    const th = Number(rules.memberMemoryPressure.thresholdPct) || 85;
    for (const m of signals.members || []) {
      // memoryTotal is 0 for a member whose state couldn't be fetched (offline/unreachable) —
      // memberDown already covers that case, so this rule only ever fires on real usage data.
      if (m.memoryTotal > 0) {
        const pct = Math.round((m.memoryUsed / m.memoryTotal) * 100);
        if (pct >= th) firing.push(mk(serverId, 'member-memory-pressure', m.name, pct >= 95 ? 'critical' : 'warning', `Cluster member ${m.name} memory at ${pct}%`, `Member ${m.name} on ${name} is using ${pct}% of its RAM (threshold ${th}%).`));
      }
    }
  }

  if (rules.memberStoragePressure.enabled) {
    const th = Number(rules.memberStoragePressure.thresholdPct) || 85;
    for (const mp of signals.memberPools || []) {
      if (mp.total > 0) {
        const pct = Math.round((mp.used / mp.total) * 100);
        if (pct >= th) firing.push(mk(serverId, 'member-storage-pressure', `${mp.member}/${mp.name}`, pct >= 95 ? 'critical' : 'warning', `Pool ${mp.name} on ${mp.member} at ${pct}%`, `Pool ${mp.name} on cluster member ${mp.member} (${name}) is ${pct}% full (threshold ${th}%).`));
      }
    }
  }

  if (rules.incusOutdated.enabled && signals.daemonOutdated) {
    firing.push(mk(serverId, 'incus-outdated', '', 'warning', `${name} is running an outdated Incus version`, `${name} is behind the latest available Incus release.`));
  }
  if (rules.incusVersionMismatch.enabled && signals.daemonMismatched) {
    firing.push(mk(serverId, 'incus-version-mismatch', '', 'warning', `${name} has mismatched Incus versions across members`, `Cluster members on ${name} are not all running the same Incus version.`));
  }

  if (rules.instanceDiskPressure.enabled) {
    const th = Number(rules.instanceDiskPressure.thresholdPct) || 85;
    for (const i of signals.instances || []) {
      // total is 0 for the common case (no size quota set on the root device) — nothing to
      // be a percentage of, so skip rather than firing on a meaningless 0/0 or divide-by-zero.
      if (i.total > 0) {
        const pct = Math.round((i.used / i.total) * 100);
        if (pct >= th) firing.push(mk(serverId, 'instance-disk-pressure', i.name, pct >= 95 ? 'critical' : 'warning', `${i.name} disk at ${pct}%`, `Instance ${i.name} on ${name} is using ${pct}% of its root disk quota (threshold ${th}%).`));
      }
    }
  }

  for (const i of signals.instances || []) {
    const rk = `${serverId}:${i.name}`;
    if (i.status === 'Running') seen.add(rk);
    else if (i.status === 'Stopped' && seen.has(rk) && rules.instanceDown.enabled) {
      firing.push(mk(serverId, 'instance-down', i.name, 'warning', `${i.name} is stopped`, `Instance ${i.name} on ${name} was running and is now stopped.`));
    }
  }

  return { firing, seenRunning: [...seen] };
}

// GitOps drift that's sat unapproved past a threshold — a non-Incus-signals input source
// (gitopsStore's drift records, not a live per-server signals object), so it's a separate pure
// helper called directly from lib/alertEvaluator.js's tick(), not from evaluateServer() above.
// Fires/resolves through the same diffAlerts() active-alert lifecycle as every other rule: the
// item's own (now-preserved, see gitopsStore.recordDrift) `id` is the dedup subject, so an
// alert doesn't re-fire every tick while a resource remains stuck in the same drift state.
const gib = (b) => `${(b / 1024 ** 3).toFixed(1)} GiB`;
export function backupSizeAlerts(trends, config, serverFor) {
  const rule = { ...DEFAULT_RULES.backupSizeLimit, ...(config && config.rules && config.rules.backupSizeLimit) };
  if (!rule.enabled) return [];
  const out = [];
  for (const t of trends || []) {
    if (!t || typeof t.instance !== 'string' || typeof t.sourceId !== 'string' || !Number.isInteger(t.limitGiB)) continue;
    const serverId = serverFor(t.sourceId), subject = `${t.sourceId}/${t.instance}`;
    if (t.overLimitAt) {
      out.push(mk(serverId, 'backup-size-limit', subject, 'critical', `Backup over its transfer limit: ${t.instance}`,
        `The latest backup of ${t.instance} was stopped at its ${t.limitGiB} GiB transfer limit, so every run fails until the limit is raised (Protection → Edit schedule) or snapshots are left out.`));
      continue;
    }
    if (!Number.isFinite(t.percent) || !Number.isFinite(t.latestBytes)) continue;
    const days = Number.isFinite(t.daysToLimit) ? t.daysToLimit : null;
    if (t.percent < (Number(rule.thresholdPct) || 80) && !(days !== null && days <= 14)) continue;
    const severity = t.percent >= 95 || (days !== null && days <= 3) ? 'critical' : 'warning';
    out.push(mk(serverId, 'backup-size-limit', subject, severity, `Backup nearing its transfer limit: ${t.instance}`,
      `The latest backup of ${t.instance} was ${gib(t.latestBytes)}, ${t.percent}% of its ${t.limitGiB} GiB transfer limit${t.growthBytesPerDay > 0 ? `, growing about ${gib(t.growthBytesPerDay)} a day` : ''}${days !== null ? `; at this rate it reaches the limit in about ${Math.floor(days)} day${Math.floor(days) === 1 ? '' : 's'}` : ''}. Raise the limit in its schedule (Protection → Edit schedule) before then.`));
  }
  return out;
}

export function staleDriftAlerts(driftItems, config, nowMs) {
  const rule = { ...DEFAULT_RULES.gitopsStaleDrift, ...(config && config.rules && config.rules.gitopsStaleDrift) };
  if (!rule.enabled) return [];
  const thresholdMs = (Number(rule.thresholdHours) || 24) * 3600000;
  const out = [];
  for (const d of driftItems || []) {
    if (d.status !== 'pending') continue;
    const ageMs = nowMs - new Date(d.detectedAt).getTime();
    if (ageMs < thresholdMs) continue;
    const ageHours = Math.round(ageMs / 3600000);
    const severity = ageMs >= thresholdMs * 2 ? 'critical' : 'warning';
    const subject = d.resourceName || d.kind;
    out.push(mk(d.serverId, 'gitops-stale-drift', d.id, severity,
      `GitOps drift pending ${ageHours}h: ${subject}`,
      `"${subject}" on this server has been proposed drift for ${ageHours}h without being approved or rejected.`));
  }
  return out;
}

export function diffAlerts(activeMap, firing, nowIso = new Date().toISOString()) {
  const active = activeMap || {};
  const byKey = new Map((firing || []).map((f) => [f.key, f]));
  const toFire = [];
  const toResolve = [];
  const nextActive = {};
  for (const [key, f] of byKey) {
    const existing = active[key];
    nextActive[key] = { ...f, state: 'active', firstSeen: existing ? existing.firstSeen : nowIso, lastSeen: nowIso };
    if (!existing) toFire.push(nextActive[key]);
  }
  for (const [key, a] of Object.entries(active)) {
    if (!byKey.has(key)) toResolve.push({ ...a, state: 'resolved', resolvedAt: nowIso });
  }
  return { toFire, toResolve, nextActive };
}
