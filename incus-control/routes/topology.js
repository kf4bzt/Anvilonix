import {baselineInput,recordMaintenanceBaseline} from '../lib/maintenanceBaselines.js';
import { collectTopologyAlerts } from '../lib/topologyAlerts.js';
import { compareMaintenanceState, maintenanceServerIdentity, publicMaintenanceRun } from '../lib/maintenanceVerification.js';
import { buildMaintenancePlan, collectMaintenanceRecovery } from '../lib/maintenancePlan.js';
import { buildFailureReadiness, buildFailureSimulation, failureOptions } from '../lib/failureSimulation.js';
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { buildTopologySnapshot } from '../lib/topologySnapshot.js';
import { validateTopologyService } from '../lib/topologyDeclarations.js';

export function topologyRoutes({ getServerStore, clientFactory, getLoadBalancerStore, declarations, maintenanceActions, operationalStore, getAlertStore, readRecoveryStatus = async () => null }) {
  const router = Router();
  const admin = requireRole('admin');
  const serverFor = async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) res.status(404).json({ error: 'unknown server' });
    return server;
  };
  router.get('/api/servers/:serverId/topology', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const server = await serverFor(req, res); if (!server) return;
    res.json(await buildTopologySnapshot({ server, clientFactory, declarations,
      loadBalancers: () => getLoadBalancerStore().list() }));
  }));
  router.get('/api/servers/:serverId/topology/alert-context', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store'); if (!await serverFor(req, res)) return;
    res.json(await collectTopologyAlerts(getAlertStore(), req.params.serverId));
  }));
  router.get('/api/servers/:serverId/topology/maintenance-plan', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { nodeId, includeInferred } = req.query;
    if (typeof nodeId !== 'string' || nodeId.length > 1024 || !['host:', 'inst:'].some(prefix => nodeId.startsWith(prefix))
      || (includeInferred !== undefined && !['true', 'false'].includes(includeInferred))) return res.status(400).json({ error: 'Select a host or workload and a valid inference option.' });
    const server = await serverFor(req, res); if (!server) return;
    const snapshot = await buildTopologySnapshot({ server, clientFactory, declarations, loadBalancers: () => getLoadBalancerStore().list() });
    const options = { snapshot, nodeId, includeInferred: includeInferred === 'true' };
    const preview = buildMaintenancePlan(options);
    const recovery = await collectMaintenanceRecovery({ server, names: preview.workloads.map(workload => workload.name), readStatus: readRecoveryStatus });
    res.json(buildMaintenancePlan({ ...options, recovery }));
  }));
  // Read-only host failure model: one fresh inventory read with capacity, plus reported recovery metadata.
  const failureInputs = async (server) => {
    const snapshot = await buildTopologySnapshot({ server, clientFactory, declarations, includeCapacity: true, loadBalancers: () => getLoadBalancerStore().list() });
    const recovery = await collectMaintenanceRecovery({ server, names: snapshot.instances.map(instance => instance.name), readStatus: readRecoveryStatus });
    return { snapshot, recovery };
  };
  router.get('/api/servers/:serverId/topology/failure-simulation', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const options = failureOptions(req.query);
    const server = await serverFor(req, res); if (!server) return;
    res.json(buildFailureSimulation({ ...await failureInputs(server), ...options }));
  }));
  router.get('/api/servers/:serverId/topology/failure-readiness', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { reservePercent } = failureOptions({ member: 'all', reservePercent: req.query.reservePercent });
    const server = await serverFor(req, res); if (!server) return;
    res.json(buildFailureReadiness({ ...await failureInputs(server), reservePercent }));
  }));
  router.get('/api/servers/:serverId/topology/maintenance-action-review', requireRole('operator'), asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await maintenanceActions.issue({ username: req.session.username, role: req.session.role,
      serverId: req.params.serverId, nodeId: req.query.nodeId, action: req.query.action }));
  }));
  const runFor = async (req, res) => {
    const run = await operationalStore.getMaintenanceRun(req.params.serverId, req.params.runId);
    if (!run) res.status(404).json({ error: 'unknown maintenance run' });
    return run;
  };
  router.post('/api/servers/:serverId/topology/maintenance-runs', admin, asyncHandler(async(req,res)=>{
    res.set('Cache-Control','no-store');const input=baselineInput(req.body),server=await serverFor(req,res);if(!server)return;
    const snapshot=await buildTopologySnapshot({server,clientFactory,declarations,includeIdentity:true,loadBalancers:()=>getLoadBalancerStore().list()});
    const run=await recordMaintenanceBaseline({snapshot,server,username:req.session.username,input,store:operationalStore});
    res.status(201).json(publicMaintenanceRun(run,server));
  }));
  router.get('/api/servers/:serverId/topology/maintenance-runs', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store'); const server=await serverFor(req,res);if(!server)return;
    const runs = await operationalStore.listMaintenanceRuns(req.params.serverId);
    res.json(runs.map(run=>{const view=publicMaintenanceRun(run,server);if(req.query.summary!=='1')return view;const {id,serverId,serverName,username,action,target,submittedAt,requestOutcome,connectionState}=view;return{schemaVersion:2,id,serverId,serverName,username,action,target,submittedAt,requestOutcome,connectionState,verification:view.verification?{summary:view.verification.summary,checkedAt:view.verification.checkedAt}:null};}));
  }));
  router.get('/api/servers/:serverId/topology/maintenance-runs/:runId', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');const server=await serverFor(req,res);if(!server)return;
    const run = await runFor(req, res); if (!run) return; res.json(publicMaintenanceRun(run,server));
  }));
  router.post('/api/servers/:serverId/topology/maintenance-runs/:runId/verify', requireRole('operator'), asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store'); const server = await serverFor(req, res); if (!server) return;
    const run = await runFor(req, res); if (!run) return;
    if (maintenanceServerIdentity(server) !== run.serverIdentity) return res.status(409).json({ error: 'The registered Incus endpoint or certificate changed. This run cannot be compared reliably.' });
    const expectedVerificationAt=req.body?.expectedVerificationAt;
    if(expectedVerificationAt!==undefined&&!(expectedVerificationAt===null||typeof expectedVerificationAt==='string'&&expectedVerificationAt.length<=100))return res.status(400).json({error:'Supply the prior verification timestamp.'});
    const snapshot = await buildTopologySnapshot({ server, clientFactory, declarations, includeIdentity:true, loadBalancers: () => getLoadBalancerStore().list() });
    const verification = compareMaintenanceState(run, snapshot, req.session.username);
    res.json(publicMaintenanceRun(await operationalStore.updateMaintenanceRun(server.id, run.id, { verification },expectedVerificationAt===undefined?{}:{expectedVerificationAt}),server));
  }));
  router.put('/api/servers/:serverId/topology/maintenance-runs/:runId/notes', requireRole('operator'), asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');const server=await serverFor(req,res);if(!server)return;
    const prior=await runFor(req,res);if(!prior)return;
    const { checks, note, expectedUpdatedAt, preparation } = req.body || {};
    if (!checks || ['applications', 'console', 'owners'].some(key => typeof checks[key] !== 'boolean') || typeof note !== 'string' || note.length > 500
      || !(expectedUpdatedAt === null || (typeof expectedUpdatedAt === 'string' && expectedUpdatedAt.length <= 100))) return res.status(400).json({ error: 'Supply the three manual checks, notes up to 500 characters, and the prior notes timestamp.' });
    if(preparation!==undefined&&(!preparation||['window','recovery','access'].some(k=>typeof preparation[k]!=='boolean')))return res.status(400).json({error:'Supply the three preparation checks.'});
    const notes = { ...(preparation?{preparation:Object.fromEntries(['window','recovery','access'].map(k=>[k,preparation[k]]))}:prior.notes?.preparation?{preparation:prior.notes.preparation}:{}),checks: { applications: checks.applications, console: checks.console, owners: checks.owners }, note: note.trim(),
      updatedBy: req.session.username, updatedAt: new Date().toISOString() };
    res.json(publicMaintenanceRun(await operationalStore.updateMaintenanceRun(req.params.serverId, req.params.runId, { notes }, { expectedNotesAt: expectedUpdatedAt }),server));
  }));
  router.get('/api/servers/:serverId/topology/services', admin, asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store'); if (!await serverFor(req, res)) return;
    res.json(await declarations.view(req.params.serverId));
  }));
  const expectedRevision = req => {
    const value = req.body?.expectedRevision;
    if (value !== undefined && (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))) throw Object.assign(new Error('Supply a valid declaration revision.'), { statusCode: 400, expose: true });
    return value;
  };
  const save = asyncHandler(async (req, res) => {
    const server = await serverFor(req, res); if (!server) return;
    const parsed = validateTopologyService(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    if (req.params.id && parsed.value.dependsOn.includes(`service:${req.params.id}`)) return res.status(400).json({ error: 'a service cannot depend on itself' });
    const service = await declarations.save(server.id, parsed.value, req.params.id, expectedRevision(req));
    if (!service) return res.status(404).json({ error: 'unknown service declaration' });
    res.status(req.params.id ? 200 : 201).json(service);
  });
  router.post('/api/servers/:serverId/topology/services', admin, save);
  router.put('/api/servers/:serverId/topology/services/:id', admin, save);
  router.delete('/api/servers/:serverId/topology/services/:id', admin, asyncHandler(async (req, res) => {
    const server = await serverFor(req, res); if (!server) return;
    if (!await declarations.remove(server.id, req.params.id, expectedRevision(req))) return res.status(404).json({ error: 'unknown service declaration' });
    res.json({ ok: true });
  }));
  return router;
}
