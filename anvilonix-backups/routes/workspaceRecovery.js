import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {recoveryIsolationPlan,devicesAreIsolated} from '../lib/recoveryIsolation.js';
import {volumeRestoreCapacity} from '../lib/volumeS3.js';
import {assessHost} from '../lib/backupSafety.js';
import {resolveS3Archive} from '../lib/directS3Backup.js';
import {observeRecovery,reviewHash,publicReview,parseRecoveryCheck,recoveryValidationChecks} from '../lib/recoveryReview.js';
import {readBackupMetadata} from '../lib/backupMetadata.js';
import {Router} from 'express';
import {createHash} from 'node:crypto';
import {asyncHandler} from '../lib/asyncHandler.js';
import {decryptSecret} from '../lib/secretBox.js';
import {remoteKey} from '../lib/remoteKey.js';
import {isValidBackupName} from '../lib/backup.js';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true,recoverySafe:true});};
export const publicRestore=r=>({isolateDevices:r.isolateDevices===true,drillId:r.drillId||null,id:r.id,sourceId:r.sourceId,destinationSourceId:r.destinationSourceId||r.sourceId,destinationName:r.destinationName||null,instance:r.instance,backupName:r.backupName,restoreAs:r.restoreAs,pool:r.pool,target:r.target,validationChecks:recoveryValidationChecks(r),reviewCount:r.reviews?.length||0,lastReview:r.reviews?.length?{at:r.reviews.at(-1).at,username:r.reviews.at(-1).username}:null,status:r.status,startedAt:r.startedAt,finishedAt:r.finishedAt||null,username:r.username,message:r.message||null});
export function workspaceRecovery({getSourceStore,getBackupStore,getUserStore,getAnvilonixSecret,incusClientFactory,storageTarget,metadataReader=readBackupMetadata,resolveRemote=resolveS3Archive,env=process.env,fetcher=fetch}) {
 const router=Router(),ready=getBackupStore().interruptRestores();
 router.post('/api/workspace-recovery/:action',asyncHandler(async(req,res)=>{
  const {action}=req.params;if(!['options','preview','apply','history','inspect','review'].includes(action))return res.sendStatus(404);
  const {SSO_SECRET:secret,SSO_APP_ID:app,SSO_DASHBOARD_INTERNAL_URL:internal,SSO_DASHBOARD_URL:dashboard}=env;
  if(!secret||app!=='backups'||!(internal||dashboard))fail('Shared sign-in is not configured',503);
  const b=req.body||{};if(typeof b.code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code))fail('Workspace authorization required',401);
  const reply=await fetcher(new URL('/internal/sso/redeem',internal||dashboard),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app,code:b.code}),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!reply.ok)fail('Workspace authorization expired',401);
  const identity=await reply.json();if(identity.role!=='admin'||identity.scope!=='recovery-management'||typeof identity.username!=='string')fail('Workspace authorization rejected',403);
  const user=await getUserStore().getByUsername(identity.username);if(!user||!['operator','admin'].includes(user.role))fail('Backups operator access required',403);
  await ready;const store=getBackupStore();
  if(action==='history')return res.json((await store.listRestores()).filter(r=>!r.resourceKind).slice(0,100).map(publicRestore));
  if(['inspect','review'].includes(action)){
   if(typeof b.jobId!=='string'||!/^[a-f0-9-]{36}$/.test(b.jobId))fail('Invalid recovery job',400);
   const job=(await store.listRestores()).find(r=>r.id===b.jobId&&!r.resourceKind);if(!job)fail('Recovery job not found',404);
   const check=action==='review'?parseRecoveryCheck(b.check,job):undefined;
   const digest=reviewHash({id:job.id,revision:b.revision,note:b.note,confirmName:b.confirmName,...(check?{check}:{})});
   if(action==='review'){
    if(job.status==='running')fail('Wait for the active recovery to finish before reviewing');
    if(b.confirmName!==job.restoreAs||typeof b.note!=='string'||b.note.trim().length<10||b.note.length>500||typeof b.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId))fail('Confirm the name and enter a review note of 10–500 characters',400);
    const prior=(job.reviews||[]).find(r=>r.requestId===b.requestId&&r.username===user.username);
    if(prior){if(prior.digest!==digest)fail('Review request ID conflict');return res.json({review:publicReview(prior),status:job.status});}
   }
   const observation=await observeRecovery({job,expectedSource:b.expectedSource,getSourceStore,getAnvilonixSecret,incusClientFactory,getBackupStore});
   const jobRevision=reviewHash(job),revision=reviewHash({jobRevision,observation,sourceIdentity:b.expectedSource||null});
   if(action==='inspect')return res.json({job:publicRestore(job),observation,revision,checkedAt:new Date().toISOString(),reviews:(job.reviews||[]).map(publicReview)});
   if(b.revision!==revision)fail('Recovery job or live observation changed. Inspect it again.');
   const review=await store.recordRestoreReview({id:job.id,revision:jobRevision,requestId:b.requestId,username:user.username,note:b.note.trim(),observation,digest,check});
   return res.json({review:publicReview(review),status:job.status});
  }
  const {sourceId,instance,backupName,restoreAs}=b;
  // A restore drill is always an isolated, prefixed, labelled throw-away copy.
  if(b.drillId!==undefined&&(typeof b.drillId!=='string'||!/^drill-[a-f0-9]{16}$/.test(b.drillId)))fail('Invalid drill identifier',400);const drillId=b.drillId||null;
  if(drillId&&(b.isolateDevices!==true||typeof restoreAs!=='string'||!restoreAs.startsWith('drill-')))fail('Restore drills require device isolation and a drill- destination name',400);
  if(b.isolateDevices!==undefined&&typeof b.isolateDevices!=='boolean')fail('Invalid isolation choice',400);const isolateDevices=b.isolateDevices===true;
  if(!valid(sourceId)||!valid(instance)||(typeof backupName!=='string'||!isValidBackupName(backupName))||typeof restoreAs!=='string'||!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(restoreAs))fail('Choose a valid destination name',400);
  // The original's own name is allowed only once it is free (the original was moved aside): the destination-exists checks below, before and again at dispatch, still refuse any overwrite.
  const destinationSourceId=b.destinationSourceId||sourceId;
  if(!valid(destinationSourceId))fail('Choose a registered destination',400);
  const source=await getSourceStore().get(destinationSourceId);
  if(!source||source.type!=='incus')fail('Choose a registered Incus recovery destination');
  if(!b.expectedSource||source.apiUrl!==b.expectedSource.apiUrl||pin(source.fingerprint)!==pin(b.expectedSource.fingerprint))fail('Source identity changed. Refresh.');
  if(b.archiveTargetId!==undefined&&!valid(b.archiveTargetId))fail('Invalid archive destination',400);
  const digest=hash({drillId,isolateDevices,archiveTargetId:b.archiveTargetId||null,sourceId,destinationSourceId,instance,backupName,restoreAs,pool:b.pool||null,target:b.target||null,revision:b.revision});
  if(action==='apply'){
   if(b.confirmName!==restoreAs||typeof b.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId))fail('Review and confirm the exact destination name',400);
   const prior=(await store.listRestores()).find(r=>r.requestId===b.requestId&&r.username===user.username);
   if(prior){if(prior.digest!==digest)fail('Request ID conflict');return res.json(publicRestore(prior));}
  }
  const runs=await store.listRuns({sourceId,instance,limit:100});if(runs.some(r=>['running','queued'].includes(r.status)))fail('A backup run for this resource is active or unconfirmed. Review it before recovery.');
  const raw=await getSourceStore().getRaw(destinationSourceId),cred=decryptSecret(raw.credEnc,getAnvilonixSecret()),client=incusClientFactory({...source,...cred});
  const info=await client.testConnection();
  if(!['backup_override_name','backup_override_config','container_backup_override_pool'].every(e=>info.api_extensions?.includes(e)))fail('Incus does not support the required safe import overrides');
  const key=remoteKey(sourceId,instance,backupName);let archiveStorage=storageTarget,remoteRow;
  if(b.archiveTargetId){
   let remote;try{remote=await resolveRemote({store,getSecret:t=>decryptSecret(t.secretEnc,getAnvilonixSecret()),sourceId,instance,name:backupName,targetId:b.archiveTargetId});}catch{fail('S3 archive or destination identity is unavailable');}
   archiveStorage=remote.storage;remoteRow=remote.row;res.on('finish',()=>{if(!res.locals.remoteImport)remote.close?.();});res.locals.remoteClose=remote.close;
  }
  let file;try{file=await archiveStorage.stat(key);}catch{fail('Backup archive is unavailable');}
  if(!Number.isFinite(file.size)||file.size<=0)fail('Backup archive is empty');
  const metadata=await metadataReader({storageTarget:archiveStorage,key,instance});
  if(!isolateDevices&&metadata.dependentDevices?.length)fail('Attached data disks require an isolated dependency recovery plan. Automated import is unavailable for this archive.');
  const [pools,profiles]=await Promise.all([client.listStoragePools(),client.listProfiles()]);
  const missingProfiles=metadata.profiles.filter(p=>!profiles.some(v=>v.name===p));
  if(missingProfiles.length)fail('Required destination profiles are missing: '+missingProfiles.join(', '));
  if(!isolateDevices&&profiles.filter(p=>metadata.profiles.includes(p.name)).some(p=>Object.values(p.devices||{}).some(d=>d.type==='disk'&&d.path!=='/'&&d.source&&!['agent:config','cloud-init:config'].includes(d.source))))fail('Destination profiles attach data disks. An isolated dependency recovery plan is required.');
  const isolation=isolateDevices?recoveryIsolationPlan(metadata,profiles,remoteRow):null;
  if(isolation&&file.size!==remoteRow.bytes)fail('S3 archive length changed since verification');
  const clustered=info.environment?.server_clustered===true;
  const allMembers=clustered?await client.listMembers():[];
  const members=allMembers.filter(m=>m.status==='Online'&&valid(m.server_name)).map(m=>({name:m.server_name}));
  const compatible=pools.filter(p=>p.status==='Created'&&valid(p.name)&&(!metadata.optimized||p.driver===metadata.driver)).map(p=>({name:p.name,driver:p.driver}));
  const warnings=[...(isolation?['All non-root devices, including network and data devices, are masked before import. This copy stays stopped; guest configuration is unchanged. Inspect before any start.']:[]),'Review inherited destination profiles, network addresses, guest identity and attached devices before starting.',isolation?'Full archive checksum is checked during import. Capacity and host headroom are checked before dispatch; application health remains unverified.':'Only the metadata prefix was inspected. Archive integrity, free capacity and application health are not verified.'];
  if(!metadata.profilesKnown)warnings.push('Profile requirements were not reported in this archive; Incus validates them during import.');
  if(action==='options')return res.json({isolation:isolation?{maskedDevices:isolation.maskedDevices}:null,sourceId,destinationSourceId,destinationName:source.name,metadata,pools:compatible,members,clustered,warnings});
  let selectedPool=b.pool,selectedTarget=b.target||null;
  // Keep the previously deployed UI working during this additive rollout.
  if(b.destinationSourceId===undefined){const current=await client.getInstance(instance);selectedPool=Object.values(current.expanded_devices||current.devices||{}).find(d=>d.type==='disk'&&d.path==='/')?.pool;selectedTarget=clustered?current.location:null;}
  const pool=compatible.find(p=>p.name===selectedPool);if(!pool)fail(metadata.optimized?'Storage-optimized backups require a destination pool using '+metadata.driver:'Choose an available destination storage pool');
  const target=clustered?members.find(m=>m.name===selectedTarget)?.name:null;
  if(clustered&&!target)fail('Choose an online destination cluster member');
  if(!clustered&&selectedTarget)fail('Standalone destinations do not accept a cluster member');
  let restoreClient=client,importEndpoint=source.apiUrl;
  if(clustered){
   const advertised=await client.getServerInfo(target);
   if(advertised.environment?.server_name!==target||advertised.environment?.server_clustered!==true)fail('Selected member identity changed');
   const member=allMembers.find(m=>m.server_name===target);
   const endpoints=[...(advertised.environment?.addresses||[]).slice(0,8).map(a=>`https://${a}`),member?.url].filter(Boolean);
   const origins=[...new Set(endpoints.map(v=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash?u.origin:null;}catch{return null;}}).filter(Boolean))];
   if(!origins.length)fail('Selected member has no valid HTTPS API address');
   let verified=false;
   for(const endpoint of origins.slice(0,3)){
    const candidate=incusClientFactory({...source,...cred,apiUrl:endpoint});
    let selectedInfo;try{selectedInfo=await candidate.testConnection({headerTimeoutMs:2000,totalTimeoutMs:2500});}catch{continue;}
    if(selectedInfo.environment?.server_name!==target||selectedInfo.environment?.server_clustered!==true||!['backup_override_name','backup_override_config','container_backup_override_pool'].every(e=>selectedInfo.api_extensions?.includes(e)))fail('Selected member identity or safe import capabilities changed');
    importEndpoint=endpoint;restoreClient=candidate;verified=true;break;
   }
   if(!verified)fail('Selected member is unreachable or its pinned certificate could not be verified');
  }
  const livePool=await restoreClient.getStoragePool(pool.name);
  if(livePool.status!=='Created'||livePool.driver!==pool.driver)fail('Selected storage pool is unavailable on this destination member');
  let exists=false;try{await client.getInstance(restoreAs);exists=true;}catch(e){if(e.statusCode!==404)throw e;}if(exists)fail('Destination instance already exists');
  const capacity=isolation?await volumeRestoreCapacity({client,pool:pool.name,member:target,metadata:{quotaBytes:isolation.rootBytes,snapshotQuotaBytes:[],snapshots:[]},archiveBytes:file.size}):null;
  if(isolation)assessHost(await client.getResources(target||''));
  const revision=hash({drillId,isolation,staging:capacity?.stagingVolume||null,archiveTargetId:b.archiveTargetId||null,sourceId,destinationSourceId,apiUrl:source.apiUrl,fingerprint:pin(source.fingerprint),instance,backupName,restoreAs,pool:pool.name,driver:pool.driver,target,importEndpoint,file,indexDigest:metadata.indexDigest,profiles:profiles.filter(p=>metadata.profiles.includes(p.name))});
  if(action==='preview')return res.json({drillId,isolation:isolation?{maskedDevices:isolation.maskedDevices}:null,sourceId,destinationSourceId,sourceName:source.name,destinationName:source.name,instance,backupName,restoreAs,pool:pool.name,driver:pool.driver,target,bytes:file.size,createdAt:file.mtime,metadata,warnings,revision,initialState:'Stopped',autostart:false,compatibility:metadata.optimized?'Storage driver matches this optimized archive. Incus validates remaining import requirements.':'Portable archive. Incus validates remaining import requirements.'});
  if(b.revision!==revision)fail('Backup or destination changed since review. Review again.');
  const {job,created}=await store.recordRestore({...(drillId?{drillId}:{}),isolateDevices,maskedDevices:isolation?.maskedDevices.map(d=>d.name)||[],archiveTargetId:b.archiveTargetId||null,sourceId,destinationSourceId,destinationName:source.name,instance,backupName,restoreAs,pool:pool.name,target,username:user.username,requestId:b.requestId,digest}).catch(e=>{if(e.statusCode===409)fail(e.message);throw e;});
  if(created&&b.archiveTargetId)res.locals.remoteImport=true;
  res.status(created?202:200).json(publicRestore(job));
  if(!created)return;
  // Persist before dispatch. Never replay after restart or an uncertain reply.
  (async()=>{
   let stream,meter;
   try {
    // Check again immediately before import; Incus also rejects occupied names.
    let occupied=false;try{await client.getInstance(restoreAs);occupied=true;}catch(e){if(e.statusCode!==404)throw e;}
    if(occupied)fail('Destination became occupied');
    if(isolation){
     const currentProfiles=await client.listProfiles();if(hash(currentProfiles.filter(p=>metadata.profiles.includes(p.name)))!==hash(profiles.filter(p=>metadata.profiles.includes(p.name))))fail('Destination profiles changed before import');
     const now=await volumeRestoreCapacity({client,pool:pool.name,member:target,metadata:{quotaBytes:isolation.rootBytes,snapshotQuotaBytes:[],snapshots:[]},archiveBytes:file.size});if(now.stagingVolume!==capacity.stagingVolume)fail('Staging configuration changed');assessHost(await client.getResources(target||''));
    }
    stream=await archiveStorage.download(key);
    if(isolation){let bytes=0;const checksum=createHash('sha256');meter=new Transform({transform(c,e,cb){bytes+=c.length;if(bytes>remoteRow.bytes)return cb(Error('Archive exceeded its recorded length'));checksum.update(c);cb(null,c);}});await Promise.all([pipeline(stream,meter),restoreClient.restoreFromBackup(restoreAs,meter,{pool:pool.name,recoveryId:job.id,deviceOverrides:isolation.overrides,...(drillId?{drillId}:{})})]);if(bytes!==remoteRow.bytes||checksum.digest('hex')!==remoteRow.sha256)throw Error('Recovery archive checksum mismatch');}
    else await restoreClient.restoreFromBackup(restoreAs,stream,{pool:pool.name,recoveryId:job.id});
    const restored=await restoreClient.getInstance(restoreAs);
    const restoredRoot=Object.values(restored.expanded_devices||restored.devices||{}).find(d=>d.type==='disk'&&d.path==='/');
    if(restoredRoot?.pool!==pool.name||(target&&restored.location!==target)||restored.status!=='Stopped'||restored.config?.['boot.autostart']!=='false'||restored.config?.['user.anvilonix.recovery']!==job.id||restored.config?.['volatile.uuid']!==job.id||(drillId&&restored.config?.['user.anvilonix.drill']!==drillId))throw new Error('Post-import checks failed');
    if(isolation&&(!devicesAreIsolated(restored,job.maskedDevices)||(await restoreClient.listSnapshots(restoreAs)).length))throw Error('Post-import device isolation checks failed');
    await store.updateRestore(job.id,{status:'success',finishedAt:new Date().toISOString(),message:isolation?'Imported system disk; checksum verified, non-root devices masked, stopped with autostart disabled. Application health remains untested.':'Imported and verified stopped with autostart disabled. Review networking, devices and guest identity before starting. Application health has not been verified.'});
   }catch{
    await store.updateRestore(job.id,{status:'needs-review',finishedAt:new Date().toISOString(),message:'Recovery outcome is unconfirmed. Inspect the destination and Incus operations before another attempt. No automatic retry, cleanup or start was performed.'});
   }finally{stream?.destroy();meter?.destroy();res.locals.remoteClose?.();}
  })().catch(()=>console.error('[anvilonix-backups] recovery status could not be saved; inspect persisted running record'));
 }));
 router.use((err,req,res,next)=>res.status(err.recoverySafe?err.statusCode:502).json({error:err.recoverySafe?err.message:'Recovery unavailable. Inspect the destination before retrying.'}));
 return router;
}
