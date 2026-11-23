// Insights from Anvilonix Monitoring (capacity forecasts, right-sizing suggestions and
// active sustained-usage or forecast alerts). Everything Monitoring returns is checked here.
const text=(v,max=300)=>typeof v==='string'?v.slice(0,max):null;
const num=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
const list=(v,max=500)=>Array.isArray(v)?v.slice(0,max).filter(x=>x&&typeof x==='object'):[];
const ref=r=>({id:text(r?.id,600),name:text(r?.name,200),project:text(r?.project,100),node:text(r?.node,200),serverId:text(r?.serverId,200),serverName:text(r?.serverName,200)});
const SIZE=/^(\d{1,6})(MiB|GiB)$/;
export function insightsView(raw){
  if(!raw||typeof raw!=='object'||!Array.isArray(raw.forecasts))throw Object.assign(new Error('Monitoring returned no insights'),{statusCode:502,expose:true});
  return {
    generatedAt:text(raw.generatedAt,40),
    rulesSource:['control','defaults','unavailable'].includes(raw.rulesSource)?raw.rulesSource:'unavailable',
    forecasts:list(raw.forecasts).filter(f=>['pool','disk'].includes(f.kind)).map(f=>({kind:f.kind,...ref(f),current:num(f.current),perDay:num(f.perDay),daysToFull:num(f.daysToFull),enoughHistory:f.enoughHistory===true})),
    rightsizing:list(raw.rightsizing).filter(r=>['cpu','memory'].includes(r.resource)&&['up','down'].includes(r.direction)).map(r=>{
      // Only values the resources form accepts: a CPU count, or a MiB/GiB size.
      const ok=v=>r.resource==='cpu'?/^\d{1,3}$/.test(v):SIZE.test(v);
      return {...ref(r),resource:r.resource,direction:r.direction,current:ok(r.current)?r.current:null,suggested:ok(r.suggested)?r.suggested:null,peak:num(r.peak),unit:text(r.unit,10),days:num(r.days),reason:text(r.reason,300)};
    }).filter(r=>r.suggested),
    active:list(raw.active).filter(a=>['instance-cpu-sustained','instance-memory-sustained','capacity-forecast','certificate-expiry'].includes(a.rule)).map(a=>({key:text(a.key,600),rule:a.rule,severity:a.severity==='critical'?'critical':'warning',title:text(a.title,200),message:text(a.message,1000),since:text(a.since,40),ref:ref(a.ref),kind:a.rule==='certificate-expiry'?'certificate':['pool','disk'].includes(a.ref?.kind)?a.ref.kind:'workload'})),
  };
}
