import {createRunDiagnostics} from './backupDiagnostics.js';
import {assessHost} from './backupSafety.js';
import {performVolumeBackup} from './volumeS3.js';
export async function runVolumeExport({store,runId,collectHost,backupSafety,source,client,plan,intent,target,secret,verify,makeStorage,scheduled=false,exportVolume=performVolumeBackup}) {
 const diagnostics=createRunDiagnostics({store,runId,collectHost});
 try{
  const result=await backupSafety.run({source,instance:'volume-'+plan.resource.name,client,destinationMode:'s3',resourceReview:{verify,host:async()=>({host:intent.member||'Standalone',...assessHost(await client.getResources(intent.member))})},onStart:()=>store.updateRun(runId,{status:'running'}),onHost:observation=>diagnostics.start({source,client,resource:plan.resource,host:observation.host}),onPhase:diagnostics.phase},()=>exportVolume({source,review:plan,target,secret,store,runId,makeStorage,scheduled,onPhase:diagnostics.phase}));
  await store.updateRun(runId,{...result,status:'success',remoteStatus:'success',finishedAt:new Date().toISOString()});return result;
 }catch(e){await store.updateRun(runId,{status:e.backupDeferred?'deferred':e.backupUncertain?'needs-review':'failed',finishedAt:new Date().toISOString(),error:'Volume export did not complete. Inspect the recorded archive and safety state.'});throw e;}
 finally{await diagnostics.stop();}
}
