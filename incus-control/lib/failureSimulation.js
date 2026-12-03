import { buildTopologyGraph, topologyDependencies } from '../shared/topologyGraph.js';
import { bytes } from './liveMonitoring.js';

// Pools whose data is reachable from every member. Everything else is local to the host.
export const SHARED_POOL_DRIVERS = new Set(['ceph', 'cephfs', 'linstor', 'truenas', 'lvmcluster']);
const PINNED_TYPES = new Set(['gpu', 'usb', 'unix-char', 'unix-block', 'unix-hotplug', 'pci', 'infiniband']);
const PINNED_NICS = new Set(['physical', 'sriov']);
// Worst first. A service takes the worst outcome of the displaced workloads it depends on.
const SEVERITY = ['needs-restore', 'direct', 'pinned', 'no-capacity', 'unknown', 'relocatable'];
const DOWN = new Set(['needs-restore', 'direct', 'pinned', 'no-capacity']);
const VCPU_WARNING_RATIO = 4;
const fail = (message, statusCode) => { throw Object.assign(new Error(message), { statusCode, expose: true }); };

export function failureOptions(query = {}) {
  const { member, reservePercent = '10', includeInferred } = query;
  // eslint-disable-next-line no-control-regex -- reject control characters in the selected host name
  if (typeof member !== 'string' || !member || member.length > 253 || /[\u0000-\u001f\u007f]/.test(member)) fail('Select a host to simulate.', 400);
  if (typeof reservePercent !== 'string' || !/^\d{1,2}$/.test(reservePercent) || Number(reservePercent) > 50) fail('Memory reserve must be 0–50 percent.', 400);
  if (includeInferred !== undefined && !['true', 'false'].includes(includeInferred)) fail('Select a valid inference option.', 400);
  return { member, reservePercent: Number(reservePercent), includeInferred: includeInferred === 'true' };
}

const pinnedDevices = devices => devices.filter(device => PINNED_TYPES.has(device.type) || (device.type === 'nic' && PINNED_NICS.has(device.nictype)));

export function buildFailureSimulation({ snapshot, member, reservePercent = 10, includeInferred = false, recovery = null, now = Date.now() }) {
  const standalone = snapshot.clusterEnabled === false;
  if (snapshot.clusterEnabled === null) fail('Cluster mode is unknown, so host placement cannot be simulated. Retry when Incus read access is available.', 503);
  const hostName = standalone ? (snapshot.standaloneName || snapshot.server?.name) : member;
  const hostId = standalone ? 'host:standalone' : `host:${encodeURIComponent(member)}`;
  if (standalone && member !== hostName) fail('This standalone server has one host; select it to simulate.', 404);
  if (!standalone && !snapshot.members.some(row => row.name === member)) {
    if (snapshot.sources.members?.status !== 'available') fail('Cluster members could not be loaded; presence is unknown. Retry when Incus read access is available.', 503);
    fail('Host is not a cluster member. Refresh and select it again.', 404);
  }

  const source = key => snapshot.sources[key]?.status;
  const incompleteSources = Object.entries(snapshot.sources).filter(([, row]) => row.status !== 'available').map(([name, row]) => ({ name, status: row.status, label: row.label }));
  const pools = new Map(snapshot.pools.map(pool => [pool.name, pool]));
  const resources = new Map((snapshot.hostResources || []).map(row => [row.name, row]));
  const failedTotal = resources.get(hostName)?.memoryTotal ?? null;
  const uncertainties = [
    'This is a model, not a test. Migration, device compatibility, architecture constraints and application start-up are not exercised.',
    'Incus does not restart workloads automatically when a member fails. "Relocatable" means an operator could move and start the workload once the member is marked offline.',
    'Services and dependencies that are not declared or observed are not included.',
  ];

  // 1. Classify displaced workloads.
  const displaced = snapshot.instances.filter(instance => standalone || instance.location === member);
  const unknownPlacement = standalone ? [] : snapshot.instances.filter(instance => !instance.location).map(instance => instance.name);
  const workloads = displaced.map(instance => {
    const root = instance.storage.find(disk => disk.root);
    const pool = root ? pools.get(root.pool) : null;
    const capacity = instance.capacity || null;
    const pinned = capacity?.devices ? pinnedDevices(capacity.devices) : null;
    const running = instance.status === 'Running';
    let outcome, reason;
    if (standalone) { outcome = 'needs-restore'; reason = 'A standalone server has no other host. Its workloads return only with the host or from backup.'; }
    else if (pool && !SHARED_POOL_DRIVERS.has(pool.driver)) { outcome = 'needs-restore'; reason = `Root disk is on ${pool.name} (${pool.driver}), which is local to the failed host.`; }
    else if (!pinned) { outcome = 'unknown'; reason = 'Device inventory is unavailable.'; }
    else if (pinned.length) { outcome = 'pinned'; reason = `Attached ${[...new Set(pinned.map(device => device.nictype || device.type))].join(', ')} device(s) exist only on the failed host.`; }
    else if (!pool) { outcome = 'unknown'; reason = root ? `Root pool ${root.pool} details are unavailable.` : 'No root disk device was found.'; }
    else { outcome = 'relocatable'; reason = `Root disk is on shared pool ${pool.name} (${pool.driver}).`; }
    let demandBytes = null, unbounded = false;
    if (capacity?.memoryLimit) demandBytes = bytes(capacity.memoryLimit, failedTotal);
    if (demandBytes === null && capacity?.memoryUsed != null) { demandBytes = Math.ceil(capacity.memoryUsed * 1.25); unbounded = true; }
    return { name: instance.name, status: instance.status || 'Unknown', running, outcome, reason, pool: root?.pool || null,
      demandBytes, unbounded, cpuAllocated: capacity?.cpuAllocated ?? null, placement: null };
  });

  // 2. Place running relocatable workloads, largest memory demand first.
  const survivors = standalone ? [] : snapshot.members.filter(row => row.name !== member && String(row.status).toLowerCase() === 'online').map(row => {
    const hw = resources.get(row.name);
    const known = hw?.memoryTotal != null && hw.memoryUsed != null;
    const reserve = known ? hw.memoryTotal * reservePercent / 100 : null;
    const vcpus = snapshot.instances.filter(instance => instance.location === row.name && instance.status === 'Running').reduce((sum, instance) => sum + (instance.capacity?.cpuAllocated ?? 0), 0);
    return { name: row.name, known, memoryTotal: hw?.memoryTotal ?? null, cpuTotal: hw?.cpuTotal ?? null,
      memoryFreeBefore: known ? Math.max(0, hw.memoryTotal - hw.memoryUsed - reserve) : null, free: known ? Math.max(0, hw.memoryTotal - hw.memoryUsed - reserve) : 0, vcpus, placed: [] };
  });
  const candidates = workloads.filter(row => row.outcome === 'relocatable' && row.running);
  for (const row of candidates.filter(row => row.demandBytes === null)) { row.outcome = 'unknown'; row.reason = 'No memory limit or current memory reading; demand is unknown.'; }
  const placeable = candidates.filter(row => row.demandBytes !== null).sort((a, b) => b.demandBytes - a.demandBytes || a.name.localeCompare(b.name));
  for (const row of placeable) {
    const target = survivors.filter(host => host.known && host.free >= row.demandBytes).sort((a, b) => b.free - a.free || a.name.localeCompare(b.name))[0];
    if (!target && survivors.some(host => !host.known)) { row.outcome = 'unknown'; row.reason = 'Does not fit on members with memory readings; others could not be read.'; continue; }
    if (!target) { row.outcome = 'no-capacity'; row.reason = 'No surviving member has enough free memory after the reserve.'; continue; }
    target.free -= row.demandBytes; target.vcpus += row.cpuAllocated ?? 0; target.placed.push(row.name); row.placement = target.name;
  }
  const survivorLoad = survivors.map(host => ({ name: host.name, known: host.known, memoryTotal: host.memoryTotal,
    memoryFreeBefore: host.memoryFreeBefore, memoryFreeAfter: host.known ? host.free : null, placed: host.placed,
    vcpuRatioAfter: host.cpuTotal ? Math.round(host.vcpus / host.cpuTotal * 100) / 100 : null,
    vcpuWarning: host.cpuTotal ? host.vcpus / host.cpuTotal > VCPU_WARNING_RATIO : false }));
  if (survivors.some(host => !host.known)) uncertainties.push('Memory readings are missing for some surviving members; they were not used for placement.');
  if (workloads.some(row => row.unbounded && row.placement)) uncertainties.push('Some workloads have no memory limit. Their demand is estimated as 125% of current use.');
  if (unknownPlacement.length) uncertainties.push(`${unknownPlacement.length} workload(s) have unknown placement and are not included.`);
  if (incompleteSources.length) uncertainties.push('Some sources are incomplete; impact may be understated.');

  // Attach reported recovery information to the workloads that would need it.
  for (const row of workloads.filter(row => row.outcome === 'needs-restore')) {
    const match = recovery?.status === 'available' ? recovery.workloads.find(item => item.name === row.name) : null;
    row.recovery = match ? { latestBackupAt: match.latestBackupAt, lastRunStatus: match.lastRunStatus, remoteStatus: match.remoteStatus, ambiguous: !!match.ambiguous }
      : { latestBackupAt: null, lastRunStatus: 'unknown', remoteStatus: 'unknown', ambiguous: false };
  }

  // 3. Cluster database quorum.
  let quorum = { status: 'not-applicable', databaseMembers: null, surviving: null };
  if (!standalone) {
    const voters = snapshot.members.filter(row => Array.isArray(row.roles) && row.roles.includes('database'));
    if (source('members') !== 'available' || snapshot.members.some(row => !Array.isArray(row.roles)) || !voters.length) quorum = { status: 'unknown', databaseMembers: null, surviving: null };
    else {
      const surviving = voters.filter(row => row.name !== member && String(row.status).toLowerCase() === 'online').length;
      quorum = { status: surviving > voters.length / 2 ? 'kept' : 'lost', databaseMembers: voters.length, surviving };
    }
    if (quorum.status === 'lost') uncertainties.unshift('Cluster database quorum would be lost. Survivors cannot be managed through the cluster API until quorum is restored, so every outcome below waits on that.');
  }

  // 4. Service impact through declared and observed dependencies.
  const graph = buildTopologyGraph(snapshot);
  if (!graph.nodes.some(node => node.id === hostId)) fail('Host is not present in the topology. Refresh and select it again.', 404);
  const relationships = topologyDependencies(graph, hostId, { includeInferred });
  if (relationships.dependents.reduce((sum, item) => sum + item.path.length, 0) > 2000) fail('Failure impact paths are too complex to display. Select a narrower target.', 502);
  const byName = new Map(workloads.map(row => [row.name, row]));
  const services = relationships.dependents.filter(item => item.node.type === 'service').map(item => {
    const via = topologyDependencies(graph, item.id, { includeInferred }).prerequisites
      .filter(prereq => prereq.node.type === 'instance' && byName.has(prereq.node.label)).map(prereq => byName.get(prereq.node.label));
    const outcome = via.length ? SEVERITY.find(level => via.some(row => row.outcome === level)) || 'relocatable' : 'direct';
    return { id: item.id.slice('service:'.length), label: item.node.label, outcome, evidence: item.kind, via: via.map(row => row.name).sort() };
  });
  if (includeInferred) uncertainties.push('Inferred address matches are included; they do not establish application reachability.');

  const count = outcome => workloads.filter(row => row.outcome === outcome).length;
  return {
    schemaVersion: 1, readOnly: true, generatedAt: new Date(now).toISOString(), snapshotAt: snapshot.generatedAt,
    server: snapshot.server, member: hostName, standalone, reservePercent, includeInferred,
    complete: incompleteSources.length === 0 && unknownPlacement.length === 0, incompleteSources, unknownPlacement,
    survivors: survivors.map(host => host.name), quorum,
    summary: { displaced: workloads.filter(row => row.running).length, stopped: workloads.filter(row => !row.running).length,
      relocatable: count('relocatable'), noCapacity: count('no-capacity'), needsRestore: count('needs-restore'), pinned: count('pinned'), unknown: count('unknown'),
      services: { affected: services.length, down: services.filter(row => DOWN.has(row.outcome)).length,
        recoverable: services.filter(row => row.outcome === 'relocatable').length, unknown: services.filter(row => row.outcome === 'unknown').length } },
    workloads: workloads.sort((a, b) => SEVERITY.indexOf(a.outcome) - SEVERITY.indexOf(b.outcome) || a.name.localeCompare(b.name)),
    survivorLoad, services: services.sort((a, b) => SEVERITY.indexOf(a.outcome) - SEVERITY.indexOf(b.outcome) || a.label.localeCompare(b.label)),
    recovery: { status: recovery?.status || 'unavailable', checkedAt: recovery?.checkedAt || null },
    uncertainties: [...new Set(uncertainties)],
  };
}

// N-1 readiness: one simulation per online member from the same snapshot.
export function buildFailureReadiness({ snapshot, reservePercent = 10, recovery = null, now = Date.now() }) {
  if (snapshot.clusterEnabled === null) fail('Cluster mode is unknown, so failure readiness cannot be assessed.', 503);
  const names = snapshot.clusterEnabled === false ? [snapshot.standaloneName || snapshot.server?.name]
    : snapshot.members.filter(row => String(row.status).toLowerCase() === 'online').map(row => row.name).slice(0, 16);
  const members = names.map(name => {
    const result = buildFailureSimulation({ snapshot, member: name, reservePercent, recovery, now });
    return { member: name, quorum: result.quorum.status, complete: result.complete, summary: result.summary };
  });
  const score = row => [row.quorum === 'lost' ? 1 : 0, row.summary.services.down, row.summary.needsRestore + row.summary.pinned + row.summary.noCapacity, row.summary.unknown];
  const worst = [...members].sort((a, b) => { const x = score(a), y = score(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i]; return a.member.localeCompare(b.member); })[0] || null;
  return { schemaVersion: 1, readOnly: true, generatedAt: new Date(now).toISOString(), snapshotAt: snapshot.generatedAt, server: snapshot.server,
    standalone: snapshot.clusterEnabled === false, reservePercent, complete: members.every(row => row.complete), members, worst: worst?.member || null };
}
