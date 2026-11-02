import {discoverPostgresArchives,createPostgresGuest,reviewPostgres,exportPostgres,databaseHash,databaseFail as fail} from '../lib/postgresBackup.js';
import {s3Identity} from '../lib/storageTargets/s3.js';
import {decryptSecret} from '../lib/secretBox.js';
import {preflightIncus} from '../lib/backupSafety.js';
import {createRunDiagnostics} from '../lib/backupDiagnostics.js';
export const publicDatabaseArchive=r=>({id:r.id,instance:r.instance,database:r.database,member:r.member,postgresVersion:r.postgresVersion,targetId:r.targetId,status:r.status,bytes:r.bytes,createdAt:r.createdAt,verifiedAt:r.verifiedAt,key:r.key,sha256:r.sha256,restoreValidated:false,discovered:r.discovered===true,originalSourceId:r.sourceId});
export async function workspaceDatabases({action,b,res,source,privateSource,client,store,user,currentSource,backupSafety,collectHost,getSecret,makeStorage,engineStartedAt,guestFactory=createPostgresGuest,review=reviewPostgres,exportDatabase=exportPostgres}){
 if(action==='database-list'){
  const instances=(await client.listInstances()).filter(i=>i.status==='Running').slice(0,2000).map(i=>({name:i.name,type:i.type,member:i.location||''}));
  const exports=(await store.listRuns({limit:500})).filter(r=>r.resourceKind==='postgresql-database'&&r.sourceId===source.id).slice(0,100).map(r=>({id:r.id,instance:r.resource.instance,database:r.resource.database,status:['queued','running'].includes(r.status)&&Date.parse(r.startedAt)<engineStartedAt?'needs-review':r.status,phase:r.diagnostics?.phase,bytes:r.bytes}));
  const archives=(await store.listS3DatabaseArchives()).filter(r=>(r.catalogSourceId||r.sourceId)===source.id).slice(0,100).map(r=>({...publicDatabaseArchive(r),status:r.status==='exporting'&&Date.parse(r.createdAt)<engineStartedAt?'needs-review':r.status}));return res.json({instances,exports,archives});
 }
 const target=await store.getRawTarget(b.targetId);if(target?.type!=='s3')fail('Choose an S3 destination',400);const targetIdentity=s3Identity(target),secret=getSecret(target),guest=guestFactory(privateSource),intent={client,guest,source,instance:b.instance,database:b.database,archiveLimitGiB:b.archiveLimitGiB,target};
 if(action==='database-discover')return res.json(await discoverPostgresArchives({store,target,secret,sourceId:source.id,makeStorage}));
 const digest=databaseHash({kind:'postgresql-database',sourceId:source.id,instance:b.instance,database:b.database,targetId:b.targetId,limit:b.archiveLimitGiB,revision:b.revision});
 if(action==='database-apply'){
  if(b.confirmName!==b.database||typeof b.requestId!=='string'||!/^[A-Za-z0-9-]{16,80}$/.test(b.requestId))fail('Confirm the database name after reviewing the export',400);
  const prior=await store.getWorkspaceBackupRequest(user.username,b.requestId);if(prior){if(prior.digest!==digest)fail('Request ID conflict');return res.json({id:prior.id,reused:true});}
 }
 const plan=await review(intent);await preflightIncus({client,instance:b.instance,reviewedStorage:true});const probe=makeStorage(target,secret);try{await probe.test();}finally{probe.close();}
 if(action==='database-preview'){const {identity,...safe}=plan;return res.json(safe);}
 if(b.revision!==plan.revision)fail('Database identity, instance or destination changed. Review again.');
 const saved=await store.recordWorkspaceBackup({username:user.username,requestId:b.requestId,digest,run:{resourceKind:'postgresql-database',resource:{instance:b.instance,database:b.database,member:plan.member},sourceId:source.id,instance:'database-'+b.instance,startedAt:new Date().toISOString(),status:'queued',destination:{mode:'s3',targetId:target.id}}});
 res.status(saved.reused?200:202).json({id:saved.id,status:saved.status||'queued',reused:saved.reused===true});if(saved.reused)return;
 const verify=async()=>{await currentSource();const t=await store.getRawTarget(target.id);if(!t||s3Identity(t)!==targetIdentity||(await review(intent)).revision!==plan.revision)fail('PostgreSQL review changed before export');};
 const diagnostics=createRunDiagnostics({store,runId:saved.id,collectHost});
 void(async()=>{try{
  const result=await backupSafety.run({source:privateSource,instance:b.instance,client,destinationMode:'s3',resourceReview:{verify,host:()=>preflightIncus({client,instance:b.instance,reviewedStorage:true})},onStart:()=>store.updateRun(saved.id,{status:'running'}),onHost:observation=>diagnostics.start({source:privateSource,instance:b.instance,client,host:observation.host}),onPhase:diagnostics.phase},()=>exportDatabase({source:privateSource,guest,plan,target,secret,store,runId:saved.id,verify,onPhase:diagnostics.phase,makeStorage}));
  await store.updateRun(saved.id,{...result,status:'success',finishedAt:new Date().toISOString()});
 }catch(e){await store.updateRun(saved.id,{status:e.backupDeferred?'deferred':e.backupUncertain?'needs-review':'failed',finishedAt:new Date().toISOString(),error:'Database export did not complete. Inspect its catalog record, private guest staging directory and backup safety state.'});}
 finally{await diagnostics.stop();}})().catch(()=>{});
}
