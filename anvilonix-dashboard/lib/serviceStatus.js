// Service checks from Anvilonix Monitoring: state, uptime and incidents. servicesView is
// for signed-in users; publicStatusView is for the shared status page and leaves out
// anything internal (check URLs, error text, response times).
const text=(v,max=200)=>typeof v==='string'?v.slice(0,max):null;
const pct=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=100?v:null;
const num=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const when=v=>typeof v==='string'&&v.length<=40&&Number.isFinite(Date.parse(v))?v:null;
const STATES=['up','down','failing','pending'];
const list=(v,max)=>Array.isArray(v)?v.slice(0,max).filter(x=>x&&typeof x==='object'&&typeof x.name==='string'):[];
const uptime=u=>({'24h':pct(u?.['24h']),'7d':pct(u?.['7d']),'30d':pct(u?.['30d'])});
const incident=i=>({name:text(i.name,100),start:when(i.start),end:i.end===null?null:when(i.end),error:text(i.error,200)});

export function servicesView(raw){
  if(!raw||!Array.isArray(raw.services))throw Object.assign(new Error('Monitoring returned no service status'),{statusCode:502,expose:true});
  return {generatedAt:when(raw.generatedAt),
    services:list(raw.services,50).map(s=>({name:text(s.name,100),url:text(s.url,2048),state:STATES.includes(s.state)?s.state:'pending',checkedAt:when(s.checkedAt),latencyMs:num(s.latencyMs),error:text(s.error,200),downSince:when(s.downSince),uptime:uptime(s.uptime),avgLatencyMs24h:num(s.avgLatencyMs24h)})),
    incidents:list(raw.incidents,50).map(incident).filter(i=>i.start)};
}

// Overall: every check up, some failing or down, or all down.
export function overall(services){
  if(!services.length)return 'none';
  if(services.every(s=>s.state==='down'))return 'major';
  if(services.some(s=>s.state==='down'))return 'partial';
  if(services.some(s=>s.state==='failing'))return 'degraded';
  if(services.every(s=>s.state==='pending'))return 'checking';
  return 'operational';
}

export function publicStatusView(view,{title=''}={}){
  return {title:text(title,40)||'',generatedAt:view.generatedAt,overall:overall(view.services),
    services:view.services.map(({name,state,checkedAt,uptime})=>({name,state,checkedAt,uptime})),
    incidents:view.incidents.map(({name,start,end})=>({name,start,end}))};
}
