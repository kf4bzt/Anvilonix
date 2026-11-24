import { randomUUID } from 'node:crypto';
import { waitForInstanceOperationsToEnd } from './incusOperations.js';
const GiB=1024**3;
export const backupSafetyPolicy={maxConcurrent:1,maxQueued:20,cooldownSeconds:60,minHeadroomBytes:2*GiB,minHeadroomFraction:0.15,maxLoadPerThread:0.8,retryMinutes:15};
// Incus reports the one-minute load as resources.load.average1min (json tag). Older code
// and fixtures used the Go field name Average1Min, which Incus never sends; accept both.
export const loadAverage1Min=r=>r?.load?.average1min??r?.load?.Average1Min;
export const deferred=message=>Object.assign(new Error(message),{backupDeferred:true});
// Incus reports used memory rather than Linux MemAvailable. Headroom is a
// conservative total-used estimate; cache-heavy hosts can be deferred too.
export function assessHost(resources){
 const total=resources?.memory?.total,used=resources?.memory?.used,threads=resources?.cpu?.total,load=loadAverage1Min(resources);
 if(![total,used,threads,load].every(v=>typeof v==='number'&&Number.isFinite(v))||total<=0||used<0||used>total||threads<=0||load<0)throw deferred('Host memory/load metrics unavailable; export not started');
 const headroom=total-used,required=Math.max(backupSafetyPolicy.minHeadroomBytes,total*backupSafetyPolicy.minHeadroomFraction);
 if(headroom<required)throw deferred('Host memory headroom below 15% or 2 GiB reserve; export not started');
 if(load/threads>backupSafetyPolicy.maxLoadPerThread)throw deferred('Host one-minute load exceeds 0.8 per CPU thread; export not started');
 return {headroomBytes:headroom,requiredBytes:required,loadPerThread:load/threads};
}
// Incus versions with dependent-volume backups include these disks by default.
// Until their capacity and recovery scope are reviewed, do not dispatch an
// unexpectedly large export or silently exclude application data.
function requireReviewedStorageScope(instance){
 const devices=instance.expanded_devices||instance.devices||{};
 if(Object.values(devices).some(d=>d?.type==='disk'&&d.path!=='/'&&d.pool&&d.source))throw deferred('Attached custom storage requires backup scope and capacity review; export not started');
}
export async function preflightIncus({client,instance,reviewedStorage=false}){
 let inst,resources;
 try{inst=await client.getInstance(instance);resources=await client.getResources(inst.location||'');}
 catch{throw deferred('Cannot verify the instance host resource headroom; export not started');}
 if(!reviewedStorage)requireReviewedStorageScope(inst);
 const metrics=assessHost(resources);
 let current;try{current=await client.getInstance(instance);}catch{throw deferred('Cannot recheck instance placement; export not started');}
 if(!reviewedStorage)requireReviewedStorageScope(current);
 if(current.location!==inst.location)throw deferred('Instance moved during resource check; export not started');
 return {host:inst.location||'Standalone',...metrics};
}
// One queue per single-replica engine. A persisted lease prevents restart from
// silently replaying an export whose remote outcome is unknown. Never expire it.
export function createBackupSafety({store,checkStorage,reviewCoverage,clock=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),cooldownMs=60000,settleTimeoutMs=15*60000,settleIntervalMs=5000}){
 let tail=Promise.resolve(),waiting=0,activeId=null;
 return {
  async run({source,instance,client,coverageReview,resourceReview,destinationMode,onStart,onPhase=async()=>{},onHost=async()=>{}},work){
   if(waiting>=backupSafetyPolicy.maxQueued)throw deferred('Backup queue is full; export not started');
   waiting++;const previous=tail;let release;tail=new Promise(r=>{release=r;});
   try{
    await onPhase('queued');
    await previous;
    let state=await store.getBackupSafety();
    if(state.lease)throw deferred('An earlier export needs operator inspection; queue is blocked');
    const delay=Math.max(0,(state.nextAllowedAt||0)-clock());if(delay){await onPhase('cooldown');await sleep(delay);}
    if((await store.listRestores()).some(r=>r.status==='running'))throw deferred('Recovery import is active; export not started');
    await onPhase('preflight');
    if(checkStorage&&destinationMode!=='s3')await checkStorage();
    if(destinationMode==='s3'&&!coverageReview&&!resourceReview)throw deferred('S3 streaming requires a current coverage review');
    const verifyCoverage=async()=>{
     if(resourceReview){await resourceReview.verify();return;}
     if(!coverageReview)return;
     if(source.type==='docker'||!reviewCoverage)throw deferred('Reviewed backup coverage unavailable; export not started');
     const plan=await reviewCoverage({source,instance,client,scope:coverageReview.scope,includeSnapshots:coverageReview.includeSnapshots,archiveLimitGiB:coverageReview.archiveLimitGiB,destinationMode});
     if(!plan.canStart||plan.revision!==coverageReview.revision)throw deferred('Backup coverage or capacity changed. Review again; export not started');
    };
    await verifyCoverage();
    const observation=resourceReview?await resourceReview.host():source.type==='docker'?{host:'Docker host; resource preflight unavailable'}:await preflightIncus({client,instance,reviewedStorage:!!coverageReview});
    await verifyCoverage();
    const id=randomUUID();
    await store.claimBackupExport({id,sourceId:source.id,instance,startedAt:new Date(clock()).toISOString(),observation});
    activeId=id;
    try{
     if(onStart)await onStart();
     await onHost(observation);
     const result=await work();
     await store.finishBackupExport(id,clock()+cooldownMs);
     activeId=null;
     return result;
    }catch(error){
     // This engine stopped the transfer itself (over its transfer limit, or the
     // deadline): ask Incus whether the export has ended. Only a confirmed end
     // releases the lock; the run is then a plain failure.
     if(error?.localStop&&source.type==='incus'&&client){
      await onPhase('incus-check').catch(()=>{});
      if(await waitForInstanceOperationsToEnd(client,instance,{timeoutMs:settleTimeoutMs,intervalMs:settleIntervalMs,sleep,clock})){
       await store.finishBackupExport(id,clock()+cooldownMs);
       activeId=null;
       console.info(JSON.stringify({audit:'backup-stopped-lock-released',sourceId:source.id,instance,reason:error.stopReason}));
       const message=`Export stopped: ${error.stopReason}. Incus confirmed no export is running; the queue stays open.`;
       throw Object.assign(new Error(message),{cause:error,safeReason:message});
      }
     }
     // Once dispatched, a network error is not proof that Incus stopped work.
     // Retain the lease even after restart; do not launch another heavy export.
     activeId=null;
     // safeReason is written by this engine (no remote error text), so it can be shown in history.
     if(error?.localStop){const message=`Export stopped: ${error.stopReason}. Incus still showed an export running after ${Math.round(settleTimeoutMs/60000)} minutes; further exports are blocked until it is checked`;throw Object.assign(new Error(message),{backupUncertain:true,cause:error,safeReason:message});}
     throw Object.assign(new Error('Export outcome needs inspection; further exports are blocked'),{backupUncertain:true,cause:error});
    }
   }finally{waiting--;release();}
  },
  async status(){const state=await store.getBackupSafety();return {policy:backupSafetyPolicy,queued:Math.max(0,waiting-(activeId?1:0)),blocked:!!state.lease&&!activeId,active:state.lease?{leaseId:state.lease.id,sourceId:state.lease.sourceId,instance:state.lease.instance,startedAt:state.lease.startedAt,host:state.lease.observation?.host}:null,nextAllowedAt:state.nextAllowedAt?new Date(state.nextAllowedAt).toISOString():null,lastRelease:state.releases?.[0]||null};},
  // A lock this process holds belongs to a running export and is never released here.
  async release({leaseId,username,note}){
   const state=await store.getBackupSafety();
   if(state.lease&&state.lease.id===activeId)throw Object.assign(new Error('That export is still running in this process; it releases the lock itself when it ends'),{statusCode:409,expose:true});
   const release=await store.releaseBackupSafety({leaseId,username,note,at:new Date(clock()).toISOString()});
   console.info(JSON.stringify({audit:'backup-lock-released',...release}));
   return release;
  }
 };
}
