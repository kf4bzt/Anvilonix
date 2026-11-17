import { createCheckpoint, applyCheckpointAction } from '../lib/checkpoints.js';
import { isValidInstanceName } from '../lib/validate.js';
import { snapshotExpiryOptions, snapshotExpiryPreview, applySnapshotExpiry } from '../lib/snapshotExpiry.js';
import { snapshotPolicyOptions, snapshotPolicyPreview, applySnapshotPolicy } from '../lib/snapshotPolicy.js';
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeSnapshot, scheduleFromConfig, buildScheduleConfig, isValidSnapshotName } from '../lib/snapshot.js';

export function snapshotRoutes({ getServerStore, getRecoveryMetadataStore, clientFactory, invalidateDashboard = () => {} }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/instances/:name/snapshots', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [snaps, inst] = await Promise.all([c.listSnapshots(req.params.name), c.getInstance(req.params.name)]);
    const metadata = getRecoveryMetadataStore ? await getRecoveryMetadataStore().list(req.params.serverId, req.params.name) : {};
    res.json({
      snapshots: (Array.isArray(snaps) ? snaps : []).map(normalizeSnapshot).map((snapshot) => {
        const recoveryMetadata = metadata[snapshot.name];
        return recoveryMetadata ? { ...snapshot, metadata: recoveryMetadata } : snapshot;
      }),
      schedule: scheduleFromConfig(inst && inst.config),
    });
  }));

  router.post('/api/servers/:serverId/instances/:name/snapshots', operator, asyncHandler(async (req, res) => {
    const snap = (req.body && req.body.name) || '';
    if (!isValidSnapshotName(snap)) return res.status(400).json({ error: 'invalid snapshot name' });
    const c = await clientFor(req, res); if (!c) return;
    await c.createSnapshot(req.params.name, snap, false);
    if (getRecoveryMetadataStore) await getRecoveryMetadataStore().set(req.params.serverId, req.params.name, snap, req.body || {});
    invalidateDashboard(req.params.serverId);
    res.status(201).json({ ok: true, name: snap });
  }));

  router.delete('/api/servers/:serverId/instances/:name/snapshots/:snap', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const result = await c.deleteSnapshot(req.params.name, req.params.snap);
    if (getRecoveryMetadataStore) await getRecoveryMetadataStore().remove(req.params.serverId, req.params.name, req.params.snap);
    invalidateDashboard(req.params.serverId);
    res.json(result);
  }));


  router.put('/api/servers/:serverId/instances/:name/snapshots/:snap/metadata', operator, asyncHandler(async (req, res) => {
    if (!getRecoveryMetadataStore) return res.status(501).json({ error: 'recovery metadata is unavailable' });
    const metadata = await getRecoveryMetadataStore().set(req.params.serverId, req.params.name, req.params.snap, req.body || {});
    res.json({ ok: true, metadata });
  }));

  router.post('/api/servers/:serverId/instances/:name/snapshots/:snap/restore', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const result = await c.restoreSnapshot(req.params.name, req.params.snap);
    invalidateDashboard(req.params.serverId);
    res.json(result);
  }));

  router.put('/api/servers/:serverId/instances/:name/snapshot-schedule', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    await c.patchInstance(req.params.name, { config: buildScheduleConfig(req.body || {}) });
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true });
  }));

  const admin = requireRole('admin'), snapshotWrites = new Set();
  function reviewedWrite(apply) {
    return asyncHandler(async(req,res)=>{
      if(!isValidInstanceName(req.params.name))return res.status(400).json({error:'invalid instance name'});
      const key=JSON.stringify([req.params.serverId,req.params.name]);
      if(snapshotWrites.has(key))return res.status(409).json({error:'A reviewed snapshot change is already running for this instance'});
      snapshotWrites.add(key);
      try{
        const c=await clientFor(req,res);if(!c)return;
        const result=await apply(c,req);
        res.set('Cache-Control','no-store').json(result);
      }finally{snapshotWrites.delete(key);invalidateDashboard(req.params.serverId);}
    });
  }
  const checkpointPath='/api/servers/:serverId/instances/:name/checkpoints';
  router.post(checkpointPath,admin,reviewedWrite((c,req)=>createCheckpoint(c,req.params.name,req.body||{})));
  router.post(checkpointPath+'/action',admin,reviewedWrite(async(c,req)=>{
    const result=await applyCheckpointAction(c,req.params.name,req.body||{});
    if(result.action==='delete'&&getRecoveryMetadataStore)await getRecoveryMetadataStore().remove(req.params.serverId,req.params.name,result.name);
    return result;
  }));
  const policyPath = '/api/servers/:serverId/instances/:name/snapshot-policy';
  router.get(policyPath+'/options', admin, asyncHandler(async(req,res)=>{
    const c=await clientFor(req,res);if(c)res.set('Cache-Control','no-store').json(await snapshotPolicyOptions(c,req.params.name));
  }));
  router.post(policyPath+'/preview', admin, asyncHandler(async(req,res)=>{
    const c=await clientFor(req,res);if(c)res.set('Cache-Control','no-store').json(await snapshotPolicyPreview(c,req.params.name,req.body));
  }));
  router.post(policyPath,admin,reviewedWrite((c,req)=>applySnapshotPolicy(c,req.params.name,req.body||{})));

  const expiryPath = '/api/servers/:serverId/instances/:name/snapshot-expiry';
  router.post(expiryPath+'/options', admin, asyncHandler(async(req,res)=>{
    const c=await clientFor(req,res);if(c)res.set('Cache-Control','no-store').json(await snapshotExpiryOptions(c,req.params.name,req.body?.snapshotName));
  }));
  router.post(expiryPath+'/preview', admin, asyncHandler(async(req,res)=>{
    const c=await clientFor(req,res);if(c)res.set('Cache-Control','no-store').json(await snapshotExpiryPreview(c,req.params.name,req.body));
  }));
  router.post(expiryPath,admin,reviewedWrite((c,req)=>applySnapshotExpiry(c,req.params.name,req.body||{})));

  return router;
}
