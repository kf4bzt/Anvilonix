import {createHash} from 'node:crypto';
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const etag=v=>typeof v==='string'&&/^"[a-fA-F0-9]{64}"$/.test(v);
const cpu=v=>typeof v==='string'&&/^[1-9]\d{0,2}$/.test(v)&&Number(v)<=256;
const memory=v=>typeof v==='string'&&/^[1-9]\d{0,5}(MiB|GiB|TiB)$/.test(v);
const keys=['limits.cpu','limits.memory'];
const canonical=v=>Array.isArray(v)?v.map(canonical):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))??'null').digest('hex');
export function resourceOnlyProfile(p){return valid(p?.name)&&object(p.config)&&object(p.devices)&&!Object.keys(p.devices).length&&Object.keys(p.config).length>0&&Object.keys(p.config).every(k=>keys.includes(k))&&(!Object.hasOwn(p.config,keys[0])||cpu(p.config[keys[0]]))&&(!Object.hasOwn(p.config,keys[1])||memory(p.config[keys[1]]));}
const publicProfile=p=>({name:p.name,description:typeof p.description==='string'?p.description.slice(0,255):'',resourceOnly:resourceOnlyProfile(p),cpu:p.config?.[keys[0]]||'',memory:p.config?.[keys[1]]||''});
export async function resourceProfileOptions(client){const rows=await client.listProfiles();if(!Array.isArray(rows)||rows.length>1000||rows.some(p=>!valid(p?.name))||new Set(rows.map(p=>p.name)).size!==rows.length)fail('Complete profile inventory unavailable',503);return {profiles:rows.map(publicProfile)};}
function spec(body){
 if(typeof body?.name!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(body.name)||typeof body.description!=='string'||body.description.length>255||typeof body.cpu!=='string'||typeof body.memory!=='string'||body.cpu&&!cpu(body.cpu)||body.memory&&!memory(body.memory)||!body.cpu&&!body.memory)fail('Enter a profile name, description, and at least one valid CPU count (1–256) or memory size such as 256MiB.',400);
 const config={};if(body.cpu)config[keys[0]]=body.cpu;if(body.memory)config[keys[1]]=body.memory;return {name:body.name,description:body.description,config,devices:{}};
}
export async function resourceProfilePreview(client,body){const p=spec(body),options=await resourceProfileOptions(client);if(options.profiles.some(v=>v.name===p.name))fail('Profile name already exists.');return {profile:publicProfile(p),revision:hash(p),warnings:['This creates an unused CPU/memory profile without storage, network, cloud-init or security settings.','Attaching or editing a shared resource profile can affect multiple instances. Instance-level resource limits take precedence.']};}
export async function createResourceProfile(client,body){const r=await resourceProfilePreview(client,body),p=spec(body);if(body.confirmName!==p.name||body.revision!==r.revision)fail('Profile intent changed; review again.');try{await client.createProfile(p);}catch{fail('Profile creation is unconfirmed. Inspect profile inventory before retrying; no automatic retry or cleanup was performed.');}const after=await client.getProfileVersion(p.name);if(!resourceOnlyProfile(after.profile)||hash({name:after.profile.name,description:after.profile.description||'',config:after.profile.config,devices:after.profile.devices})!==hash(p))fail('Profile creation result is unconfirmed. Inspect before retrying.');return {ok:true,name:p.name};}
function busy(operations,name){if(!object(operations))fail('Operation inventory unavailable',503);return Object.values(operations).flat().some(o=>{if(!o||typeof o.status_code!=='number')fail('Operation state unavailable',503);if(o.status_code>=200)return false;const refs=o.resources?.instances;if(!Array.isArray(refs)||!refs.length)return true;return refs.some(ref=>{try{const u=new URL(ref,'https://incus.invalid'),m=u.pathname.match(/^\/1\.0\/instances\/([^/]+)(?:\/|$)/);return u.origin!=='https://incus.invalid'||!m||decodeURIComponent(m[1])===name;}catch{return true;}});});}
async function context(client,name){
 const version=await client.getInstanceVersion(name),i=version?.instance;
 if(i?.name!==name||!['container','virtual-machine'].includes(i.type)||!valid(i.config?.['volatile.uuid'])||!etag(version.etag)||!object(i.devices)||!object(i.expanded_devices)||!object(i.expanded_config)||!Array.isArray(i.profiles)||i.profiles.length>32||i.profiles.some(p=>!valid(p))||new Set(i.profiles).size!==i.profiles.length)fail('Complete instance/profile identity unavailable',503);
 const [options,versions,operations]=await Promise.all([resourceProfileOptions(client),Promise.all(i.profiles.map(p=>client.getProfileVersion(p))),client.listOperations()]);
 versions.forEach((v,n)=>{if(v?.profile?.name!==i.profiles[n]||!etag(v.etag)||!object(v.profile.config)||!object(v.profile.devices))fail('Assigned profile version unavailable',503);});
 const blockers=[];if(i.status!=='Stopped')blockers.push('Stop this instance before changing its resource profiles. It will remain stopped.');if(busy(operations,name))blockers.push('Wait for target or unscoped Incus operations to finish.');
 const view={instance:{name,uuid:i.config['volatile.uuid'],status:i.status,type:i.type,location:i.location||null},assigned:versions.map(v=>publicProfile(v.profile)),available:options.profiles.filter(p=>p.resourceOnly&&!i.profiles.includes(p.name)),effective:{cpu:i.expanded_config[keys[0]]||'',memory:i.expanded_config[keys[1]]||''},overrides:{cpu:i.config[keys[0]]||'',memory:i.config[keys[1]]||''},blockers};
 return {i,version,versions,view};
}
export async function instanceResourceProfiles(client,name){return (await context(client,name)).view;}
async function changeContext(client,name,body){
 if(!['attach','detach'].includes(body?.action)||!valid(body.profileName))fail('Choose a resource profile and attach/detach action.',400);
 const ctx=await context(client,name),{i,view}=ctx;if(view.blockers.length)fail(view.blockers.join(' '));
 const selected=await client.getProfileVersion(body.profileName);if(selected?.profile?.name!==body.profileName||!etag(selected.etag)||!resourceOnlyProfile(selected.profile))fail('Only CPU/memory-only profiles without devices or other settings can be attached or detached here.');
 const assigned=i.profiles.includes(body.profileName);if(body.action==='attach'&&assigned||body.action==='detach'&&!assigned)fail('Profile assignment changed; refresh and review again.');
 const next=body.action==='attach'?[...i.profiles,body.profileName]:i.profiles.filter(p=>p!==body.profileName);if(!next.length||next.length>32)fail('At least one profile must remain, with at most 32 assigned.');
 const all=new Map(ctx.versions.map(v=>[v.profile.name,v]));all.set(body.profileName,selected);
 const effective=list=>{const c={};for(const p of list)for(const k of keys)if(Object.hasOwn(all.get(p).profile.config,k))c[k]=all.get(p).profile.config[k];for(const k of keys)if(Object.hasOwn(i.config,k)&&i.config[k]!=='')c[k]=i.config[k];return {cpu:c[keys[0]]||'',memory:c[keys[1]]||''};};
 if(hash(effective(i.profiles))!==hash(view.effective))fail('Effective resource limits changed during inspection; review again.');
 const review={...view,action:body.action,profileName:body.profileName,after:{profiles:next,effective:effective(next)},warnings:['Only the selected CPU/memory-only profile assignment changes. Base profiles, local configuration and devices are retained.','The attached profile is appended last; later profiles override earlier ones. Explicit instance CPU/memory limits override profile values.','A shared profile can be edited later and affect all attached instances. This action leaves the instance stopped and does not verify application performance.'],revision:hash({etag:ctx.version.etag,uuid:view.instance.uuid,status:i.status,location:i.location||null,expandedDevices:i.expanded_devices,versions:[...all].map(([name,v])=>({name,etag:v.etag})),action:body.action,profileName:body.profileName,next})};
 return {...ctx,review};
}
export async function resourceAssignmentPreview(client,name,body){return (await changeContext(client,name,body)).review;}
export async function applyResourceAssignment(client,name,body){
 const ctx=await changeContext(client,name,body),r=ctx.review,i=ctx.i;
 if(body.confirmName!==name||body.confirmProfile!==r.profileName)fail('Confirm the instance and selected profile.',400);if(body.expectedUuid!==r.instance.uuid||body.revision!==r.revision)fail('Instance or profile version changed; review again.');
 const final=await client.getInstance(name);if(final.config?.['volatile.uuid']!==r.instance.uuid||final.status!=='Stopped'||(final.location||null)!==r.instance.location)fail('Instance identity, state or member changed before apply.');
 try{await client.updateInstanceConditional(name,{architecture:i.architecture,config:i.config,devices:i.devices,ephemeral:i.ephemeral,profiles:r.after.profiles,description:i.description||''},ctx.version.etag);}catch(e){if(e.statusCode===412)fail('Instance changed at apply; review again.');fail('Profile assignment completion is unconfirmed. Inspect before retrying; no retry or rollback was performed.');}
 const after=await client.getInstance(name);if(after.config?.['volatile.uuid']!==r.instance.uuid||after.status!=='Stopped'||(after.location||null)!==r.instance.location||hash(after.profiles)!==hash(r.after.profiles)||hash(after.devices)!==hash(i.devices)||hash({cpu:after.expanded_config?.[keys[0]]||'',memory:after.expanded_config?.[keys[1]]||''})!==hash(r.after.effective))fail('Profile assignment completion is unconfirmed. Inspect instance configuration before retrying.');
 return {ok:true,action:r.action,profileName:r.profileName,status:'Stopped',effective:r.after.effective};
}
