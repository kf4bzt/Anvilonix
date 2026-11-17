const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const text=(v,n=300)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,n):'';
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
const count=v=>Number.isSafeInteger(v)&&v>=0?v:0;
const num=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const list=(v,max)=>{if(!Array.isArray(v)||v.length>max)fail('Failure simulation response is unsupported or too large',502);return v;};
const outcomes=new Set(['needs-restore','direct','pinned','no-capacity','unknown','relocatable']);
const outcome=v=>outcomes.has(v)?v:'unknown';
const name=v=>typeof v==='string'&&v.length>0&&v.length<=253&&!/[\u0000-\u001f\u007f]/.test(v);
export function failureOptions(query={}){
 if(!name(query.member))fail('Select a host to simulate.');
 if(query.reservePercent!==undefined&&!(typeof query.reservePercent==='string'&&/^\d{1,2}$/.test(query.reservePercent)&&Number(query.reservePercent)<=50))fail('Memory reserve must be 0–50 percent.');
 if(query.includeInferred!==undefined&&!['true','false'].includes(query.includeInferred))fail('Select a valid inference option.');
 return{member:query.member,reservePercent:query.reservePercent??'10',includeInferred:query.includeInferred==='true'?'true':'false'};
}
const summary=s=>({displaced:count(s?.displaced),stopped:count(s?.stopped),relocatable:count(s?.relocatable),noCapacity:count(s?.noCapacity),needsRestore:count(s?.needsRestore),pinned:count(s?.pinned),unknown:count(s?.unknown),
 services:{affected:count(s?.services?.affected),down:count(s?.services?.down),recoverable:count(s?.services?.recoverable),unknown:count(s?.services?.unknown)}});
const quorum=q=>({status:['kept','lost','unknown','not-applicable'].includes(q?.status)?q.status:'unknown',databaseMembers:Number.isSafeInteger(q?.databaseMembers)?q.databaseMembers:null,surviving:Number.isSafeInteger(q?.surviving)?q.surviving:null});
// Project Control's model into a bounded browser shape; unknown values degrade to "unknown".
export function failureView(raw){
 if(raw?.schemaVersion!==1||raw.readOnly!==true||!name(raw.member))fail('Failure simulation response is unsupported',502);
 return{schemaVersion:1,readOnly:true,generatedAt:date(raw.generatedAt),snapshotAt:date(raw.snapshotAt),member:text(raw.member,253),standalone:raw.standalone===true,
  reservePercent:count(raw.reservePercent),includeInferred:raw.includeInferred===true,complete:raw.complete===true,
  incompleteSources:list(raw.incompleteSources,20).map(s=>({name:text(s?.name,40),status:text(s?.status,20)})),
  unknownPlacement:list(raw.unknownPlacement,300).map(v=>text(v,253)),survivors:list(raw.survivors,64).map(v=>text(v,253)),quorum:quorum(raw.quorum),summary:summary(raw.summary),
  workloads:list(raw.workloads,300).map(w=>({name:text(w?.name,253),status:text(w?.status,40),running:w?.running===true,outcome:outcome(w?.outcome),reason:text(w?.reason,500),pool:w?.pool?text(w.pool,253):null,
   demandBytes:num(w?.demandBytes),unbounded:w?.unbounded===true,placement:w?.placement?text(w.placement,253):null,
   ...(w?.recovery?{recovery:{latestBackupAt:date(w.recovery.latestBackupAt),lastRunStatus:text(w.recovery.lastRunStatus,20),remoteStatus:text(w.recovery.remoteStatus,20),ambiguous:w.recovery.ambiguous===true}}:{})})),
  survivorLoad:list(raw.survivorLoad,64).map(h=>({name:text(h?.name,253),known:h?.known===true,memoryTotal:num(h?.memoryTotal),memoryFreeBefore:num(h?.memoryFreeBefore),memoryFreeAfter:num(h?.memoryFreeAfter),
   placed:list(h?.placed??[],300).map(v=>text(v,253)),vcpuRatioAfter:num(h?.vcpuRatioAfter),vcpuWarning:h?.vcpuWarning===true})),
  services:list(raw.services,300).map(s=>({id:text(s?.id,128),label:text(s?.label,80),outcome:outcome(s?.outcome),evidence:text(s?.evidence,20),via:list(s?.via??[],300).map(v=>text(v,253))})),
  recovery:{status:['available','unmatched','unavailable'].includes(raw.recovery?.status)?raw.recovery.status:'unavailable',checkedAt:date(raw.recovery?.checkedAt)},
  uncertainties:list(raw.uncertainties,50).map(v=>text(v,500))};
}
export function readinessView(raw){
 if(raw?.schemaVersion!==1||raw.readOnly!==true)fail('Failure readiness response is unsupported',502);
 const members=list(raw.members,16).map(m=>({member:text(m?.member,253),quorum:quorum({status:m?.quorum}).status,complete:m?.complete===true,summary:summary(m?.summary)}));
 return{schemaVersion:1,readOnly:true,generatedAt:date(raw.generatedAt),snapshotAt:date(raw.snapshotAt),standalone:raw.standalone===true,complete:raw.complete===true,
  reservePercent:count(raw.reservePercent),members,worst:members.some(m=>m.member===raw.worst)?raw.worst:null};
}
const base=serverId=>'/api/servers/'+encodeURIComponent(serverId)+'/topology';
const upstream=async(task)=>{try{return await task();}catch(e){if(e.status===404&&!e.upstreamMessage)fail('Update Incus Control to use failure simulation.',409);if([400,404,503].includes(e.status))fail(e.upstreamMessage||'Failure simulation is unavailable.',e.status);throw e;}};
export async function readFailureSimulation(control,serverId,options){
 const q=new URLSearchParams(options);
 return failureView(await upstream(()=>control.request(base(serverId)+'/failure-simulation?'+q,{timeoutMs:30000})));
}
export async function readFailureReadiness(control,serverId){
 return readinessView(await upstream(()=>control.request(base(serverId)+'/failure-readiness',{timeoutMs:45000})));
}
