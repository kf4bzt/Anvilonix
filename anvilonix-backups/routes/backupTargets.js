import {pipeline} from 'node:stream/promises';
import {s3Storage,s3Identity} from '../lib/storageTargets/s3.js';
import {resolveS3Archive,archiveKey} from '../lib/directS3Backup.js';
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';

export function backupTargetRoutes({ getBackupStore, getAnvilonixSecret, makeUploader,makeS3Storage=s3Storage,resolveRemote=resolveS3Archive }) {
  const router = Router();
  const admin = requireRole('admin');
  const needSecret = (res) => {
    if (!getAnvilonixSecret()) { res.status(501).json({ error: 'remote targets disabled: ANVILONIX_SECRET is not set' }); return false; }
    return true;
  };

  router.get('/api/backup-targets/:id/archives',admin,asyncHandler(async(req,res)=>{
    const target=await getBackupStore().getTarget(req.params.id);if(!target)return res.sendStatus(404);
    res.json({archives:(await getBackupStore().listS3Archives()).filter(r=>r.targetId===target.id).map(r=>({id:r.id,sourceId:r.sourceId,instance:r.instance,name:r.name,status:r.status,bytes:r.bytes,createdAt:r.createdAt,verifiedAt:r.verifiedAt,verification:r.verification}))});
  }));
  router.get('/api/backup-targets/:id/archives/:archiveId/download',admin,asyncHandler(async(req,res)=>{
    const store=getBackupStore(),row=(await store.listS3Archives()).find(r=>r.id===req.params.archiveId&&r.targetId===req.params.id&&r.status==='completed');if(!row)return res.sendStatus(404);
    const remote=await resolveRemote({store,getSecret:t=>decryptSecret(t.secretEnc,getAnvilonixSecret()),sourceId:row.sourceId,instance:row.instance,name:row.name,targetId:row.targetId});
    let stream;try{stream=await remote.storage.download();res.setHeader('Content-Type','application/gzip');res.setHeader('Content-Disposition',`attachment; filename="${row.instance}-${row.name}.tar.gz"`);res.setHeader('Content-Length',row.bytes);res.setHeader('Cache-Control','no-store');await pipeline(stream,res);}finally{stream?.destroy();remote.close?.();}
  }));
  // Explicit disaster-recovery catalog import. Reads remote objects; no S3 writes.
  router.post('/api/backup-targets/:id/archives/discover',admin,asyncHandler(async(req,res)=>{
    const store=getBackupStore(),target=await store.getRawTarget(req.params.id);if(target?.type!=='s3')return res.status(400).json({error:'Choose an S3 target'});
    const storage=makeS3Storage(target,decryptSecret(target.secretEnc,getAnvilonixSecret()));let imported=0;
    try{const keys=await storage.listManifests();
      for(const key of keys){const row=await storage.readManifest(key);
        if(row.schemaVersion!==1||row.status!=='completed'||row.targetIdentity!==s3Identity(target)||!Number.isSafeInteger(row.bytes)||row.bytes<=0||!/^[-a-f0-9]{36}$/.test(row.id)||!/^[-a-f0-9]{64}$/.test(row.sha256)||!Number.isFinite(Date.parse(row.createdAt))||row.verification!=='sha256-gzip-metadata')continue;
        let expected;try{expected=archiveKey(row.sourceId,row.instance,row.name);}catch{continue;}
        if(row.key!==expected||key!==expected.replace('archive.tar.gz','manifest.json')||row.manifestKey!==key)continue;
        const current=(await store.listS3Archives()).find(r=>r.id===row.id);if(current&&(current.status==='completed'||current.key!==row.key||current.targetIdentity!==row.targetIdentity))continue;
        const file=await storage.stat(row.key);if(file.size!==row.bytes||file.etag!==row.etag||file.versionId!==row.versionId)continue;
        // Only allow the known completion fields; remote JSON never supplies credentials.
        const {id,sourceId,instance,name,createdAt,scheduled,coverage,portable,bytes,sha256,etag,versionId,verifiedAt,verification,metadata}=row;
        await store.saveS3Archive({id,sourceId,instance,name,targetId:target.id,targetIdentity:s3Identity(target),key:expected,manifestKey:key,createdAt,scheduled:scheduled===true,coverage,portable:portable===true,bytes,sha256,etag,versionId,verifiedAt,verification,metadata,status:'completed'});imported++;
      }res.json({imported,scanned:keys.length});
    }catch{res.status(502).json({error:'Remote catalog discovery could not finish; already imported entries are preserved'});}finally{storage.close();}
  }));

  router.get('/api/backup-targets', admin, asyncHandler(async (_req, res) => {
    res.json({ targets: await getBackupStore().listTargets() });
  }));

  router.post('/api/backup-targets', admin, asyncHandler(async (req, res) => {
    if (!needSecret(res)) return;
    const { name, type, config, secret } = req.body || {};
    if (!['s3', 'sftp'].includes(type)) return res.status(400).json({ error: 'invalid target type' });
    const secretEnc = encryptSecret(secret || {}, getAnvilonixSecret());
    const target = await getBackupStore().addTarget({ name: String(name || '').slice(0, 80), type, config: config || {}, secretEnc });
    res.json({ ok: true, target });
  }));

  router.put('/api/backup-targets/:id', admin, asyncHandler(async (req, res) => {
    const { name, config, secret } = req.body || {};
    const patch = {};
    if (name != null) patch.name = String(name).slice(0, 80);
    if (config) patch.config = config;
    if (secret && Object.keys(secret).length) { if (!needSecret(res)) return; patch.secretEnc = encryptSecret(secret, getAnvilonixSecret()); }
    const target = await getBackupStore().updateTarget(req.params.id, patch);
    if (!target) return res.status(404).json({ error: 'unknown target' });
    res.json({ ok: true, target });
  }));

  router.delete('/api/backup-targets/:id', admin, asyncHandler(async (req, res) => {
    await getBackupStore().deleteTarget(req.params.id);
    res.json({ ok: true });
  }));

  router.post('/api/backup-targets/:id/test', admin, asyncHandler(async (req, res) => {
    if (!needSecret(res)) return;
    const target = await getBackupStore().getRawTarget(req.params.id);
    if (!target) return res.status(404).json({ error: 'unknown target' });
    const secret = decryptSecret(target.secretEnc, getAnvilonixSecret());
    await makeUploader(target, secret).test();
    res.json({ ok: true });
  }));

  return router;
}
