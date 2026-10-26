import {workspaceDatabases} from './workspaceDatabases.js';
import {runVolumeExport} from '../lib/runVolumeExport.js';
import {reviewRecoveredAttachment,publicAttachment,onlyInstanceUse} from '../lib/recoveryAttachments.js';
import {devicesAreIsolated} from '../lib/recoveryIsolation.js';
import {recoveryAssembly,volumeRecoveryIdentity} from '../lib/recoveryAssembly.js';
import {Router} from 'express';
import {recoveryChecklist} from '../lib/recoveryChecklist.js';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createHash} from 'node:crypto';
import {asyncHandler} from '../lib/asyncHandler.js';
import {decryptSecret} from '../lib/secretBox.js';
import {assessHost} from '../lib/backupSafety.js';
import {s3Identity,s3Storage} from '../lib/storageTargets/s3.js';
import {volumeRestoreCapacity,reviewVolume,performVolumeBackup,resolveVolumeArchive,readVolumeMetadata,volumeHash,volumeFail as fail,validVolumePart as valid,volumeArchiveKey} from '../lib/volumeS3.js';
const GiB=1024**3,pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
const backupActions=['database-list','database-discover','database-preview','database-apply','recovery-plan','list','preview','apply','history','discover'],recoveryActions=['restore-options','restore-preview','restore-apply','inspect','assembly-review','attach-preview','attach-apply'];
const publicArchive=r=>({id:r.id,sourceId:r.sourceId,targetId:r.targetId,resource:r.resource,status:r.status,name:r.name,bytes:r.bytes,createdAt:r.createdAt,verifiedAt:r.verifiedAt,metadata:r.metadata,coverage:r.coverage,discovered:r.discovered===true});
const publicJob=r=>({id:r.id,sourceId:r.sourceId,destinationSourceId:r.destinationSourceId,pool:r.pool,target:r.target,restoreAs:r.restoreAs,archiveId:r.archiveId,status:r.status,startedAt:r.startedAt,finishedAt:r.finishedAt,message:r.message});
export function workspaceVolumes({getSourceStore,getBackupStore,getUserStore,getAnvilonixSecret,incusClientFactory,backupSafety,collectHost,makeStorage=s3Storage,exportVolume=performVolumeBackup,resolveArchive=resolveVolumeArchive,attachmentReview=reviewRecoveredAttachment,env=process.env,fetcher=fetch,engineStartedAt=Date.now(),databaseGuestFactory,databaseReview,databaseExport}){
 const router=Router(),ready=getBackupStore().interruptRestores();
 router.post('/api/workspace-volumes/:action',asyncHandler(async(req,res)=>{
  const action=req.params.action,recovery=recoveryActions.includes(action);if(!recovery&&!backupActions.includes(action))return res.sendStatus(404);
  const b=req.body||{},app=env.SSO_APP_ID,secret=env.SSO_SECRET,broker=env.SSO_DASHBOARD_INTERNAL_URL||env.SSO_DASHBOARD_URL;
  if(app!=='backups'||!secret||!broker)fail('Shared sign-in unavailable',503);
  if(typeof b.code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code))fail('Workspace authorization required',401);
  const reply=await fetcher(new URL('/internal/sso/redeem',broker),{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+secret},body:JSON.stringify({app,code:b.code}),redirect:'error',signal:AbortSignal.timeout(10000)});if(!reply.ok)fail('Workspace authorization expired',401);
  const identity=await reply.json(),scope=recovery?'recovery-management':'backup-management';if(identity.role!=='admin'||identity.scope!==scope||typeof identity.username!=='string')fail('Workspace authorization rejected',403);
  const user=await getUserStore().getByUsername(identity.username);if(!user||!['operator','admin'].includes(user.role))fail('Backups operator access required',403);
  await ready;const store=getBackupStore(),source=await getSourceStore().get(b.sourceId);
  if(source?.type!=='incus'||!b.expectedSource||source.apiUrl!==b.expectedSource.apiUrl||!pin(source.fingerprint)||pin(source.fingerprint)!==pin(b.expectedSource.fingerprint))fail('Source connection changed');
  const raw=await getSourceStore().getRaw(source.id),privateSource={...source,...decryptSecret(raw.credEnc,getAnvilonixSecret())},client=incusClientFactory(privateSource);
  const currentSource=async()=>{const s=await getSourceStore().get(source.id);if(!s||s.apiUrl!==source.apiUrl||pin(s.fingerprint)!==pin(source.fingerprint))fail('Source changed since review');};
  if(action.startsWith('database-'))return workspaceDatabases({action,b,res,source,privateSource,client,store,user,currentSource,backupSafety,collectHost,getSecret:t=>decryptSecret(t.secretEnc,getAnvilonixSecret()),makeStorage,engineStartedAt,guestFactory:databaseGuestFactory,review:databaseReview,exportDatabase:databaseExport});
  if(action==='attach-preview'||action==='attach-apply'){
   const digest=volumeHash({sourceId:source.id,jobId:b.jobId,volumeJobId:b.volumeJobId,device:b.device,revision:b.revision});
   if(action==='attach-apply'){
    if(b.acknowledgeIndependentData!==true||typeof b.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId))fail('Acknowledge independent capture times and confirm the recovered system name',400);
    const prior=(await store.listRestores()).find(j=>j.requestId===b.requestId&&j.username===user.username);if(prior){if(prior.resourceKind!=='recovery-attachment'||prior.digest!==digest||prior.restoreAs!==b.confirmName)fail('Attachment request ID conflict');return res.json(publicAttachment(prior));}
   }
   const intent={client,store,sourceId:source.id,jobId:b.jobId,volumeJobId:b.volumeJobId,device:b.device,getSecret:t=>decryptSecret(t.secretEnc,getAnvilonixSecret()),makeStorage},plan=await attachmentReview(intent);
   if(action==='attach-preview')return res.json(plan.review);
   if(b.confirmName!==plan.root.restoreAs)fail('Confirm the exact recovered system name',400);
   if(b.revision!==plan.revision)fail('Recovered copies or archives changed; review the attachment again');await currentSource();
   const {job,created}=await store.recordRestore({resourceKind:'recovery-attachment',rootJobId:plan.root.id,volumeJobId:plan.data.id,sourceId:plan.root.sourceId,destinationSourceId:source.id,restoreAs:plan.root.restoreAs,target:plan.root.target,pool:plan.root.pool,binding:plan.binding,username:user.username,requestId:b.requestId,digest});
   res.status(created?202:200).json(publicAttachment(job));if(!created)return;
   void(async()=>{try{
    const fresh=await attachmentReview({...intent,ignoreAttachmentId:job.id});if(fresh.revision!==plan.revision)fail('Attachment review changed before dispatch');await currentSource();
    await client.attachRecoveryDisk(plan.root.restoreAs,plan.binding,fresh.instanceETag);
    const [live,v,snapshots]=await Promise.all([client.getInstance(plan.root.restoreAs),client.getStorageVolume(plan.data.pool,'custom',plan.data.restoreAs,plan.data.target),client.listSnapshots(plan.root.restoreAs)]),rootDisk=Object.values(live.expanded_devices||{}).find(d=>d.type==='disk'&&d.path==='/');
    if(live.status!=='Stopped'||live.config?.['boot.autostart']!=='false'||live.config?.['volatile.uuid']!==plan.root.id||live.config?.['user.anvilonix.recovery']!==plan.root.id||rootDisk?.pool!==plan.root.pool||(plan.root.target&&live.location!==plan.root.target)||!devicesAreIsolated(live,plan.root.maskedDevices,[plan.binding])||snapshots.length||volumeHash(volumeRecoveryIdentity(v))!==volumeHash(plan.data.volumeIdentity)||!onlyInstanceUse(v.used_by,plan.root.restoreAs))throw Error('Post-attachment checks failed');
    await currentSource();await store.updateRestore(job.id,{status:'success',finishedAt:new Date().toISOString(),message:'Recovered filesystem data attached read-only. System remains stopped, automatic startup disabled and other devices masked.'});
   }catch{await store.updateRestore(job.id,{status:'needs-review',finishedAt:new Date().toISOString(),message:'Attachment outcome uncertain. Inspect both recovered copies. No retry, start, detach or cleanup was performed.'});}})().catch(()=>{});return;
  }
  if(action==='assembly-review')return res.json(await recoveryAssembly({client,store,sourceId:source.id,jobId:b.jobId}));
  if(action==='recovery-plan')return res.json(await recoveryChecklist({client,store,sourceId:source.id,instance:b.instance}));
  if(action==='list'||action==='history'){
   const exports=(await store.listRuns({limit:500})).filter(r=>r.resourceKind==='custom-volume'&&r.sourceId===source.id).slice(0,100).map(r=>({id:r.id,resource:r.resource,status:['queued','running'].includes(r.status)&&Date.parse(r.startedAt||r.timestamp)<engineStartedAt?'needs-review':r.status,phase:r.diagnostics?.phase}));
   const archives=(await store.listS3VolumeArchives()).filter(r=>(r.catalogSourceId||r.sourceId)===source.id).slice(0,100).map(publicArchive),jobs=(await store.listRestores()).filter(r=>r.resourceKind==='custom-volume'&&(r.destinationSourceId||r.sourceId)===source.id).slice(0,100).map(publicJob);
   if(action==='history')return res.json({archives,jobs,exports});
   const instances=await client.listInstances();if(instances.length>2000)fail('Inventory review limit exceeded');const seen=new Set(),volumes=[];
   for(const i of instances)for(const [device,d]of Object.entries(i.expanded_devices||i.devices||{})){if(d.type!=='disk'||d.path==='/'||!d.pool||!d.source||![d.pool,d.source].every(valid))continue;const key=[d.pool,d.source,i.location||''].join('/');if(seen.has(key))continue;seen.add(key);if(volumes.length>=128)fail('Attached volume inventory exceeds review limit');volumes.push({pool:d.pool,name:d.source,member:i.location||'',instance:i.name,device,path:d.path});}
   return res.json({volumes,archives,jobs,exports});
  }
  if(action==='discover'){
   const target=await store.getRawTarget(b.targetId);if(target?.type!=='s3')fail('S3 destination unavailable');const storage=makeStorage(target,decryptSecret(target.secretEnc,getAnvilonixSecret()));let added=0;
   try{for(const key of await storage.listManifests()){
    if(!key.startsWith('anvilonix/v1/volumes/'))continue;
    const row=await storage.readManifest(key);if(row.resourceKind!=='custom-volume'||row.schemaVersion!==1||row.status!=='completed'||row.targetIdentity!==s3Identity(target)||typeof row.id!=='string'||!/^[a-f0-9-]{36}$/.test(row.id)||!Number.isSafeInteger(row.bytes)||row.bytes<=0||!/^[a-f0-9]{64}$/.test(row.sha256||'')||row.key!==volumeArchiveKey(row)||row.manifestKey!==key||key!==row.key.replace('archive.tar.gz','manifest.json'))continue;
    const file=await storage.stat(row.key);if(file.size!==row.bytes||file.etag!==row.etag||file.versionId!==row.versionId)continue;
    const old=(await store.listS3VolumeArchives()).find(r=>r.id===row.id);if(old){if(old.key!==row.key||old.targetIdentity!==row.targetIdentity)fail('Discovered archive ID conflicts with catalog');continue;}
    await store.saveS3VolumeArchive({...row,catalogSourceId:source.id,targetId:target.id,discovered:true});added++;
   }}finally{storage.close();}return res.json({added});
  }
  if(action==='inspect'){
   const job=(await store.listRestores()).find(r=>r.id===b.jobId&&r.resourceKind==='custom-volume'&&(r.destinationSourceId||r.sourceId)===source.id);if(!job)fail('Volume recovery job unavailable',404);
   try{const v=await client.getStorageVolume(job.pool,'custom',job.restoreAs,job.target);return res.json({job:publicJob(job),present:true,unattached:Array.isArray(v.used_by)&&v.used_by.length===0,name:v.name,contentType:v.content_type,member:v.location||''});}catch(e){if(e.statusCode===404)return res.json({job:publicJob(job),present:false});throw e;}
  }
  if(!recovery){
   const target=await store.getRawTarget(b.targetId);if(target?.type!=='s3')fail('Choose an S3 destination');const targetIdentity=s3Identity(target),secret=decryptSecret(target.secretEnc,getAnvilonixSecret());
   const intent={client,source,pool:b.pool,name:b.volume,member:b.member||'',includeSnapshots:b.includeSnapshots,limitGiB:b.archiveLimitGiB,portable:b.portable};
   const plan=await reviewVolume(intent),revision=volumeHash({coverage:plan.revision,targetIdentity});
   const probe=makeStorage(target,secret);try{await probe.test();}finally{probe.close();}
   if(action==='preview')return res.json({...plan,revision});
   if(b.confirmName!==b.volume||typeof b.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId))fail('Review and confirm the volume name',400);
   const digest=volumeHash({resource:plan.resource,revision:b.revision,targetId:target.id,includeSnapshots:b.includeSnapshots,portable:b.portable,limit:b.archiveLimitGiB});
   const prior=await store.getWorkspaceBackupRequest(user.username,b.requestId);if(prior){if(prior.digest!==digest)fail('Request ID conflict');return res.json({id:prior.id,reused:true});}
   if(b.revision!==revision)fail('Volume, attachments or destination changed; review again');
   const saved=await store.recordWorkspaceBackup({username:user.username,requestId:b.requestId,digest,run:{resourceKind:'custom-volume',sourceId:source.id,instance:'volume-'+plan.resource.name,resource:plan.resource,startedAt:new Date().toISOString(),status:'queued',destination:{mode:'s3',targetId:target.id}}});
   res.status(saved.reused?200:202).json({id:saved.id,status:saved.status||'queued',reused:saved.reused===true});if(saved.reused)return;
   const verify=async()=>{await currentSource();const current=await store.getRawTarget(target.id);if(!current||s3Identity(current)!==targetIdentity||volumeHash({coverage:(await reviewVolume(intent)).revision,targetIdentity})!==revision)fail('Volume or destination changed before export');};
   void runVolumeExport({store,runId:saved.id,collectHost,backupSafety,source:privateSource,client,plan,intent,target,secret,verify,makeStorage,exportVolume}).catch(()=>{});return;
  }
  // Recovery is deliberately separate from instance import and never attaches a volume.
  const archived=await resolveArchive({store,id:b.archiveId,getSecret:t=>decryptSecret(t.secretEnc,getAnvilonixSecret()),makeStorage});let remoteHandedOff=false;
  try{
   const {row,storage,file}=archived,meta=await readVolumeMetadata({storageTarget:storage,key:row.key,instance:row.resource.name});
   if(volumeHash(meta)!==volumeHash(row.metadata))fail('Archive metadata no longer matches catalog');
   const pools=(await client.listStoragePools()).filter(p=>p.status==='Created'&&(!meta.optimized||p.driver===meta.driver)).map(p=>({name:p.name,driver:p.driver}));
   let rawMembers;try{rawMembers=await client.listMembers();}catch(e){if(e.statusCode!==404)throw e;rawMembers=[];}const members=rawMembers.filter(m=>m.status==='Online').map(m=>m.server_name);
   if(action==='restore-apply'){const digest=volumeHash({archiveId:b.archiveId,sourceId:source.id,pool:b.pool,member:b.member||'',restoreAs:b.restoreAs,revision:b.revision});const prior=(await store.listRestores()).find(r=>r.requestId===b.requestId&&r.username===user.username);if(prior){if(prior.resourceKind!=='custom-volume'||prior.digest!==digest||b.confirmName!==prior.restoreAs)fail('Request ID conflict');return res.json(publicJob(prior));}}
   if(action==='restore-options')return res.json({archive:publicArchive(row),pools,members,unattached:true});
   if(!valid(b.restoreAs)||!valid(b.pool)||(b.member&&!valid(b.member)))fail('Choose a new volume name, pool and member',400);
   if(rawMembers.length&&!members.includes(b.member))fail('Choose an online member');
   const pool=pools.find(p=>p.name===b.pool);if(!pool)fail('Storage driver or pool is incompatible');
   const livePool=await client.getStoragePool(pool.name,b.member);if(livePool.status!=='Created'||livePool.driver!==pool.driver)fail('Destination pool is unavailable');
   const capacityReview=await volumeRestoreCapacity({client,pool:b.pool,member:b.member,metadata:meta,archiveBytes:row.bytes}),{boundBytes,freeBytes:free,reserveBytes:reserve}=capacityReview;
   const vacant=async()=>{try{await client.getStorageVolume(b.pool,'custom',b.restoreAs,b.member);}catch(e){if(e.statusCode===404)return;throw e;}fail('Destination volume already exists');};await vacant();
   const revision=volumeHash({archive:row.id,key:row.key,file,metadata:meta.indexDigest,sourceId:source.id,apiUrl:source.apiUrl,pin:pin(source.fingerprint),pool,member:b.member||'',restoreAs:b.restoreAs,boundBytes,stagingVolume:capacityReview.stagingVolume});
   if(action==='restore-preview')return res.json({revision,archive:publicArchive(row),restoreAs:b.restoreAs,pool:b.pool,member:b.member||'',...capacityReview,unattached:true,warnings:['Restores a new unattached volume. No existing volume, instance or attachment is replaced.','Application consistency and file-level recovery have not been established by a verified archive alone.']});
   if(typeof b.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId)||b.confirmName!==b.restoreAs)fail('Confirm the new volume name',400);
   const digest=volumeHash({archiveId:b.archiveId,sourceId:source.id,pool:b.pool,member:b.member||'',restoreAs:b.restoreAs,revision:b.revision});
   const prior=(await store.listRestores()).find(r=>r.requestId===b.requestId&&r.username===user.username);if(prior){if(prior.digest!==digest)fail('Request ID conflict');return res.json(publicJob(prior));}
   if(revision!==b.revision)fail('Archive or destination changed; review again');
   await currentSource();await vacant();assessHost(await client.getResources(b.member||''));
   const {job,created}=await store.recordRestore({resourceKind:'custom-volume',archiveId:row.id,sourceId:row.sourceId,destinationSourceId:source.id,instance:row.resource.name,pool:b.pool,target:b.member||'',restoreAs:b.restoreAs,username:user.username,requestId:b.requestId,digest});res.status(created?202:200).json(publicJob(job));if(!created)return;remoteHandedOff=true;
   void(async()=>{let stream,meter;try{
    await currentSource();await vacant();assessHost(await client.getResources(b.member||''));const capacityNow=await volumeRestoreCapacity({client,pool:b.pool,member:b.member,metadata:meta,archiveBytes:row.bytes});if(capacityNow.stagingVolume!==capacityReview.stagingVolume)throw Error('Staging configuration changed');let bytes=0;const sha=createHash('sha256');stream=await storage.download(row.key);meter=new Transform({transform(c,e,cb){bytes+=c.length;if(bytes>row.bytes)return cb(Error('Archive grew'));sha.update(c);cb(null,c);}});
    await Promise.all([pipeline(stream,meter),client.restoreVolumeFromBackup(b.pool,b.restoreAs,meter,b.member)]);
    if(bytes!==row.bytes||sha.digest('hex')!==row.sha256)throw Error('Imported archive checksum mismatch');
    const v=await client.getStorageVolume(b.pool,'custom',b.restoreAs,b.member),snaps=await client.listStorageVolumeSnapshots(b.pool,'custom',b.restoreAs,b.member);
    if(v.name!==b.restoreAs||v.type!=='custom'||v.content_type!==meta.contentType||!Array.isArray(v.used_by)||v.used_by.length||(v.location&&v.location!==b.member)||JSON.stringify(snaps.map(s=>s.name.split('/').at(-1)).sort())!==JSON.stringify([...meta.snapshots].sort()))throw Error('Post-import identity or attachment check failed');
    const review=await client.getVolumeRecoveryReview(b.pool,b.restoreAs,b.member);
    if(typeof review.etag!=='string'||!review.etag||review.metadata.name!==v.name||review.metadata.created_at!==v.created_at||review.metadata.content_type!==v.content_type||!Array.isArray(review.metadata.used_by)||review.metadata.used_by.length)throw Error('Volume changed before marking');
    await client.markRecoveredVolume(b.pool,b.restoreAs,b.member,{etag:review.etag,description:review.metadata.description,recoveryId:job.id});
    const marked=await client.getStorageVolume(b.pool,'custom',b.restoreAs,b.member),identity=volumeRecoveryIdentity(marked);
    if(!identity||identity.recoveryId!==job.id||identity.name!==b.restoreAs||identity.contentType!==meta.contentType||identity.createdAt!==v.created_at||identity.member!==(v.location||'')||!Array.isArray(marked.used_by)||marked.used_by.length)throw Error('Volume recovery marker could not be verified');
    await store.updateRestore(job.id,{status:'success',finishedAt:new Date().toISOString(),volumeIdentity:identity,message:'Imported new custom volume; checksum and recovery marker verified, no attachments. Application data health remains untested.'});
   }catch{await store.updateRestore(job.id,{status:'needs-review',finishedAt:new Date().toISOString(),message:'Volume import outcome uncertain. Inspect the destination before retrying. No cleanup or attachment was performed.'});}finally{stream?.destroy();meter?.destroy();storage.close();}})().catch(()=>{});
  }finally{if(!remoteHandedOff)archived.storage.close();}
 }));
 router.use((e,req,res,next)=>res.status(e.expose?e.statusCode:502).json({error:e.expose?e.message:'Volume protection unavailable. Inspect the recorded job before retrying.'}));return router;
}
