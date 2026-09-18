import { buildWorkloadRecommendations, prioritizeInfrastructureRecommendations } from './recommendationsEngine.js';
const DAY = 24 * 60 * 60 * 1000;

export const CONFIDENCE_WEIGHTS = Object.freeze({
  state: 20,
  recovery: 10,
  offsiteBackup: 10,
  host: 15,
  storage: 15,
  network: 10,
  resources: 10,
  maintenance: 10,
});

function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
export function labelFor(score) {
  if (score >= 90) return 'Excellent';
  if (score >= 75) return 'Good';
  if (score >= 55) return 'Needs attention';
  return 'At risk';
}
function factor(key, earned, reason, recommendation = null, available = true) {
  const maximum = CONFIDENCE_WEIGHTS[key];
  return { key, label: ({ state: 'Workload state', recovery: 'Recovery', offsiteBackup: 'Off-site backup', host: 'Host health', storage: 'Storage', network: 'Networking', resources: 'Resource pressure', maintenance: 'Maintenance' })[key], earned: clamp(Math.round(earned), 0, maximum), maximum, reason, recommendation, available };
}
function snapshotTime(snapshot) {
  const raw = snapshot?.created_at || snapshot?.createdAt || snapshot?.creation_date || snapshot?.expires_at;
  const value = raw ? new Date(raw).getTime() : NaN;
  return Number.isFinite(value) ? value : null;
}
// Shared by both recovery-ish factors (on-source snapshot recency and off-site
// backup recency) — same day-tier shape, just scaled to each factor's own weight.
function ageTierScore(ageDays, maximum) {
  if (ageDays <= 1) return maximum;
  if (ageDays <= 7) return Math.round(maximum * 0.8);
  if (ageDays <= 30) return Math.round(maximum * 0.5);
  return Math.round(maximum * 0.2);
}

export function calculateWorkloadConfidence({ instance = {}, snapshots = [], host = {}, guestUpdate, offsiteBackup, now = Date.now() } = {}) {
  const running = String(instance.status || '').toLowerCase() === 'running';
  const knownStopped = String(instance.status || '').toLowerCase() === 'stopped';
  const state = running
    ? factor('state', 20, 'Workload is running normally.')
    : knownStopped
      ? factor('state', 12, 'Workload is stopped.', 'Start it if it is expected to provide a service.')
      : factor('state', 5, `Workload state is ${instance.status || 'unknown'}.`, 'Review the workload lifecycle state.');

  // On-source recovery point (an Incus snapshot) — fast, but lives on the same
  // storage as the workload itself, so it doesn't survive a host/pool failure.
  // Off-site backup (below) is scored as its own factor precisely so a workload
  // can't hide a missing/broken off-site copy behind a healthy local snapshot.
  const times = snapshots.map(snapshotTime).filter(Boolean).sort((a, b) => b - a);
  let recovery;
  if (!times.length) recovery = factor('recovery', 0, 'No on-source recovery point (snapshot) is available.', 'Create a snapshot before making changes.');
  else {
    const ageDays = (now - times[0]) / DAY;
    const earned = ageTierScore(ageDays, CONFIDENCE_WEIGHTS.recovery);
    if (ageDays <= 1) recovery = factor('recovery', earned, 'An on-source snapshot was created within the last 24 hours.');
    else recovery = factor('recovery', earned, `Newest on-source snapshot is ${Math.floor(ageDays)} days old.`, ageDays <= 7 ? 'Create a fresh snapshot before high-risk changes.' : 'Create and verify a current snapshot.');
  }

  // Off-site backup (Anvilonix Backups) — `offsiteBackup` is undefined when the
  // Anvilonix integration isn't reachable/configured for this server at all
  // (partial credit, same "unavailable telemetry" treatment as host/storage
  // below); otherwise it's { configured, lastRun } from
  // lib/anvilonixStatus.js#offsiteBackupInfoForInstance.
  let offsite;
  if (offsiteBackup == null) {
    offsite = factor('offsiteBackup', CONFIDENCE_WEIGHTS.offsiteBackup * 0.6, 'Off-site backup status could not be determined for this server.', 'Verify the Anvilonix Backups integration for this server.', false);
  } else if (!offsiteBackup.configured) {
    offsite = factor('offsiteBackup', 0, 'No off-site backup schedule is configured for this workload.', 'Configure an off-site backup schedule and target for this workload.');
  } else {
    const lastRun = offsiteBackup.lastRun;
    if (!lastRun) {
      offsite = factor('offsiteBackup', CONFIDENCE_WEIGHTS.offsiteBackup * 0.5, 'Off-site backup is scheduled but has not run yet.', 'Wait for the first scheduled off-site backup, or run one now.');
    } else if (lastRun.status === 'failed') {
      offsite = factor('offsiteBackup', 2, `The most recent scheduled backup run failed: ${lastRun.error || 'unknown error'}`, 'Investigate and re-run the failed backup.');
    } else if (lastRun.remoteStatus === 'failed') {
      offsite = factor('offsiteBackup', 2, `The most recent off-site backup copy failed: ${lastRun.remoteError || 'unknown error'}`, 'Investigate and re-run the failed off-site backup copy.');
    } else if (lastRun.remoteStatus !== 'success') {
      // Older run, recorded before remoteStatus existed, or a run predating this
      // schedule's off-site target — we know a run happened but not whether the
      // off-site copy itself actually landed.
      offsite = factor('offsiteBackup', CONFIDENCE_WEIGHTS.offsiteBackup * 0.5, 'The most recent backup run’s off-site copy status is unknown.', 'Run a fresh backup to confirm the off-site copy succeeds.');
    } else {
      const finishedAt = lastRun.finishedAt || lastRun.startedAt;
      const finishedTime = finishedAt ? new Date(finishedAt).getTime() : NaN;
      if (!Number.isFinite(finishedTime)) {
        offsite = factor('offsiteBackup', CONFIDENCE_WEIGHTS.offsiteBackup * 0.5, 'The most recent off-site backup succeeded, but its timestamp is unknown.', 'Run a fresh backup to confirm current off-site coverage.');
      } else {
        const ageDays = (now - finishedTime) / DAY;
        const earned = ageTierScore(ageDays, CONFIDENCE_WEIGHTS.offsiteBackup);
        offsite = ageDays <= 1
          ? factor('offsiteBackup', earned, 'An off-site backup completed within the last 24 hours.')
          : factor('offsiteBackup', earned, `Newest off-site backup is ${Math.floor(ageDays)} days old.`, ageDays <= 7 ? 'Confirm the next scheduled off-site backup runs on time.' : 'Run a fresh off-site backup soon.');
      }
    }
  }

  const hostAvailable = Number.isFinite(host.memoryTotal) || Number.isFinite(host.cpuThreads);
  const memoryPct = host.memoryTotal > 0 ? (host.memoryUsed / host.memoryTotal) * 100 : null;
  const hostFactor = !hostAvailable
    ? factor('host', 10, 'Host telemetry is unavailable; partial credit is used.', 'Restore host health telemetry.', false)
    : memoryPct != null && memoryPct >= 95
      ? factor('host', 5, `Host memory utilization is ${Math.round(memoryPct)}%.`, 'Reduce host memory pressure.')
      : memoryPct != null && memoryPct >= 85
        ? factor('host', 10, `Host memory utilization is ${Math.round(memoryPct)}%.`, 'Review host memory growth.')
        : factor('host', 15, 'Host capacity is within a healthy range.');

  const pools = Array.isArray(host.pools) ? host.pools : [];
  const poolPcts = pools.map((p) => p.total > 0 ? (p.used / p.total) * 100 : null).filter((v) => v != null);
  const worstPool = poolPcts.length ? Math.max(...poolPcts) : null;
  const storage = worstPool == null
    ? factor('storage', 10, 'Storage capacity telemetry is unavailable; partial credit is used.', 'Restore storage capacity telemetry.', false)
    : worstPool >= 95
      ? factor('storage', 3, `A storage pool is ${Math.round(worstPool)}% utilized.`, 'Expand capacity or remove unused data immediately.')
      : worstPool >= 85
        ? factor('storage', 8, `A storage pool is ${Math.round(worstPool)}% utilized.`, 'Plan storage expansion or cleanup.')
        : worstPool >= 70
          ? factor('storage', 12, `Highest storage utilization is ${Math.round(worstPool)}%.`, 'Watch storage growth.')
          : factor('storage', 15, 'Storage capacity is within a comfortable range.');

  const hasIp = Boolean(instance.ipv4);
  const network = running && !hasIp
    ? factor('network', 6, 'Running workload has no reported IPv4 address.', 'Verify its network attachment and address assignment.')
    : factor('network', 10, hasIp ? 'Workload has a reported network address.' : 'No active network address is expected while stopped.');

  const cpu = Number(instance.cpuPct);
  const mem = Number(instance.memory);
  const resourcePressure = Number.isFinite(cpu) && cpu >= 95
    ? factor('resources', 3, `CPU utilization is ${Math.round(cpu)}%.`, 'Inspect sustained CPU pressure.')
    : Number.isFinite(cpu) && cpu >= 80
      ? factor('resources', 7, `CPU utilization is ${Math.round(cpu)}%.`, 'Watch workload CPU demand.')
      : host.memoryTotal > 0 && mem / host.memoryTotal >= 0.5
        ? factor('resources', 7, 'Workload is consuming a large share of host memory.', 'Review memory limits and demand.')
        : factor('resources', 10, 'No significant workload resource pressure is visible.');

  const maintenance = !guestUpdate
    ? factor('maintenance', 6, 'Guest maintenance telemetry is not yet connected; partial credit is used.', 'Connect update and maintenance telemetry.', false)
    : !guestUpdate.available
      ? factor('maintenance', 6, 'Guest maintenance data is unavailable for this workload.', 'Guest package manager could not be determined, or the instance is stopped.', false)
      : guestUpdate.pending === 0
        ? factor('maintenance', 10, 'No pending package updates were found.')
        : guestUpdate.pending < 5
          ? factor('maintenance', 8, `${guestUpdate.pending} pending package updates were found.`, 'Review and apply pending guest package updates when convenient.')
          : guestUpdate.pending < 20
            ? factor('maintenance', 6, `${guestUpdate.pending} pending package updates were found.`, 'Schedule time to apply pending guest package updates.')
            : factor('maintenance', 3, `${guestUpdate.pending} pending package updates were found.`, 'This workload has a significant backlog of pending guest package updates — plan to apply them.');
  const factors = [state, recovery, offsite, hostFactor, storage, network, resourcePressure, maintenance];
  const score = factors.reduce((sum, item) => sum + item.earned, 0);
  const recommendations = buildWorkloadRecommendations(factors, instance.name || 'workload');
  const coverage = Math.round((factors.filter((item) => item.available).reduce((sum, item) => sum + item.maximum, 0) / 100) * 100);
  return { score, maximum: 100, label: labelFor(score), evaluatedAt: new Date(now).toISOString(), coverage, factors, recommendations };
}

// A cluster-placement risk, not a scored factor: rebalancing instances across members
// doesn't change any individual workload's state/recovery/host/etc, so it deliberately
// does not move the infrastructure score — it's reported separately as placementRisk,
// null when there's nothing to flag (fewer than 2 members, no instances, or instances
// already spread across more than one member).
export function detectPlacementSkew({ instances = [], memberNames = [] } = {}) {
  if (!Array.isArray(memberNames) || memberNames.length < 2) return null;
  const hosts = new Set();
  let total = 0;
  for (const inst of instances) {
    if (!inst || !memberNames.includes(inst.host)) continue;
    hosts.add(inst.host);
    total += 1;
  }
  if (total === 0 || hosts.size !== 1) return null;
  const [member] = hosts;
  const idleMembers = memberNames.filter((m) => m !== member);
  const idleList = idleMembers.length === 1 ? `member "${idleMembers[0]}" is` : `members ${idleMembers.map((m) => `"${m}"`).join(', ')} are`;
  return {
    member,
    instanceCount: total,
    idleMembers,
    message: `All ${total} instance${total === 1 ? '' : 's'} on this server are running on cluster member "${member}"; ${idleList} idle. A single member failure would take down every workload here.`,
  };
}

export function calculateInfrastructureConfidence(workloads = [], placementRisk = null) {
  const valid = workloads.filter((item) => Number.isFinite(item?.confidence?.score));
  const score = valid.length ? Math.round(valid.reduce((sum, item) => sum + item.confidence.score, 0) / valid.length) : 0;
  const categories = {};
  for (const key of Object.keys(CONFIDENCE_WEIGHTS)) {
    const values = valid.map((item) => item.confidence.factors.find((factor) => factor.key === key)).filter(Boolean);
    categories[key] = values.length ? Math.round(values.reduce((sum, factor) => sum + (factor.earned / factor.maximum) * 100, 0) / values.length) : 0;
  }
  const recommendations = prioritizeInfrastructureRecommendations(valid, 8);
  return { score, maximum: 100, label: labelFor(score), workloadCount: valid.length, categories, recommendations, placementRisk: placementRisk || null, evaluatedAt: new Date().toISOString() };
}
