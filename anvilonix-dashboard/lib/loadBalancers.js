// Bounded projections of Control's HAProxy load balancer API. Control validates and renders
// every spec; the Dashboard only shapes what the browser sees and checks names it routes on.
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const text=(v,n=255)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,n):'';
const num=v=>Number.isInteger(v)?v:null;
const revision=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)?v:null;
export const lbName=v=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(v);
const list=(v,max,what)=>{if(!Array.isArray(v)||v.length>max)fail(`${what} is unavailable or too large`,502);return v;};
const frontends=v=>list(v??[],20,'Load balancer frontends').map(f=>({name:text(f?.name,31),mode:f?.mode==='tcp'?'tcp':'http',listenPort:num(f?.listenPort),balance:text(f?.balance,16),
 healthCheck:{type:['http','tcp','none'].includes(f?.healthCheck?.type)?f.healthCheck.type:'none',path:f?.healthCheck?.path?text(f.healthCheck.path,200):null,intervalSeconds:num(f?.healthCheck?.intervalSeconds)},
 backends:list(f?.backends??[],50,'Load balancer backends').map(b=>({address:text(b?.address,64),port:num(b?.port),weight:num(b?.weight)}))}));
export function lbView(raw){
 return {name:text(raw?.name,63),network:text(raw?.network,63),ipv4:raw?.ipv4?text(raw.ipv4,15):null,legacy:raw?.legacy===true,frontends:raw?.legacy?[]:frontends(raw?.frontends),
  revision:revision(raw?.revision),instanceUuid:raw?.instanceUuid?text(raw.instanceUuid,128):null,instanceStatus:text(raw?.instanceStatus,20),address:raw?.address?text(raw.address,64):null,
  createdAt:text(raw?.createdAt,40)||null,updatedAt:text(raw?.updatedAt,40)||null};
}
export const lbListView=raw=>list(raw,200,'Load balancer inventory').map(lbView);
export function lbDetailView(raw){return {...lbView(raw),config:typeof raw?.config==='string'&&raw.config.length<=262144?raw.config:null};}
const HEALTH=new Set(['UP','DOWN','MAINT','NOLB','DRAIN','no check','unknown']);
export function lbStatusView(raw){
 return {name:text(raw?.name,63),state:['ready','provisioning','drift','failed','stopped','missing','legacy'].includes(raw?.state)?raw.state:'unknown',instanceStatus:text(raw?.instanceStatus,20),
  cloudInit:raw?.cloudInit?text(raw.cloudInit,20):null,liveRevision:revision(raw?.liveRevision),expectedRevision:revision(raw?.expectedRevision),checkedAt:text(raw?.checkedAt,40)||null,
  health:Array.isArray(raw?.health)?list(raw.health,20,'Load balancer health').map(h=>({frontend:text(h?.frontend,31),backends:list(h?.backends??[],50,'Backend health').map(b=>({address:text(b?.address,64),port:num(b?.port),status:HEALTH.has(b?.status)?b.status:'unknown',check:text(b?.check,40)}))})):null};
}
// Request bodies forwarded to Control: only the spec fields, never anything else from the browser.
export function lbSpecInput(b={},{create}){
 if(create){if(!lbName(b.name))fail('Name must start with a letter and use letters, digits or hyphens (at most 63)');if(typeof b.network!=='string'||!b.network)fail('Choose a network');}
 if(!Array.isArray(b.frontends))fail('Add at least one frontend');
 return create?{name:b.name,network:b.network,...(b.ipv4?{ipv4:String(b.ipv4)}:{}),frontends:b.frontends}:{frontends:b.frontends};
}
