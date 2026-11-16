const text=v=>typeof v==='string'?v.slice(0,1000):'';
const percent=v=>Number.isFinite(v)&&v>=0&&v<=100?v:null;
const bytes=v=>Number.isFinite(v)&&v>=0?v:null;
const time=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
export const signalLabels={state:'Workload state',recovery:'Recovery',offsiteBackup:'Off-site backup',host:'Host health',storage:'Storage',network:'Networking',resources:'Resource pressure',maintenance:'Maintenance'};
export function confidenceView(raw){
  const i=raw?.infrastructure;
  if(!i||percent(i.score)===null||!Number.isInteger(i.workloadCount)||i.workloadCount<0||!Array.isArray(raw.workloads)||raw.workloads.length!==i.workloadCount||!Array.isArray(i.recommendations))throw Error('Invalid confidence response');
  const workloads=raw.workloads.slice(0,1000),count=i.workloadCount;
  if(count>1000)throw Error('Confidence inventory too large');
  const coverage=workloads.map(w=>percent(w?.confidence?.coverage));
  const signals=Object.entries(signalLabels).map(([key,label])=>({key,label,score:percent(i.categories?.[key]),availableCount:workloads.filter(w=>w?.confidence?.factors?.some(f=>f.key===key&&f.available===true)).length,workloadCount:count}));
  // Control's UI persists workload:category keys, rather than engine recommendation IDs.
  const recommendations=i.recommendations.slice(0,30).filter(r=>r&&typeof r==='object').map(r=>{
    const id=`${text(r.workload)||'workload'}:${text(r.category)||text(r.title)||text(r.text)||'recommendation'}`;
    if(id.length>300||/[\x00-\x1f\x7f]/.test(id))return null;
    return {id,workload:text(r.workload),signal:Object.hasOwn(signalLabels,r.signal)?r.signal:null,title:text(r.title),text:text(r.text),reason:text(r.reason),priority:['critical','high','medium','low'].includes(r.priority)?r.priority:'unknown',estimatedMinutes:bytes(r.estimatedMinutes),potentialGain:percent(r.potentialGain)};
  }).filter(Boolean);
  return {score:count?i.score:null,label:count?text(i.label):'No workloads',workloadCount:count,coverage:count&&coverage.every(v=>v!==null)?Math.round(coverage.reduce((a,b)=>a+b,0)/count):null,signals,recommendations,placementRisk:i.placementRisk?{message:text(i.placementRisk.message),member:text(i.placementRisk.member)}:null,evaluatedAt:time(i.evaluatedAt)};
}
export function healthView(raw){
  if(!raw||!Number.isFinite(raw.cpuThreads)||!Array.isArray(raw.pools))throw Error('Invalid health response');
  return {cpuThreads:raw.cpuThreads>0?raw.cpuThreads:null,memoryUsed:bytes(raw.memoryUsed),memoryTotal:raw.memoryTotal>0?bytes(raw.memoryTotal):null,version:text(raw.version),pools:raw.pools.slice(0,100).map(p=>({name:text(p.name),driver:text(p.driver),status:text(p.status),used:bytes(p.used),total:p.total>0?bytes(p.total):null}))};
}
export function recommendationStates(raw){
  if(!raw||Array.isArray(raw)||typeof raw!=='object')throw Error('Invalid recommendation states');
  return Object.fromEntries(Object.entries(raw).slice(0,5000).map(([key,value])=>[key,{status:['open','dismissed','resolved'].includes(value?.status)?value.status:'open',updatedAt:time(value?.updatedAt)}]));
}
export function createInsightsReader({clock=Date.now}={}){
  const sessions=new WeakMap();
  async function get(session,serverId,{force=false}={}){
    const servers=await session.control.request('/api/servers');
    const target=Array.isArray(servers)&&servers.find(s=>s.id===serverId);if(!target)throw Object.assign(new Error('Connection not found'),{statusCode:404,expose:true});
    let cache=sessions.get(session);if(!cache){cache=new Map();sessions.set(session,cache);}
    const binding=JSON.stringify([target.apiUrl,target.fingerprint,target.name]);let state=cache.get(serverId);
    if(state?.binding!==binding){state={binding,at:null,data:null,pending:null};cache.set(serverId,state);}
    if(state.pending)return state.pending;
    if(!force&&state.data&&clock()-state.at<60000)return state.data;
    const source=async(path,project)=>{try{return {status:'connected',data:project(await session.control.request(path,{timeoutMs:30000}))};}catch{return {status:'unavailable',data:null};}};
    const base='/api/servers/'+encodeURIComponent(serverId);
    state.pending=Promise.all([source(base+'/confidence',confidenceView),source(base+'/health',healthView),source('/api/operations/recommendations?serverId='+encodeURIComponent(serverId),recommendationStates)]).then(([confidence,health,recommendations])=>{
      const data={serverId,connectionName:text(target.name),checkedAt:new Date(clock()).toISOString(),confidence,health,recommendations};state.data=data;state.at=clock();return data;
    }).finally(()=>{state.pending=null;});return state.pending;
  }
  function invalidate(session,serverId){sessions.get(session)?.delete(serverId);}
  return {get,invalidate};
}
