import { normalizeHostResources, normalizePool } from './health.js';
import { projectInstance } from './instanceView.js';
import { calculateInfrastructureConfidence, calculateWorkloadConfidence, detectPlacementSkew, labelFor } from './confidenceEngine.js';
import { normalizeMember, sumMemberStorage } from './clusterView.js';
import { mapLimit } from './mapLimit.js';
import { offsiteBackupInfoForInstance } from './anvilonixStatus.js';

// Compact cluster rollup for the fleet overview card — reuses the same normalizeMember()
// the Cluster view and alert signal gathering already use, rather than a new per-member
// shape. try/catch (not just .catch on the call) because a fake/partial client in tests
// may not implement getCluster at all, which throws synchronously, not as a rejection.
//
// Also sums cpuThreads/memoryTotal/memoryUsed/storageTotal/storageUsed across every member —
// the ONLY correct source of a clustered server's true capacity, since a plain (untargeted)
// getResources()/storagePoolResources() call only reflects whichever member was actually
// contacted, not the cluster total. Mirrors routes/cluster.js's established per-member
// aggregation (list pools once, then storagePoolResources(pool.name, memberName) per member,
// summed via sumMemberStorage) rather than inventing a new pattern. An offline/unreachable
// member naturally contributes 0 to every sum — normalizeMember already zeroes memory when
// state is missing, and a failed storagePoolResources call resolves to null, which
// sumMemberStorage already skips — same "best effort, no member is required" spirit
// worstMemberMemoryPct already had.
async function summarizeCluster(client) {
  let cluster;
  try { cluster = await client.getCluster(); } catch { cluster = { enabled: false }; }
  if (!cluster || !cluster.enabled) return { enabled: false };
  const raw = await client.listClusterMembers().catch(() => []);
  const pools = await client.listStoragePools().catch(() => []);
  const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
    const name = m.server_name || m.name;
    // getResources(name) is the ONLY source of a member's CPU thread count (see
    // normalizeMember's comment) — cluster member state's sysinfo has no CPU field at all,
    // confirmed against a real Incus API response, so this fetch isn't optional for a
    // correct cpuThreads sum the way it's treated as optional (cpuVendor/cpuModel only) for
    // callers like alert evaluation that don't need the number.
    const [state, resources, poolSpaces] = await Promise.all([
      client.getClusterMemberState(name).catch(() => null),
      client.getResources(name).catch(() => null),
      Promise.all((Array.isArray(pools) ? pools : []).map((p) => client.storagePoolResources(p.name, name).catch(() => null))),
    ]);
    return normalizeMember(m, state, '', resources, sumMemberStorage(poolSpaces));
  }));
  const memoryPcts = members.filter((m) => m.memoryTotal > 0).map((m) => (m.memoryUsed / m.memoryTotal) * 100);
  return {
    enabled: true,
    memberNames: members.map((m) => m.name).filter(Boolean),
    memberCount: members.length,
    availableCount: members.filter((m) => m.available).length,
    worstMemberMemoryPct: memoryPcts.length ? Math.round(Math.max(...memoryPcts)) : null,
    cpuThreads: members.reduce((sum, m) => sum + m.cpuThreads, 0),
    memoryTotal: members.reduce((sum, m) => sum + m.memoryTotal, 0),
    memoryUsed: members.reduce((sum, m) => sum + m.memoryUsed, 0),
    storageTotal: members.reduce((sum, m) => sum + m.storageTotal, 0),
    storageUsed: members.reduce((sum, m) => sum + m.storageUsed, 0),
  };
}

// `anvilonixStatus`/`anvilonixSource` are optional: a raw fetchAnvilonixStatus() result
// and the already-matched Anvilonix source for this server (matchSourceForServer). Left
// undefined, offsiteBackupInfoForInstance's null-safety makes every workload's
// offsiteBackup factor fall back to its "could not be determined" partial-credit state —
// same as before this integration existed.
export function evaluateConfidenceFromInputs({ instances, host, snapshotsByInstance, placementRisk = null, guestUpdatesByInstance = {}, anvilonixStatus = null, anvilonixSource = null }) {
  const workloads = instances.map((instance) => ({
    name: instance.name,
    category: instance.category,
    status: instance.status,
    confidence: calculateWorkloadConfidence({
      instance,
      snapshots: snapshotsByInstance[instance.name] || [],
      host,
      guestUpdate: guestUpdatesByInstance[instance.name],
      offsiteBackup: offsiteBackupInfoForInstance(anvilonixStatus, anvilonixSource, instance.name),
    }),
  }));
  return { infrastructure: calculateInfrastructureConfidence(workloads, placementRisk), workloads };
}

// Full confidence evaluation for one server — the orchestration shared by the confidence
// route and the fleet overview (extracted verbatim from routes/confidence.js).
export async function evaluateServerConfidence(client, serverName, guestUpdatesByInstance = {}, { anvilonixStatus = null, anvilonixSource = null } = {}) {
  const [rawInstances, rawResources, rawPools] = await Promise.all([
    client.listInstances(),
    client.getResources().catch(() => ({})),
    client.listStoragePools().catch(() => []),
  ]);
  const pools = await Promise.all((Array.isArray(rawPools) ? rawPools : []).map(async (pool) => {
    const resources = await client.storagePoolResources(pool.name).catch(() => ({}));
    return normalizePool(pool, resources?.space || {});
  }));
  const host = { ...normalizeHostResources(rawResources || {}), pools };
  const instances = (Array.isArray(rawInstances) ? rawInstances : []).map((item) => projectInstance(item, serverName));
  const snapshotsByInstance = Object.fromEntries(await mapLimit(instances, 4, async (instance) => {
    const snapshots = await client.listSnapshots(instance.name).catch(() => []);
    return [instance.name, snapshots];
  }));
  // Placement skew only makes sense on a real (2+ member) cluster — just the member NAMES
  // are needed here (unlike summarizeCluster below, no per-member state/memory fetch), so
  // this is one extra call, not the N-per-member cost the fleet rollup pays.
  let placementRisk = null;
  try {
    const cluster = await client.getCluster();
    if (cluster && cluster.enabled) {
      const raw = await client.listClusterMembers().catch(() => []);
      const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
      placementRisk = detectPlacementSkew({ instances, memberNames });
    }
  } catch { /* not clustered, or the client doesn't implement getCluster at all — no risk to report */ }
  return { ...evaluateConfidenceFromInputs({ instances, host, snapshotsByInstance, placementRisk, guestUpdatesByInstance, anvilonixStatus, anvilonixSource }), host, instances };
}

// Compact per-server summary card for the fleet overview.
export async function summarizeServer(client, serverName, guestUpdatesByInstance = {}, anvilonixOpts = {}) {
  const { infrastructure, host, instances } = await evaluateServerConfidence(client, serverName, guestUpdatesByInstance, anvilonixOpts);
  const running = instances.filter((i) => i.status === 'Running').length;
  const poolPcts = (host.pools || []).filter((p) => p.total > 0).map((p) => (p.used / p.total) * 100);
  const worstPoolPct = poolPcts.length ? Math.round(Math.max(...poolPcts)) : null;
  const cluster = await summarizeCluster(client);
  // The correct capacity source depends on whether this server is a cluster: a clustered
  // server's own host.* fields only reflect the ONE member actually contacted (undercounting
  // the cluster), so a clustered server must use summarizeCluster's already-correct member-wide
  // sums instead — never host.* — while a standalone server's host.* IS the whole truth.
  const storageUsed = (host.pools || []).reduce((sum, p) => sum + p.used, 0);
  const storageTotal = (host.pools || []).reduce((sum, p) => sum + p.total, 0);
  const fleetCapacity = cluster.enabled
    ? { cpuThreads: cluster.cpuThreads, memoryUsed: cluster.memoryUsed, memoryTotal: cluster.memoryTotal, storageUsed: cluster.storageUsed, storageTotal: cluster.storageTotal }
    : { cpuThreads: host.cpuThreads, memoryUsed: host.memoryUsed, memoryTotal: host.memoryTotal, storageUsed, storageTotal };
  return {
    reachable: true,
    instances: { total: instances.length, running },
    cpuThreads: host.cpuThreads,
    memoryUsed: host.memoryUsed,
    memoryTotal: host.memoryTotal,
    worstPoolPct,
    fleetCapacity,
    confidence: { score: infrastructure.score, label: infrastructure.label },
    cluster,
  };
}

// Fleet-wide totals reduce shared by the Fleet Overview route and the digest scheduler —
// both need the identical aggregation over the same per-server summaries, so this is the one
// place it's computed rather than duplicated.
export function buildFleetTotals(summaries, { updatesSnap, alertsActive }) {
  const totals = summaries.reduce((acc, s) => {
    if (s.reachable) {
      acc.instances += s.instances.total;
      acc.running += s.instances.running;
      if (s.cluster?.enabled) acc.clusters += 1;
      const fc = s.fleetCapacity || {};
      acc.cpuThreads += fc.cpuThreads || 0;
      acc.memoryUsed += fc.memoryUsed || 0;
      acc.memoryTotal += fc.memoryTotal || 0;
      acc.storageUsed += fc.storageUsed || 0;
      acc.storageTotal += fc.storageTotal || 0;
      const daemon = updatesSnap.daemon[s.id];
      if (daemon?.outdated || daemon?.mismatched) acc.outdatedServers += 1;
      if (typeof s.confidence?.score === 'number') {
        acc._confidenceSum += s.confidence.score;
        acc._confidenceCount += 1;
      }
    }
    return acc;
  }, {
    servers: summaries.length, instances: 0, running: 0, clusters: 0, cpuThreads: 0, memoryUsed: 0, memoryTotal: 0, storageUsed: 0, storageTotal: 0,
    outdatedServers: 0, _confidenceSum: 0, _confidenceCount: 0,
  });
  const confidenceScore = totals._confidenceCount ? Math.round(totals._confidenceSum / totals._confidenceCount) : null;
  totals.confidence = confidenceScore === null ? null : { score: confidenceScore, label: labelFor(confidenceScore) };
  delete totals._confidenceSum;
  delete totals._confidenceCount;
  totals.alerts = {
    total: alertsActive.length,
    critical: alertsActive.filter((a) => a.severity === 'critical').length,
    warning: alertsActive.filter((a) => a.severity === 'warning').length,
  };
  return totals;
}
