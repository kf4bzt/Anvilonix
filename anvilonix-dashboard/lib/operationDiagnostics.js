const text=v=>typeof v==='string'?v.slice(0,2000):'';
const stamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
const statuses=['queued','running','succeeded','needs-attention'];
const declarationLabel=j=>['create-topology-service','update-topology-service','delete-topology-service'].includes(j.kind)&&typeof j.intent?.declarationLabel==='string'?j.intent.declarationLabel.slice(0,80):'';
const categories=['timeout','not-found','authorization','review-conflict','validation','rate-limit','upstream','unknown'];
export function operationFailure(error){
  const raw=error?.upstreamStatus??error?.status??error?.statusCode,httpStatus=Number.isInteger(raw)&&raw>=100&&raw<=599?raw:null;
  const category=['TimeoutError','AbortError'].includes(error?.name)||[408,504].includes(httpStatus)?'timeout':httpStatus===404?'not-found':[401,403].includes(httpStatus)?'authorization':[409,412].includes(httpStatus)?'review-conflict':[400,422].includes(httpStatus)?'validation':httpStatus===429?'rate-limit':httpStatus>=500?'upstream':'unknown';
  return {category,httpStatus};
}
export function operationSummary(job){
  const failure=job.failure&&categories.includes(job.failure.category)?{category:job.failure.category,httpStatus:Number.isInteger(job.failure.httpStatus)&&job.failure.httpStatus>=100&&job.failure.httpStatus<=599?job.failure.httpStatus:null}:null;
  return {...(declarationLabel(job)?{declarationLabel:declarationLabel(job)}:{}),id:text(job.id),kind:text(job.kind),serverId:text(job.serverId),instanceName:text(job.instanceName),username:text(job.username),status:statuses.includes(job.status)?job.status:'unknown',message:text(job.message),deployedAt:stamp(job.deployedAt),startedAt:stamp(job.startedAt),finishedAt:stamp(job.finishedAt),reconciled:job.reconciled===true,reconciledAt:stamp(job.reconciledAt),failure};
}
export function operationHistory(jobs,{status='all',query='',page='0'}={}){
  if((status!=='all'&&!statuses.includes(status))||typeof query!=='string'||query.length>128||typeof page!=='string'||!/^\d{1,4}$/.test(page))throw Object.assign(new Error('Invalid operation history filter'),{statusCode:400,expose:true});
  const term=query.trim().toLowerCase(),rows=jobs.filter(j=>(status==='all'||j.status===status)&&(!term||[j.kind,j.instanceName,j.username,declarationLabel(j)].some(v=>typeof v==='string'&&v.toLowerCase().includes(term)))).sort((a,b)=>(Date.parse(b.deployedAt)||0)-(Date.parse(a.deployedAt)||0));
  const index=Number(page),pageSize=25;
  return {items:rows.slice(index*pageSize,(index+1)*pageSize).map(operationSummary),page:index,pageSize,total:rows.length,hasNext:(index+1)*pageSize<rows.length};
}
function snapshotIntent(job){
  const intent=job.intent;
  return job.kind==='create-snapshot'&&typeof job.serverId==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(job.serverId)&&!job.serverId.includes('..')&&typeof job.instanceName==='string'&&/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(job.instanceName)&&typeof intent?.snapshotName==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(intent.snapshotName)&&!intent.snapshotName.includes('..')&&typeof intent.expectedUuid==='string'&&intent.expectedUuid.length>0&&intent.expectedUuid.length<=128;
}
function binding(job,registry){
  const target=Array.isArray(registry)&&registry.find(s=>s.id===job.serverId);
  if(!target)return {state:'unavailable',name:''};
  if(!job.connection?.apiUrl||!job.connection?.fingerprint)return {state:'unrecorded',name:text(target.name)};
  return {state:target.apiUrl===job.connection.apiUrl&&target.fingerprint===job.connection.fingerprint?'matches':'changed',name:text(target.name)};
}
export function operationDetail(job,registry){
  const connection=binding(job,registry),supported=snapshotIntent(job);
  return {...operationSummary(job),connectionName:connection.name,connectionState:connection.state,snapshotName:supported?job.intent.snapshotName:null,canInspectSnapshot:!!supported&&connection.state==='matches'&&!['queued','running'].includes(job.status)};
}
export async function observeSnapshot(job,{registry,request,now=Date.now()}){
  const result=(state,message,extra={})=>({state,message,checkedAt:new Date(now).toISOString(),...extra});
  if(!snapshotIntent(job))return result('unsupported','This record does not contain a reviewed snapshot name and instance identity. Older attempts cannot be checked automatically. Inspect the instance snapshot list.');
  if(['queued','running'].includes(job.status))return result('active','This operation is still queued or running. Wait for it to finish before inspecting its outcome.');
  const connection=binding(job,registry);
  if(connection.state!=='matches')return result(connection.state==='changed'?'connection-changed':'unavailable','The original connection cannot be verified. No instance snapshot check was performed.');
  const base=`/api/servers/${encodeURIComponent(job.serverId)}/instances/${encodeURIComponent(job.instanceName)}`,options={timeoutMs:15000};
  try{
    const current=await request(base,options);
    if(current?.name!==job.instanceName||current.config?.['volatile.uuid']!==job.intent.expectedUuid)return result('instance-replaced','The current instance does not match the recorded identity. Its snapshots were not attributed to this attempt.');
    const inventory=await request(base+'/snapshots',options);
    if(!Array.isArray(inventory?.snapshots))return result('unavailable','Complete snapshot inventory was not returned. No outcome was inferred.');
    const after=await request(base,options);
    if(after?.name!==job.instanceName||after.config?.['volatile.uuid']!==job.intent.expectedUuid)return result('instance-replaced','The instance changed while its snapshots were being read. No outcome was inferred.');
    const rows=inventory.snapshots.filter(s=>s?.name===job.intent.snapshotName||s?.name===job.instanceName+'/'+job.intent.snapshotName);
    if(rows.length>1)return result('unavailable','Snapshot names are ambiguous. Inspect the inventory manually.');
    if(!rows.length)return result('snapshot-not-found','The reviewed snapshot is not currently listed. This does not prove the attempt never ran. An Incus operation may still be active, or the snapshot may have expired or been removed. The historical status is unchanged.');
    const s=rows[0],createdAt=stamp(s.createdAt),startedAt=stamp(job.startedAt);
    return result('snapshot-present','A matching snapshot is currently listed on the recorded instance. Presence alone does not confirm completion or prove which attempt created it. The historical status is unchanged.',{snapshot:{name:job.intent.snapshotName,createdAt,expiresAt:stamp(s.expiresAt),stateful:typeof s.stateful==='boolean'?s.stateful:null},appearsOlder:!!createdAt&&!!startedAt&&Date.parse(createdAt)<Date.parse(startedAt)-300000});
  }catch{return result('unavailable','The instance or snapshot inventory could not be read. No outcome was inferred and no action was retried.');}
}
