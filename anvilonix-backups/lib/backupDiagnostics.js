import { loadAverage1Min } from './backupSafety.js';
// Bounded, allowlisted evidence. Never persist upstream errors or credentials.
const phases=new Set(['database-export','s3-upload','s3-verify','s3-stored','queued','cooldown','preflight','export','download','source-cleanup','local-stored','offsite-copy','offsite-copied','offsite-failed','success','failed','deferred','needs-review','incus-check','export-drain']);
const number=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
export function diagnosticEntry(entry){
 const at=typeof entry.at==='string'&&Number.isFinite(Date.parse(entry.at))?entry.at:new Date().toISOString();
 if(entry.kind==='phase'&&phases.has(entry.phase))return {kind:'phase',at,phase:entry.phase};
 if(entry.kind!=='sample')return null;
 return {kind:'sample',at,host:String(entry.host||'Unknown').slice(0,128),state:['ok','pressure','unavailable','moved'].includes(entry.state)?entry.state:'unavailable',headroomBytes:number(entry.headroomBytes),requiredBytes:number(entry.requiredBytes),loadPerThread:number(entry.loadPerThread),collectorState:['connected','unavailable','not-configured'].includes(entry.collectorState)?entry.collectorState:'not-configured',cpuPercent:number(entry.cpuPercent),ioWaitPercent:number(entry.ioWaitPercent),memoryAvailableBytes:number(entry.memoryAvailableBytes),cpuPressure:number(entry.cpuPressure),memoryPressure:number(entry.memoryPressure),ioPressure:number(entry.ioPressure),disks:(Array.isArray(entry.disks)?entry.disks:[]).slice(0,32).map(d=>({name:String(d.name||'').slice(0,64),awaitMs:number(d.awaitMs),busyPercent:number(d.busyPercent),inFlight:number(d.inFlight)}))};
}
export function appendDiagnostic(existing,entry){
 const e=diagnosticEntry(entry);if(!e)return existing;
 const d=existing||{version:1,events:[],samples:[],sampleCount:0,unavailableCount:0,pressureCount:0,minHeadroomBytes:null,maxLoadPerThread:null};
 if(e.kind==='phase'){d.events.push(e);d.events=d.events.slice(-64);d.phase=e.phase;}
 else{
  d.host=e.host;d.sampleCount++;if(e.state==='unavailable'||e.state==='moved')d.unavailableCount++;if(e.state==='pressure')d.pressureCount++;
  if(e.headroomBytes!==null)d.minHeadroomBytes=d.minHeadroomBytes===null?e.headroomBytes:Math.min(d.minHeadroomBytes,e.headroomBytes);
  if(e.loadPerThread!==null)d.maxLoadPerThread=d.maxLoadPerThread===null?e.loadPerThread:Math.max(d.maxLoadPerThread,e.loadPerThread);
  d.samples.push(e);if(d.samples.length>120){d.samples.splice(10,1);d.truncated=true;}
 }
 return d;
}
export function publicDiagnostics(d){
 if(!d)return null;
 return {version:1,host:String(d.host||'Not observed').slice(0,128),phase:phases.has(d.phase)?d.phase:null,sampleIntervalSeconds:15,sampleCount:number(d.sampleCount)||0,unavailableCount:number(d.unavailableCount)||0,pressureCount:number(d.pressureCount)||0,minHeadroomBytes:number(d.minHeadroomBytes),maxLoadPerThread:number(d.maxLoadPerThread),truncated:d.truncated===true,events:(Array.isArray(d.events)?d.events:[]).slice(-64).map(diagnosticEntry).filter(e=>e?.kind==='phase'),samples:(Array.isArray(d.samples)?d.samples:[]).slice(-120).map(diagnosticEntry).filter(e=>e?.kind==='sample')};
}
export function createRunDiagnostics({store,runId,clock=()=>Date.now(),intervalMs=15000,setTimer=setInterval,clearTimer=clearInterval,collectHost=async()=>({collectorState:'not-configured'})}){
 let stopped=false,inflight=null,timer=null,warned=false,previousHost=null;
 async function record(entry){try{await store.appendBackupDiagnostic(runId,{...entry,at:new Date(clock()).toISOString()});}catch{if(!warned){warned=true;console.warn('[anvilonix-backups] diagnostics could not be persisted');}}}
 const phase=phase=>record({kind:'phase',phase});
 async function start({source,instance,client,host,resource}){
  if(source.type!=='incus'){await record({kind:'sample',host:'Docker host',state:'unavailable'});return;}
  async function sample(){
   if(inflight||stopped)return;
   inflight=(async()=>{
    try{
     const placement=resource?.kind==='custom-volume'?await client.getStorageVolume(resource.pool,'custom',resource.name,resource.standalone?'':resource.member):await client.getInstance(instance);
     const placementLocation=resource?(placement.location||(resource.standalone?'':resource.member)):placement.location;
     if((placementLocation||'Standalone')!==host){await record({kind:'sample',host,state:'moved'});return;}
     const r=await client.getResources(placementLocation||''),total=r?.memory?.total,used=r?.memory?.used,threads=r?.cpu?.total,load=loadAverage1Min(r);
     if([total,used,threads,load].some(v=>number(v)===null)||!total||used>total||!threads)throw Error('metrics unavailable');
     const headroomBytes=total-used,requiredBytes=Math.max(2*1024**3,total*0.15),loadPerThread=load/threads;
     const collected=await collectHost({source,host,before:previousHost});previousHost=collected.before||null;
     const metrics=collected.metrics||{};
     const pressure=headroomBytes<requiredBytes||loadPerThread>0.8||metrics.cpuPercent>90||metrics.memoryPressure>10||metrics.ioPressure>10;
     await record({kind:'sample',host,state:pressure?'pressure':'ok',headroomBytes,requiredBytes,loadPerThread,collectorState:collected.collectorState,...metrics});
    }catch{await record({kind:'sample',host,state:'unavailable'});}
   })();try{await inflight;}finally{inflight=null;}
  }
  await sample();timer=setTimer(()=>{void sample();},intervalMs);timer?.unref?.();
  return sample;
 }
 async function stop(){stopped=true;if(timer)clearTimer(timer);if(inflight)await inflight;}
 return {phase,start,stop};
}
