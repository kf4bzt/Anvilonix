import {createHash} from 'node:crypto';
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const keys={autostart:'boot.autostart',priority:'boot.autostart.priority',delay:'boot.autostart.delay'};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const canonical=v=>Array.isArray(v)?v.map(canonical):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
export function startupIntent(body){
 const r={};for(const field of Object.keys(keys)){const v=body?.[field];if(typeof v!=='string'||v.length>32)fail('All startup fields must be supplied as strings.',400);r[field]=v.trim();}
 if(!['','true','false','last-state'].includes(r.autostart))fail('Choose inherited, always start, never auto-start or last state.',400);
 for(const [field,min,max]of [['priority',-1000,1000],['delay',0,3600]]){if(r[field]==='')continue;if(!/^-?\d+$/.test(r[field])||!Number.isSafeInteger(Number(r[field]))||Number(r[field])<min||Number(r[field])>max)fail(field==='priority'?'Priority must be blank or an integer from -1000 to 1000.':'Delay must be blank or an integer from 0 to 3600 seconds.',400);r[field]=String(Number(r[field]));}return r;
}
async function context(c,name){
 const v=await c.getInstanceVersion(name),i=v?.instance;
 if(i?.name!==name||!valid(i.config?.['volatile.uuid'])||!['container','virtual-machine'].includes(i.type)||!['Running','Stopped'].includes(i.status)||!/^"[a-fA-F0-9]{64}"$/.test(v.etag||'')||!object(i.config)||!object(i.devices)||!Array.isArray(i.profiles)||i.profiles.length>32||i.profiles.some(p=>!valid(p)))fail('Complete instance identity/configuration version unavailable or unsupported power state.');
 const profiles=await Promise.all(i.profiles.map(p=>c.getProfileVersion(p))),inherited={},sources={};
 profiles.forEach((p,n)=>{if(p?.profile?.name!==i.profiles[n]||!object(p.profile.config)||!/^"[a-fA-F0-9]{64}"$/.test(p.etag||''))fail('Profile configuration version unavailable; review in Control.');for(const [field,key]of Object.entries(keys))if(p.profile.config[key]){inherited[field]=p.profile.config[key];sources[field]='Profile: '+p.profile.name;}});
 const local=Object.fromEntries(Object.entries(keys).map(([field,key])=>[field,i.config[key]||'']));
 const effective=values=>Object.fromEntries(Object.keys(keys).map(field=>[field,{value:values[field]||inherited[field]||'',source:values[field]?'Instance':sources[field]||'Incus default'}]));
 const view={instance:{name,uuid:i.config['volatile.uuid'],type:i.type,status:i.status,location:i.location||null},local,effective:effective(local),warnings:['These settings control future Incus daemon/host startup. Saving does not start, stop or restart this instance.','Unset auto-start falls back to profiles, then restores the last state. Explicit last-state overrides a profile.','Unset priority can start ahead of instances with explicit priorities. Among explicit priorities, higher values start first; this is not application dependency or readiness ordering.','Delay is the wait after this instance starts before the next instance starts. Blank fields remove only instance-local overrides; profiles remain unchanged.']};
 return {v,i,view,effective,revision:hash({etag:v.etag,uuid:view.instance.uuid,status:i.status,location:i.location||null,profiles:profiles.map((p,n)=>({name:i.profiles[n],etag:p.etag}))})};
}
export async function startupOptions(c,name){return (await context(c,name)).view;}
async function review(c,name,body){const intent=startupIntent(body),ctx=await context(c,name),changes=Object.keys(keys).filter(k=>ctx.view.local[k]!==intent[k]).map(field=>({field,before:ctx.view.local[field],after:intent[field]}));if(!changes.length)fail('No startup setting changes to apply.',400);return {...ctx,intent,publicReview:{...ctx.view,after:intent,afterEffective:ctx.effective(intent),changes,revision:hash({revision:ctx.revision,intent})}};}
export async function startupPreview(c,name,body){return (await review(c,name,body)).publicReview;}
export async function applyStartup(c,name,body){
 const ctx=await review(c,name,body),r=ctx.publicReview;
 if(body.confirmName!==name||body.expectedUuid!==r.instance.uuid||body.revision!==r.revision)fail('Instance, profile or reviewed settings changed; review again.');
 const config={...ctx.i.config};for(const[field,key]of Object.entries(keys)){if(ctx.intent[field])config[key]=ctx.intent[field];else delete config[key];}
 const i=ctx.i,final=await c.getInstance(name);
 if(final?.config?.['volatile.uuid']!==r.instance.uuid||final.status!==i.status||(final.location||null)!==(i.location||null))fail('Instance identity, placement or power state changed immediately before apply.');
 try{await c.updateInstanceConditional(name,{architecture:i.architecture,config,devices:i.devices,ephemeral:i.ephemeral,profiles:i.profiles,description:i.description||''},ctx.v.etag);}catch(e){if(e.statusCode===412)fail('Instance configuration changed at apply; review again.');fail('Startup setting completion is unconfirmed. Inspect settings before retrying. No retry or rollback was performed.');}
 const after=await context(c,name);
 if(after.view.instance.uuid!==r.instance.uuid||after.i.status!==i.status||(after.i.location||null)!==(i.location||null)||hash(after.view.local)!==hash(ctx.intent)||hash(after.view.effective)!==hash(r.afterEffective)||hash(after.i.config)!==hash(config)||hash(after.i.devices)!==hash(i.devices)||hash(after.i.profiles)!==hash(i.profiles)||(after.i.description||'')!==(i.description||''))fail('Startup setting completion is unconfirmed. Inspect the instance before retrying.');
 return {ok:true,status:after.i.status,local:after.view.local,effective:after.view.effective};
}
