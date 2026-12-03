import { createHash } from 'node:crypto';

export const maintenanceServerIdentity = server => createHash('sha256').update(JSON.stringify([server.apiUrl, server.fingerprint])).digest('hex');
export function publicMaintenanceRun(run, server) {
  if (!run) return null;
  const { id, serverId, serverName, username, action, target, workloads, dependents, submittedAt, returnedAt,
    requestOutcome, reviewedAt, validatedAt, verification, notes, snapshotAt, includeInferred, scopeIssues } = run;
  return { schemaVersion:2, id, serverId, serverName, username, action, target, workloads:(workloads||[]).map(({uuid: _uuid,...workload})=>workload), dependents, submittedAt, returnedAt,
    requestOutcome, reviewedAt, validatedAt, verification, notes, snapshotAt, includeInferred, scopeIssues, connectionState:server ? maintenanceServerIdentity(server)===run.serverIdentity?'matches':'changed':'unknown' };
}

// These are state observations, never an application-health or reboot guarantee.
export function compareMaintenanceState(run, snapshot, username) {
  const rows = [], inventory = snapshot.sources.instances?.status === 'available';
  const observation = (name, status, detail, current = null) => ({ name, status, detail,
    state: current?.status || null, location: current?.location || null });
  if (run.action === 'baseline' && run.target.type !== 'instance') {
    const kind={host:'members',pool:'pools',network:'networks'}[run.target.type];
    const standalone=run.target.id==='host:standalone';
    const current=standalone ? {status:null} : snapshot[kind]?.find(n=>n.name===run.target.name);
    const available=standalone?snapshot.sources.server?.status==='available':snapshot.sources[kind]?.status==='available';
    rows.push(observation(run.target.name,!run.target.known||!available||!current?'unknown':run.target.baselineStatus&&current.status!==run.target.baselineStatus?'needs-review':'observed',
      !run.target.known||!available||!current?'Target presence or baseline details cannot be established.':'Resource presence and reported status were compared; resource health and configuration equivalence are unverified.',current));
  }
  if (run.action === 'evacuate') {
    const member = snapshot.members.find(member => member.name === run.target.name);
    rows.push(observation(run.target.name,
      snapshot.sources.members?.status !== 'available' || !member ? 'unknown' : member.status === 'Evacuated' ? 'observed' : 'needs-review',
      snapshot.sources.members?.status !== 'available' || !member ? 'Current member inventory is unavailable or the member was not found.' : member.status === 'Evacuated' ? 'Incus reports the member Evacuated. Application availability and quorum are not established.' : `Member reports ${member.status}; evacuation is not established.`));
  }
  for (const baseline of run.workloads) {
    const current = inventory ? snapshot.instances.find(instance => instance.name === baseline.name) : null;
    if (!inventory || !current) { rows.push(observation(baseline.name, 'unknown', !inventory ? 'Workload inventory could not be loaded.' : 'Workload is missing from the loaded inventory. This is not proof that it stopped or migrated.')); continue; }
    if (run.action === 'baseline' && (!baseline.baselineStatus || !current.status || /^(unknown|unavailable)$/i.test(baseline.baselineStatus) || /^(unknown|unavailable)$/i.test(current.status) || (run.clusterEnabled !== false && !baseline.location) || (snapshot.clusterEnabled !== false && !current.location))) { rows.push(observation(baseline.name,'unknown','Workload state or cluster placement is unreported; baseline equivalence cannot be established.',current)); continue; }
    if (run.action === 'baseline' && (!baseline.uuid || baseline.uuid !== current.uuid)) { rows.push(observation(baseline.name,'unknown','Stable workload identity is missing or changed; this may be a same-name replacement.',current)); continue; }
    if ((baseline.createdAt && baseline.createdAt !== current.createdAt) || (baseline.instanceType && baseline.instanceType !== current.type)) { rows.push(observation(baseline.name, 'unknown', 'Workload creation timestamp or type changed or is unavailable; this may be a replacement. State comparison is unreliable.', current)); continue; }
    if (run.action === 'baseline') rows.push(observation(baseline.name,current.status===baseline.baselineStatus&&(current.location||null)===(baseline.location||null)?'observed':'needs-review',`Baseline ${baseline.baselineStatus || 'Unknown'} on ${baseline.location || 'standalone / unreported'}; current ${current.status || 'Unknown'} on ${current.location || 'standalone / unreported'}. Application health is unverified.`,current));
    else if (run.action === 'stop') rows.push(observation(baseline.name, current.status === 'Stopped' ? 'observed' : 'needs-review', current.status === 'Stopped' ? 'Stopped state observed, as requested. Dependent services may remain unavailable.' : `Expected Stopped; observed ${current.status}.`, current));
    else if (run.action === 'restart') rows.push(observation(baseline.name, current.status === 'Running' ? 'observed' : 'needs-review', current.status === 'Running' ? 'Running state observed. This does not prove a new boot or application recovery.' : `Expected Running; observed ${current.status}.`, current));
    else if (baseline.baselineStatus === 'Stopped' && current.status === 'Stopped') rows.push(observation(baseline.name, 'observed', 'Previously stopped workload remains stopped.', current));
    else if (current.status === 'Running' && current.location && current.location !== run.target.name) rows.push(observation(baseline.name, 'observed', 'Running on another reported member. Service reachability is unverified.', current));
    else rows.push(observation(baseline.name, current.location ? 'needs-review' : 'unknown', current.status === 'Stopped' ? 'Workload is stopped after evacuation. Review the planned service interruption and recovery steps.' : 'Workload relocation and its intended state are not established.', current));
  }
  return { checkedAt: new Date().toISOString(), checkedBy: username, snapshotAt: snapshot.generatedAt,
    summary: rows.length && rows.every(row => row.status === 'observed') && (run.action !== 'baseline' || (!(run.scopeIssues || []).length && Object.values(snapshot.sources).every(s=>s.status==='available'))) ? 'expected-state-observed' : 'review-required', rows,
    sourceIssues: Object.values(snapshot.sources).filter(source => source.status !== 'available').map(source => source.message || `${source.label} is incomplete.`),
    identityLimit: run.action==='baseline' && run.workloads.length && run.workloads.every(w=>w.uuid) ? 'Workload UUIDs were compared; UUID mismatches or missing current identities remain unknown.' : run.action==='baseline' ? 'Stable workload UUIDs were not captured for every workload; those observations remain unknown.' : run.workloads.some(workload => !workload.createdAt) ? 'Creation identity was not captured for every workload; observations based on name/type cannot prove workload continuity.' : 'Creation timestamps and types were compared where workloads were found.',
    services: 'Application URLs, guest consoles, failover and end-to-end service recovery were not tested. Human confirmation remains separate.' };
}
