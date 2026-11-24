import {Router} from 'express';
import {createHash} from 'node:crypto';
import {asyncHandler} from '../lib/asyncHandler.js';
import {decryptSecret} from '../lib/secretBox.js';
import {copyToRemote} from '../lib/performBackup.js';
import {s3Identity,s3Storage} from '../lib/storageTargets/s3.js';
import {makeUploader} from '../lib/backupTargets/index.js';
import {instanceOperationActive} from '../lib/incusOperations.js';
import {cancellable} from '../lib/backupStore.js';
const fail=(message,statusCode=409)=>{throw Object.assign(Error(message),{statusCode,expose:true});};
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
export function workspaceBackups({backupSafety=null,getSourceStore,getBackupStore,getUserStore,getAnvilonixSecret,incusClientFactory,storageTarget,openBackupStream,runExport,reviewCoverage,notifyFailure=null,makeS3Storage=s3Storage,env=process.env,fetcher=fetch}){
 const router=Router(),engineStartedAt=Date.now();
 router.post('/api/workspace-backups/:action',asyncHandler(async(req,res)=>{
  const action=req.params.action;if(!['preview','apply','inspect-run','review-run','inspect-cancel','cancel-run'].includes(action))return res.sendStatus(404);
  const b=req.body||{},secret=env.SSO_SECRET,base=env.SSO_DASHBOARD_INTERNAL_URL||env.SSO_DASHBOARD_URL;
  if(!secret||env.SSO_APP_ID!=='backups'||!base)fail('Shared sign-in unavailable',503);
  if(typeof b.code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code))fail('Workspace authorization required',401);
  const reply=await fetcher(new URL('/internal/sso/redeem',base),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app:'backups',code:b.code}),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!reply.ok)fail('Workspace authorization expired',401);
  const identity=await reply.json(),user=typeof identity.username==='string'?await getUserStore().getByUsername(identity.username):null;
  if(identity.role!=='admin'||identity.scope!=='backup-management'||!user||!['admin','operator'].includes(user.role))fail('Backups operator access required',403);
  // Cancel a run that will not finish by itself (needs review, or left unfinished by a
  // restart). Incus must show no operation on the instance; the export lock, when it is held
  // for this instance by no running export, is released with it. Nothing is deleted or retried.
  if(['inspect-cancel','cancel-run'].includes(action)){
   if(!valid(b.sourceId)||!valid(b.instance)||typeof b.runId!=='string'||!/^[-a-f0-9]{36}$/.test(b.runId))fail('Invalid backup run',400);
   const source=await getSourceStore().get(b.sourceId);
   const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
   if(source?.type!=='incus'||!b.expectedSource||source.apiUrl!==b.expectedSource.apiUrl||pin(source.fingerprint)!==pin(b.expectedSource.fingerprint))fail('Source identity changed. Refresh.');
   const store=getBackupStore(),run=(await store.listRuns({sourceId:source.id,instance:b.instance,limit:500})).find(r=>r.id===b.runId);if(!run)fail('Backup run unavailable',404);
   const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
   const digest=hash({runId:b.runId,revision:b.revision,confirmName:b.confirmName,note:b.note});
   if(action==='cancel-run'&&run.cancellation?.requestId===b.requestId&&run.cancellation.username===user.username){if(run.cancellation.digest!==digest)fail('Cancel request ID conflict');return res.json({id:run.id,status:run.status,lockReleased:run.cancellation.lockReleased===true});}
   if(!cancellable(run,engineStartedAt))fail(['running','queued'].includes(run.status)?'This run is still in progress in the engine. It ends by itself; refresh later.':'This run has already finished. Refresh.');
   if((await store.listRestores()).some(r=>r.status==='running'))fail('A recovery import is running; cancel after it ends');
   const lease=(await store.getBackupSafety()).lease||null,forThis=!!lease&&lease.sourceId===run.sourceId&&lease.instance===run.instance;
   if(forThis&&backupSafety&&!(await backupSafety.status()).blocked)fail('An export for this instance is running in the engine now. Wait for it to end.');
   const raw=await getSourceStore().getRaw(source.id),client=incusClientFactory({...source,...decryptSecret(raw.credEnc,getAnvilonixSecret())});
   if(await instanceOperationActive(client,b.instance))fail('Incus still shows a backup or other operation for this instance. Wait for it to end, or cancel it in Incus, then try again.');
   const runRevision=hash(run),revision=hash({runRevision,source:{id:source.id,apiUrl:source.apiUrl,fingerprint:pin(source.fingerprint)},leaseId:lease?.id||null});
   const lock=forThis?{state:'this-instance',startedAt:lease.startedAt,host:lease.observation?.host||null}:lease?{state:'other-instance',instance:lease.instance}:{state:'none'};
   if(action==='inspect-cancel')return res.json({id:run.id,instance:run.instance,recordedStatus:run.status,interrupted:run.status!=='needs-review',startedAt:run.startedAt||run.timestamp||null,safetyReason:run.safetyReason||null,revision,observation:{noActiveSourceOperation:true},lock});
   if(b.confirmName!==run.instance||typeof b.requestId!=='string'||!/^[-a-zA-Z0-9]{16,80}$/.test(b.requestId)||typeof b.note!=='string'||b.note.trim().length<10||b.note.length>500)fail('Confirm the instance and provide a 10–500 character reason',400);
   if(b.revision!==revision)fail('Backup run or lock changed. Inspect again.');
   const cancelled=await store.cancelRun({id:run.id,revision:runRevision,requestId:b.requestId,username:user.username,note:b.note.trim(),digest,engineStartedAt,leaseId:forThis?lease.id:null});
   console.info(JSON.stringify({audit:'backup-run-cancelled',runId:cancelled.id,sourceId:source.id,instance:run.instance,username:user.username,previousStatus:cancelled.cancellation.previousStatus,lockReleased:cancelled.cancellation.lockReleased}));
   return res.json({id:cancelled.id,status:cancelled.status,lockReleased:cancelled.cancellation.lockReleased});
  }
  if(['inspect-run','review-run'].includes(action)){
   if(!valid(b.sourceId)||!valid(b.instance)||typeof b.runId!=='string'||!/^[-a-f0-9]{36}$/.test(b.runId))fail('Invalid backup run',400);
   const source=await getSourceStore().get(b.sourceId);
   const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
   if(source?.type!=='incus'||!b.expectedSource||source.apiUrl!==b.expectedSource.apiUrl||pin(source.fingerprint)!==pin(b.expectedSource.fingerprint))fail('Source identity changed. Refresh.');
   const store=getBackupStore(),run=(await store.listRuns({sourceId:source.id,instance:b.instance,limit:500})).find(r=>r.id===b.runId);if(!run)fail('Backup run unavailable',404);
   const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
   const digest=hash({runId:b.runId,revision:b.revision,confirmName:b.confirmName,note:b.note});
   if(action==='review-run'&&run.interruptionReview?.requestId===b.requestId&&run.interruptionReview.username===user.username){if(run.interruptionReview.digest!==digest)fail('Review request ID conflict');return res.json({id:run.id,status:run.status,reviewed:true});}
   if(!['running','queued'].includes(run.status)||!Number.isFinite(Date.parse(run.startedAt||run.timestamp))||Date.parse(run.startedAt||run.timestamp)>=engineStartedAt)fail('Only interrupted runs from an earlier engine may be reviewed');
   const safety=await store.getBackupSafety();if(safety.lease||(await store.listRestores()).some(r=>r.status==='running'))fail('An active or uncertain operation prevents interruption review');
   const raw=await getSourceStore().getRaw(source.id),client=incusClientFactory({...source,...decryptSecret(raw.credEnc,getAnvilonixSecret())});
   if(await instanceOperationActive(client,b.instance))fail('A source backup or instance operation is active or unconfirmed');
   const runRevision=hash(run),revision=hash({runRevision,source:{id:source.id,apiUrl:source.apiUrl,fingerprint:pin(source.fingerprint)}}),observation={noActiveSourceOperation:true,noSafetyLease:true,historicalOutcome:'unknown'};
   if(action==='inspect-run')return res.json({id:run.id,instance:run.instance,recordedStatus:run.status,startedAt:run.startedAt,revision,observation});
   if(b.confirmName!==run.instance||typeof b.requestId!=='string'||!/^[-a-zA-Z0-9]{16,80}$/.test(b.requestId)||typeof b.note!=='string'||b.note.trim().length<10||b.note.length>500)fail('Confirm the instance and provide a 10–500 character review note',400);
   if(b.revision!==revision)fail('Backup run changed. Inspect again.');
   const reviewed=await store.reviewInterruptedRun({id:run.id,revision:runRevision,requestId:b.requestId,username:user.username,note:b.note.trim(),digest,engineStartedAt});
   return res.json({id:reviewed.id,status:reviewed.status,reviewed:true,observation});
  }
  if(!valid(b.sourceId)||!valid(b.instance)||!['full','system'].includes(b.scope)||typeof b.includeSnapshots!=='boolean')fail('Invalid backup resource or coverage',400);
  const source=await getSourceStore().get(b.sourceId);
  if(source?.type!=='incus'||!b.expectedSource||source.apiUrl!==b.expectedSource.apiUrl||source.fingerprint.replace(/[:\s]/g,'').toLowerCase()!==String(b.expectedSource.fingerprint).replace(/[:\s]/g,'').toLowerCase())fail('Source identity changed. Refresh.');
  const destination=b.destination||{mode:'local'};
  if(!['local','target','s3'].includes(destination.mode)||(destination.mode!=='local'&&!valid(destination.targetId)))fail('Choose local storage or local plus an off-site target',400);
  const store=getBackupStore(),target=destination.mode!=='local'?await store.getRawTarget(destination.targetId):null;
  if(destination.mode==='target'&&(!target||!['s3','sftp'].includes(target.type)))fail('Off-site target unavailable');
  if(destination.mode==='s3'&&target?.type!=='s3')fail('S3 only requires an S3-compatible target',400);
  const targetRevision=target?s3Identity(target):null;
  const digest=createHash('sha256').update(JSON.stringify({sourceId:b.sourceId,instance:b.instance,scope:b.scope,includeSnapshots:b.includeSnapshots,archiveLimitGiB:b.archiveLimitGiB??null,destination,revision:b.revision,acknowledgeExcludedData:b.acknowledgeExcludedData===true})).digest('hex');
  if(action==='apply'){
   if(b.confirmName!==b.instance||typeof b.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId)||typeof b.revision!=='string')fail('Review and confirm the exact instance name',400);
   const prior=await store.getWorkspaceBackupRequest(user.username,b.requestId);if(prior){if(prior.digest!==digest)fail('Request ID conflict');return res.json({id:prior.id,reused:true});}
  }
  const raw=await getSourceStore().getRaw(source.id),cred=decryptSecret(raw.credEnc,getAnvilonixSecret()),privateSource={...source,...cred},client=incusClientFactory(privateSource);
  const options={scope:b.scope,includeSnapshots:b.includeSnapshots,archiveLimitGiB:b.archiveLimitGiB??null,destinationMode:destination.mode},review=await reviewCoverage({source,instance:b.instance,client,...options});
  if(destination.mode==='s3'){const probe=makeS3Storage(target,decryptSecret(target.secretEnc,getAnvilonixSecret()));try{await probe.test();}catch{fail('S3 bucket read check failed');}finally{probe.close();}}
  const coverageRevision=review.revision;
  if(destination.mode==='s3')review.revision=createHash('sha256').update(review.revision+JSON.stringify({destination,targetRevision})).digest('hex');
  if(action==='preview')return res.json(review);
  if(review.revision!==b.revision)fail('Disk, snapshot or source configuration changed. Review again.');
  if(review.disks.some(d=>!d.included)&&b.acknowledgeExcludedData!==true)fail('Confirm that attached application data is excluded',400);
  if(!review.canStart)fail(review.blockers.join(' '));
  const saved=await store.recordWorkspaceBackup({username:user.username,requestId:b.requestId,digest,run:{sourceId:source.id,instance:b.instance,startedAt:new Date().toISOString(),status:'queued',bytes:0,name:'',destination,coverage:{...options,excludedVolumes:review.disks.filter(d=>!d.included).map(d=>d.name),includedVolumes:review.disks.filter(d=>d.included).map(d=>d.name),boundBytes:review.boundBytes}}});
  res.status(202).json({id:saved.id,status:saved.status||'queued',reused:saved.reused===true});if(saved.reused)return;
  void (async()=>{
   try{
    const result=await runExport({runId:saved.id,source:privateSource,instance:b.instance,client,storageTarget,openBackupStream,portable:false,destinationMode:destination.mode,target,secret:target?decryptSecret(target.secretEnc,getAnvilonixSecret()):null,coverageReview:{...options,revision:coverageRevision,boundBytes:review.boundBytes},onStart:()=>store.updateRun(saved.id,{status:'running'})});
    let remoteStatus='',remoteError='';if(target&&destination.mode!=='s3'){try{await copyToRemote({sourceId:source.id,instance:b.instance,backupName:result.name,storageTarget,remoteUploader:makeUploader(target,decryptSecret(target.secretEnc,getAnvilonixSecret()))});remoteStatus='success';}catch{remoteStatus='failed';remoteError='Off-site copy failed; local archive retained.';}}
    await store.updateRun(saved.id,{...result,status:'success',remoteStatus:destination.mode==='s3'?'success':remoteStatus,remoteError,finishedAt:new Date().toISOString()});
   }catch(e){
    const status=e.backupDeferred?'deferred':e.backupUncertain?'needs-review':'failed';
    // Keep the underlying reason: the safety wrapper's message alone ("outcome needs inspection") hides it.
    const cause=String((e.backupUncertain?e.cause?.message:e.message)||'').slice(0,300);
    const error=`Reviewed backup did not complete${cause?`: ${cause}`:'. Inspect its diagnostics.'}`;
    await store.updateRun(saved.id,{status,safetyReason:e.safeReason||(e.backupDeferred||e.backupUncertain?e.message:null),error,finishedAt:new Date().toISOString()});
    if(notifyFailure&&status!=='deferred')await notifyFailure({sourceId:source.id,instance:b.instance,status,error:`Manual backup by ${user.username}: ${cause||e.message}`}).catch(()=>{});
   }
  })().catch(()=>{});
 }));
 router.use((e,req,res,next)=>res.status(e.expose?e.statusCode:502).json({error:e.expose?e.message:'Backup review unavailable. Refresh before retrying.'}));return router;
}
