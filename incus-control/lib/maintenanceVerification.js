import { createHash } from 'node:crypto';

export const maintenanceServerIdentity = server => createHash('sha256').update(JSON.stringify([server.apiUrl, server.fingerprint])).digest('hex');
export function publicMaintenanceRun(run) {
  if (!run) return null;
  const { id, serverId, serverName, username, action, target, workloads, dependents, submittedAt, returnedAt,
    requestOutcome, reviewedAt, validatedAt, verification, notes } = run;
  return { id, serverId, serverName, username, action, target, workloads, dependents, submittedAt, returnedAt,
    requestOutcome, reviewedAt, validatedAt, verification, notes };
}

// These are state observations, never an application-health or reboot guarantee.
export function compareMaintenanceState(run, snapshot, username) {
  const rows = [], inventory = snapshot.sources.instances?.status === 'available';
  const observation = (name, status, detail, current = null) => ({ name, status, detail,
    state: current?.status || null, location: current?.location || null });
  if (run.action === 'evacuate') {
    const member = snapshot.members.find(member => member.name === run.target.name);
    rows.push(observation(run.target.name,
      snapshot.sources.members?.status !== 'available' || !member ? 'unknown' : member.status === 'Evacuated' ? 'observed' : 'needs-review',
      snapshot.sources.members?.status !== 'available' || !member ? 'Current member inventory is unavailable or the member was not found.' : member.status === 'Evacuated' ? 'Incus reports the member Evacuated. Application availability and quorum are not established.' : `Member reports ${member.status}; evacuation is not established.`));
  }
  for (const baseline of run.workloads) {
    const current = inventory ? snapshot.instances.find(instance => instance.name === baseline.name) : null;
    if (!inventory || !current) { rows.push(observation(baseline.name, 'unknown', !inventory ? 'Workload inventory could not be loaded.' : 'Workload is missing from the loaded inventory. This is not proof that it stopped or migrated.')); continue; }
    if ((baseline.createdAt && baseline.createdAt !== current.createdAt) || (baseline.instanceType && baseline.instanceType !== current.type)) { rows.push(observation(baseline.name, 'unknown', 'Workload creation timestamp or type changed or is unavailable; this may be a replacement. State comparison is unreliable.', current)); continue; }
    if (run.action === 'stop') rows.push(observation(baseline.name, current.status === 'Stopped' ? 'observed' : 'needs-review', current.status === 'Stopped' ? 'Stopped state observed, as requested. Dependent services may remain unavailable.' : `Expected Stopped; observed ${current.status}.`, current));
    else if (run.action === 'restart') rows.push(observation(baseline.name, current.status === 'Running' ? 'observed' : 'needs-review', current.status === 'Running' ? 'Running state observed. This does not prove a new boot or application recovery.' : `Expected Running; observed ${current.status}.`, current));
    else if (baseline.baselineStatus === 'Stopped' && current.status === 'Stopped') rows.push(observation(baseline.name, 'observed', 'Previously stopped workload remains stopped.', current));
    else if (current.status === 'Running' && current.location && current.location !== run.target.name) rows.push(observation(baseline.name, 'observed', 'Running on another reported member. Service reachability is unverified.', current));
    else rows.push(observation(baseline.name, current.location ? 'needs-review' : 'unknown', current.status === 'Stopped' ? 'Workload is stopped after evacuation. Review the planned service interruption and recovery steps.' : 'Workload relocation and its intended state are not established.', current));
  }
  return { checkedAt: new Date().toISOString(), checkedBy: username, snapshotAt: snapshot.generatedAt,
    summary: rows.length && rows.every(row => row.status === 'observed') ? 'expected-state-observed' : 'review-required', rows,
    sourceIssues: Object.values(snapshot.sources).filter(source => source.status !== 'available').map(source => source.message || `${source.label} is incomplete.`),
    identityLimit: run.workloads.some(workload => !workload.createdAt) ? 'Creation identity was not captured for every workload; observations based on name/type cannot prove workload continuity.' : 'Creation timestamps and types were compared where workloads were found.',
    services: 'Application URLs, guest consoles, failover and end-to-end service recovery were not tested. Human confirmation remains separate.' };
}
