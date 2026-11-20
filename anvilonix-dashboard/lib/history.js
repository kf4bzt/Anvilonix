// Measurement history from Anvilonix Monitoring, for one node, workload or storage pool.
// Monitoring keeps 1-minute buckets for 24 hours and 15-minute buckets for 30 days; each
// point is [bucketStart ms, average, peak]. Everything Monitoring returns is checked here.
const bad=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode,expose:true});
export const HISTORY_RANGES=['1h','24h','7d','30d'];
export const HISTORY_METRICS={node:['cpu','memory'],workload:['cpu','memory'],pool:['used'],service:['up','latency']};
const UNITS=['percent','cores','MiB','ratio','ms'];

export function historyRequest(query){
  const kind=query?.kind,id=query?.id,range=query?.range||'24h';
  if(!Object.hasOwn(HISTORY_METRICS,kind))throw bad('kind must be node, workload, pool or service');
  if(typeof id!=='string'||!id||id.length>500||[...id].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127))throw bad('Invalid resource id');
  if(!HISTORY_RANGES.includes(range))throw bad('range must be 1h, 24h, 7d or 30d');
  const keys=HISTORY_METRICS[kind].map(m=>`${kind}:${id}:${m}`);
  return {kind,id,range,keys,path:`/api/history?range=${range}&${keys.map(k=>`series=${encodeURIComponent(k)}`).join('&')}`};
}

const finite=v=>typeof v==='number'&&Number.isFinite(v);
export function historyView(raw,{kind,id,range,keys}){
  if(!raw||typeof raw.series!=='object'||!raw.series)throw bad('Monitoring returned no history',502);
  const metrics={};
  HISTORY_METRICS[kind].forEach((metric,n)=>{
    const s=raw.series[keys[n]];
    const step=finite(s?.step)&&s.step>=1000?s.step:null,unit=UNITS.includes(s?.unit)?s.unit:null;
    const points=(Array.isArray(s?.points)?s.points:[]).slice(-5000).filter(p=>Array.isArray(p)&&p.length===3&&p.every(finite)&&p[1]>=0&&p[2]>=0);
    metrics[metric]={unit,step,points};
  });
  return {kind,id,range,generatedAt:typeof raw.generatedAt==='string'?raw.generatedAt.slice(0,40):null,metrics};
}
