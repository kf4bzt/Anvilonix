import { buildTopologyGraph, topologyDependencies } from '../shared/topologyGraph.js';
import { matchSourceForServer } from './anvilonixStatus.js';

const iso = value => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
};

// Project only recovery metadata for this environment and these workloads. The
// integration's raw sources, targets, archive paths, errors and tokens stay here.
export async function collectMaintenanceRecovery({ server, names, readStatus, timeoutMs = 8000 }) {
  let timer;
  try {
    const status = await Promise.race([Promise.resolve().then(readStatus), new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    })]);
    if (!Array.isArray(status?.sources) || !Array.isArray(status?.resources)) throw new Error('unavailable');
    const source = matchSourceForServer(status.sources, server);
    if (!source) return { status: 'unmatched', checkedAt: new Date().toISOString(), workloads: [] };
    return { status: 'available', checkedAt: new Date().toISOString(), workloads: names.map(name => {
      const rows = status.resources.filter(row => row?.sourceId === source.id && row.instance === name);
      if (rows.length > 1) return { name, ambiguous: true, latestBackupAt: null, lastRunStatus: 'unknown', remoteStatus: 'unknown' };
      const row = rows[0];
      return { name, latestBackupAt: iso(row?.latestBackup?.createdAt),
        lastRunStatus: ['success', 'failed', 'running', 'cancelled'].includes(row?.lastRun?.status) ? row.lastRun.status : 'unknown',
        remoteStatus: ['success', 'failed'].includes(row?.lastRun?.remoteStatus) ? row.lastRun.remoteStatus : 'unknown' };
    }) };
  } catch { return { status: 'unavailable', checkedAt: new Date().toISOString(), workloads: [] }; }
  finally { clearTimeout(timer); }
}

export function buildMaintenancePlan({ snapshot, nodeId, recovery, includeInferred = false, now = Date.now() }) {
  const graph = buildTopologyGraph(snapshot), target = graph.nodes.find(node => node.id === nodeId && node.type !== 'unresolved');
  if (!target && ((nodeId.startsWith('inst:') && snapshot.sources.instances?.status !== 'available')
    || (nodeId.startsWith('host:') && (snapshot.clusterEnabled === null || (snapshot.clusterEnabled === true && snapshot.sources.members?.status !== 'available'))))) {
    const error = new Error('Resource inventory could not be loaded; presence is unknown. Retry when Incus read access is available.'); error.statusCode = 503; error.expose = true; throw error;
  }
  if (!target) { const error = new Error('Resource is no longer present. Refresh the map and select it again.'); error.statusCode = 404; error.expose = true; throw error; }
  if (!['host', 'instance', 'network', 'pool'].includes(target.type)) { const error = new Error('Maintenance previews support hosts, workloads, networks and storage pools.'); error.statusCode = 400; error.expose = true; throw error; }
  const relationships = topologyDependencies(graph, nodeId, { includeInferred });
  const project = node => ({ id: node.id, name: node.label, type: node.type, known: node.known,
    ...(node.type === 'instance' ? { baselineStatus: node.data.status, location: node.data.location || null } : {}) });
  const impacted = relationships.dependents.map(item => ({ ...project(item.node), evidence: item.kind, steps: item.depth,
    path: item.path.map(edge => ({ from: graph.nodes.find(node => node.id === edge.source)?.label,
      to: graph.nodes.find(node => node.id === edge.target)?.label, relationship: edge.label, evidence: edge.kind })) }));
  const workloads = [target, ...relationships.dependents.map(item => item.node)].filter(node => node.type === 'instance');
  const unresolved = [target, ...relationships.prerequisites.map(item => item.node), ...relationships.dependents.map(item => item.node)].filter(node => !node.known);
  const issues = Object.values(snapshot.sources).filter(source => source.status !== 'available');
  const uncertainties = [
    'Dependency reachability does not predict an outage. Application health, redundancy, failover and cluster quorum have not been verified.',
    'Administrator-declared relationships reflect saved configuration. Confirm that service routes still match those declarations.',
    'Unmapped external services and cross-environment dependencies are outside this preview.',
    'Backup metadata does not prove restore success. Incus snapshots and backups outside the matched Anvilonix inventory are not checked.',
    'Migration feasibility, destination capacity, device compatibility and shared storage availability have not been assessed.',
  ];
  for (const issue of issues) uncertainties.push(issue.message || `${issue.label} is incomplete.`);
  uncertainties.push(...graph.warnings);
  if (unresolved.length) uncertainties.push(`${unresolved.length} related resource(s) have unconfirmed live details: ${unresolved.map(node => node.label).join(', ')}.`);
  if (includeInferred) uncertainties.push('IP-inferred paths are included. Address matches do not establish application reachability.');
  if (!target.known) uncertainties.push('The selected host is a placement reference; its live member details were not loaded.');
  const unknownPlacement = snapshot.instances.filter(instance => snapshot.clusterEnabled !== false && !instance.location);
  if (target.type === 'host' && unknownPlacement.length) uncertainties.push(`${unknownPlacement.length} workload(s) have unknown host placement and cannot be included reliably in this host impact preview.`);
  const sourceAvailable = key => snapshot.sources[key]?.status === 'available';
  const checks = [{ id: 'incus-read', label: 'Incus read access', status: sourceAvailable('server') && sourceAvailable('instances') ? 'passed' : 'unknown',
    detail: 'Checks whether host identity and workload inventory loaded. Browser WebSockets, guest execution and interactive consoles are not tested.' },
  { id: 'coverage', label: 'Dependency coverage', status: issues.length || unresolved.length || (target.type === 'host' && unknownPlacement.length) ? 'warning' : 'info',
    detail: issues.length ? 'Some sources are incomplete; impact may be understated.' : 'Loaded relationships are available. External and undeclared dependencies may still be missing.' },
  { id: 'console', label: 'Console and alternate access', status: 'unknown', detail: 'Run Connection Doctor separately and confirm an independent way to reach the host if this dashboard or its gateway goes down.' }];
  if (snapshot.clusterEnabled === true) {
    const hostName = target.type === 'host' ? target.label : target.data.location;
    const alternatives = hostName ? snapshot.members.filter(member => member.name !== hostName && member.status?.toLowerCase() === 'online').map(member => member.name) : [];
    checks.push({ id: 'members', label: 'Alternative cluster members', status: !sourceAvailable('members') || !hostName ? 'unknown' : alternatives.length ? 'info' : 'warning',
      detail: !sourceAvailable('members') || !hostName ? 'Member inventory or target placement is unknown.' : alternatives.length ? `${alternatives.length} other member(s) report Online: ${alternatives.join(', ')}. This does not establish migration or failover readiness.` : 'No other member reports Online. Plan for downtime; evacuation availability is not established.' });
  } else checks.push({ id: 'members', label: 'Host continuity', status: snapshot.clusterEnabled === false ? (target.type === 'host' ? 'warning' : 'info') : 'unknown',
    detail: snapshot.clusterEnabled === false ? 'Standalone Incus server. There is no cluster destination for evacuation; taking the host down affects its workloads.' : 'Cluster mode is unknown; continuity cannot be assessed.' });
  if (target.type === 'host' && target.data.status && target.data.status !== 'Online' && nodeId !== 'host:standalone') checks.push({ id: 'target-state', label: 'Selected host state', status: 'warning', detail: `Reported member status: ${target.data.status}. Investigate before scheduling maintenance.` });
  if (target.type === 'instance') checks.push({ id: 'target-state', label: 'Workload baseline', status: target.data.status === 'Running' ? 'info' : 'warning', detail: `Reported state: ${target.data.status || 'Unknown'}. Record and restore the intended baseline; do not assume a stopped workload should be started.` });
  const recoveryRows = workloads.map(node => {
    const row = recovery?.workloads?.find(item => item.name === node.label);
    let state = 'unknown', detail = 'Recovery inventory is unavailable or is not matched to this Incus environment.';
    if (recovery?.status === 'available') {
      if (!row?.latestBackupAt || row.ambiguous) { state = row?.ambiguous ? 'unknown' : 'missing'; detail = row?.ambiguous ? 'Multiple matching recovery records; review in Anvilonix.' : 'No dated archive is reported in the matched inventory.'; }
      else {
        const age = now - Date.parse(row.latestBackupAt);
        state = age < -300000 ? 'unknown' : row.lastRunStatus === 'failed' || row.remoteStatus === 'failed' ? 'warning' : age > 24 * 60 * 60 * 1000 ? 'aging' : 'reported';
        detail = state === 'unknown' ? 'Archive timestamp is in the future; check clocks.' : state === 'warning' ? 'An archive is reported, but the latest backup or remote-copy run reported failure.' : state === 'aging' ? 'Reported archive is older than the 24-hour planning reference. Check your required recovery point.' : 'Dated archive reported within the 24-hour planning reference. Restore success and your required recovery point remain unverified.';
      }
    }
    return { name: node.label, state, latestBackupAt: row?.latestBackupAt || null, detail };
  });
  checks.push({ id: 'recovery', label: 'Reported recovery information', status: !workloads.length ? 'unknown' : recoveryRows.every(row => row.state === 'reported') ? 'info' : 'warning',
    detail: !workloads.length ? 'No workloads were discovered for this target; this does not establish that recovery is unnecessary.' : `${recoveryRows.filter(row => row.state === 'reported').length} of ${workloads.length} workload(s) have a dated archive within the 24-hour planning reference. Restore success is not verified.` });
  const checklist = [
    { phase: 'Prepare', items: ['Review potential dependents and identify missing service or gateway relationships.', 'Agree on the maintenance window and notify affected service owners.', 'Record workload states, host placement, configuration and the intended maintenance action.', 'Review backup age against your recovery objective and verify a usable restore procedure.', 'Verify independent host access and run Connection Doctor for needed consoles.', 'If moving workloads, separately verify destination capacity, devices, storage, migration compatibility and cluster quorum.'] },
    { phase: 'Perform', items: ['Recheck this preview immediately before starting; do not rely on an older snapshot.', 'Use the existing management controls separately to perform the agreed action during the maintenance window.', 'If observations differ from this plan, pause and reassess before continuing.'] },
    { phase: 'Verify and recover', items: ['Confirm the host and intended workloads returned to their recorded baseline.', 'Test application URLs, network paths and dependent services from a client.', 'Check consoles, alerts and backup scheduling after maintenance.', 'If recovery is needed, follow the verified restore procedure and confirm service health.', 'Notify service owners of the outcome and record any dependency gaps discovered.'] },
  ];
  return { schemaVersion: 1, readOnly: true, generatedAt: new Date(now).toISOString(), snapshotAt: snapshot.generatedAt,
    server: snapshot.server, target: project(target), intendedAction: `Temporarily take ${target.label} out of service for maintenance.`,
    includeInferred, summary: 'Review required — this preview is not authorization or a guarantee that maintenance is safe.',
    loadedInventoryComplete: issues.length === 0 && unresolved.length === 0 && !(target.type === 'host' && unknownPlacement.length),
    dependents: impacted, workloads: workloads.map(project), checks, uncertainties: [...new Set(uncertainties)],
    recovery: { status: recovery?.status || 'unavailable', checkedAt: recovery?.checkedAt || null, referenceHours: 24, workloads: recoveryRows }, checklist };
}
