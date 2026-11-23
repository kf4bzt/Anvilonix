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
const incident=i=>({name:text(i.name,100),start:when(i.start),end:i.end===null?null:when(i.end),error:text(i.error,200),maintenance:i.maintenance===true});

export function servicesView(raw){
  if(!raw||!Array.isArray(raw.services))throw Object.assign(new Error('Monitoring returned no service status'),{statusCode:502,expose:true});
  return {generatedAt:when(raw.generatedAt),
    services:list(raw.services,50).map(s=>({name:text(s.name,100),url:text(s.url,2048),state:STATES.includes(s.state)?s.state:'pending',checkedAt:when(s.checkedAt),latencyMs:num(s.latencyMs),error:text(s.error,200),downSince:when(s.downSince),uptime:uptime(s.uptime),avgLatencyMs24h:num(s.avgLatencyMs24h),maintenance:s.maintenance&&when(s.maintenance.until)?{until:s.maintenance.until,reason:text(s.maintenance.reason,200)||''}:null})),
    // Active and upcoming windows covering the whole lab or a service.
    maintenance:(Array.isArray(raw.maintenance)?raw.maintenance:[]).slice(0,50).filter(w=>w&&['all','service'].includes(w.scope?.kind)&&when(w.startsAt)&&when(w.endsAt)).map(w=>({scope:{kind:w.scope.kind,...(w.scope.kind==='service'?{name:text(w.scope.name,100)}:{})},reason:text(w.reason,200)||'',startsAt:w.startsAt,endsAt:w.endsAt})),
    incidents:list(raw.incidents,50).map(incident).filter(i=>i.start),
    // Certificates Monitoring checks (0.7.0 and later): soonest expiry first. Never on the public page.
    certificates:list(raw.certificates,100).map(certificate).filter(c=>c.host)};
}
const LEVELS=['ok','warning','critical','error','pending'];
const signed=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
function certificate(c){
  return {name:text(c.name,100),host:text(c.host,253),port:Number.isInteger(c.port)&&c.port>0&&c.port<65536?c.port:443,source:c.source==='service'?'service':'extra',
    validTo:when(c.validTo),daysLeft:signed(c.daysLeft),level:LEVELS.includes(c.level)?c.level:'pending',issuer:text(c.issuer,120),
    trusted:typeof c.trusted==='boolean'?c.trusted:null,nameMatches:typeof c.nameMatches==='boolean'?c.nameMatches:null,error:text(c.error,200),checkedAt:when(c.checkedAt),alerting:['warning','critical'].includes(c.alerting)?c.alerting:null};
}

// Overall: every check up, some failing or down, or all down.
export function overall(services,windows=[],now=Date.now()){
  if(!services.length)return 'none';
  // Whole-lab maintenance in progress, or every service in a window.
  if(windows.some(w=>w.scope.kind==='all'&&Date.parse(w.startsAt)<=now&&now<Date.parse(w.endsAt))||services.every(s=>s.maintenance))return 'maintenance';
  // A service under maintenance is neither down nor up for the overall line.
  if(services.every(s=>s.state==='down'&&!s.maintenance))return 'major';
  services=services.filter(s=>!s.maintenance);
  if(services.some(s=>s.state==='down'))return 'partial';
  if(services.some(s=>s.state==='failing'))return 'degraded';
  if(services.every(s=>s.state==='pending'))return 'checking';
  return 'operational';
}

// The public page never shows reasons for maintenance (they can be internal), only what and when.
export function publicStatusView(view,{title=''}={}){
  return {title:text(title,40)||'',generatedAt:view.generatedAt,overall:overall(view.services,view.maintenance||[]),
    services:view.services.map(({name,state,checkedAt,uptime,maintenance})=>({name,state:maintenance?'maintenance':state,checkedAt,uptime,...(maintenance?{maintenanceUntil:maintenance.until}:{})})),
    maintenance:(view.maintenance||[]).map(({scope,startsAt,endsAt})=>({scope,startsAt,endsAt})),
    incidents:view.incidents.map(({name,start,end,maintenance})=>({name,start,end,...(maintenance?{maintenance:true}:{})}))};
}
