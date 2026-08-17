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
};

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
