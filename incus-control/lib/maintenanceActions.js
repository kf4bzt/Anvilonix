import { maintenanceServerIdentity } from './maintenanceVerification.js';
import { createHash } from 'node:crypto';
import { createTicketStore } from './wsTickets.js';
import { buildTopologySnapshot } from './topologySnapshot.js';
import { buildMaintenancePlan, collectMaintenanceRecovery } from './maintenancePlan.js';

const fail = (statusCode, message) => { const error = new Error(message); error.statusCode = statusCode; error.expose = true; throw error; };
const allowed = (nodeId, action) => typeof nodeId === 'string' && nodeId.length <= 1024 &&
  ((nodeId.startsWith('inst:') && ['stop', 'restart'].includes(action)) || (nodeId.startsWith('host:') && action === 'evacuate'));

export function maintenanceReviewSignature(snapshot, plan, server) {
  // Collection times, metrics and backup timestamps must not invalidate a review
  // merely because they advanced. Placement, state, relationships and source
  // coverage do matter, including changes to the registered physical endpoint.
  return createHash('sha256').update(JSON.stringify({
    endpoint: [server.apiUrl, server.fingerprint], target: plan.target,
    workloads: [...plan.workloads].sort((a, b) => a.id.localeCompare(b.id)),
    dependents: [...plan.dependents].sort((a, b) => a.id.localeCompare(b.id)),
    sources: Object.entries(snapshot.sources).map(([key, value]) => [key, value.status]).sort(),
    networks: [...snapshot.networks].sort((a, b) => a.name.localeCompare(b.name)), pools: [...snapshot.pools].sort((a, b) => a.name.localeCompare(b.name)),
    clusterEnabled: snapshot.clusterEnabled, members: [...snapshot.members].sort((a, b) => a.name.localeCompare(b.name)),
    unknownPlacement: snapshot.instances.filter(i => snapshot.clusterEnabled !== false && !i.location).map(i => i.name).sort(),
    devices: snapshot.instances.filter(i => plan.workloads.some(w => w.name === i.name)).map(i => ({ name: i.name, createdAt: i.createdAt, type: i.type, nics: i.nics, storage: i.storage })).sort((a, b) => a.name.localeCompare(b.name)),
  })).digest('hex');
}

export function createMaintenanceActions({ getServerStore, clientFactory, getLoadBalancerStore, declarations, readRecoveryStatus = async () => null, operationalStore, ttlMs = 300000 }) {
  const tickets = createTicketStore({ ttlMs });
  async function collect(serverId, nodeId) {
    const server = await getServerStore().get(serverId);
    if (!server) fail(404, 'unknown server');
    const snapshot = await buildTopologySnapshot({ server, clientFactory, declarations, loadBalancers: () => getLoadBalancerStore().list() });
    const plan = buildMaintenancePlan({ snapshot, nodeId });
    if (snapshot.sources.instances?.status !== 'available' || snapshot.sources.server?.status !== 'available') fail(409, 'Current Incus read access is required before reviewing this action.');
    if (plan.target.type === 'instance' && plan.target.baselineStatus !== 'Running') fail(409, 'Stop and restart reviews require a currently running workload. Refresh its state first.');
    if (plan.target.type === 'host' && (snapshot.clusterEnabled !== true || snapshot.sources.members?.status !== 'available' || !plan.target.known || !snapshot.members.some(member => member.name === plan.target.name && member.status === 'Online'))) fail(409, 'Evacuation review requires a known online cluster member and current member inventory.');
    const lastMember = plan.target.type === 'host' && !snapshot.members.some(member => member.name !== plan.target.name && member.status === 'Online');
    return { server, snapshot, plan, lastMember, signature: maintenanceReviewSignature(snapshot, plan, server) };
  }
  async function validateReview({ token, username, serverId, nodeId, action, confirmMember, force }) {
      const ticket = typeof token === 'string' ? tickets.peek(token) : null;
      if (!ticket || ticket.username !== username || ticket.serverId !== serverId || ticket.nodeId !== nodeId || ticket.action !== action) fail(409, 'This maintenance review is expired, already used, or does not match the action. Review again.');
      tickets.consume(token); // Single attempt, including failed validation or upstream failure.
      if (force) fail(400, 'Reviewed maintenance actions do not permit forced shutdown.');
      const current = await collect(serverId, nodeId);
      if (current.signature !== ticket.signature) fail(409, 'Relevant conditions changed since the impact review. Review again before continuing.');
      if (current.lastMember && confirmMember !== current.plan.target.name) fail(409, 'Last-member evacuation requires explicit member-name confirmation.');
      return { ...current, reviewedAt: ticket.reviewedAt };
  }
  return {
    async issue({ username, role, serverId, nodeId, action }) {
      if (!allowed(nodeId, action)) fail(400, 'Review supports workload stop/restart and cluster member evacuation only.');
      if (!['admin', 'operator'].includes(role) || (action === 'evacuate' && role !== 'admin')) fail(403, 'insufficient role');
      const result = await collect(serverId, nodeId);
      const recovery = await collectMaintenanceRecovery({ server: result.server, names: result.plan.workloads.map(item => item.name), readStatus: readRecoveryStatus });
      const plan = buildMaintenancePlan({ snapshot: result.snapshot, nodeId, recovery });
      return { plan, action, lastMember: result.lastMember, expiresAt: new Date(Date.now() + ttlMs).toISOString(),
        reviewToken: tickets.issue({ username, serverId, nodeId, action, signature: result.signature, reviewedAt: plan.snapshotAt }) };
    },
    async validate(options) { return (await validateReview(options)).server; },
    async execute(options, submit) {
      const current = await validateReview(options);
      let run;
      try {
        run = await operationalStore.startMaintenanceRun({ serverId: options.serverId, serverName: current.plan.server.name,
          serverIdentity: maintenanceServerIdentity(current.server), username: options.username, action: options.action,
          target: current.plan.target, workloads: current.plan.workloads.map(workload => { const instance = current.snapshot.instances.find(item => item.name === workload.name); return { ...workload, createdAt: instance?.createdAt || null, instanceType: instance?.type || null }; }), dependents: current.plan.dependents,
          reviewedAt: current.reviewedAt, validatedAt: current.plan.snapshotAt });
      } catch { fail(503, 'Maintenance history could not be recorded. No action was submitted; start a fresh review.'); }
      let result;
      try { result = await submit(current.server); }
      catch (original) {
        await operationalStore.updateMaintenanceRun(options.serverId, run.id, { requestOutcome: 'unknown', returnedAt: new Date().toISOString() }).catch(() => {});
        const error = original instanceof Error ? original : new Error('The maintenance request outcome is unknown.');
        error.maintenanceRunId = run.id; throw error;
      }
      try { if (!await operationalStore.updateMaintenanceRun(options.serverId, run.id, { requestOutcome: 'returned', returnedAt: new Date().toISOString() })) throw new Error('Record no longer retained'); }
      catch {
        const error = new Error('The request returned, but history could not be finalized. Check its state before retrying.');
        error.statusCode = 502; error.expose = true; error.actionPartial = true; error.maintenanceRunId = run.id; throw error;
      }
      return { result, maintenanceRunId: run.id, requestOutcome: 'returned' };
    },
  };
}
