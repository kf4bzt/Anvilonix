import {createHash} from 'node:crypto';
import {validateConfigEdit} from './instanceConfig.js';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
export function profileLimitsView(version,name){
  const p=version?.profile,etag=version?.etag;
  if(!p||p.name!==name||typeof etag!=='string'||!/^"[a-fA-F0-9]{64}"$/.test(etag))fail('Profile version unavailable; update Incus/Control before editing',503);
  if(!Array.isArray(p.used_by)||p.used_by.length>1000)fail('Complete profile references unavailable',503);
  const references=[...p.used_by].sort().map(ref=>{
    if(typeof ref!=='string')fail('Unrecognized profile reference',503);
    let u;try{u=new URL(ref,'https://incus.invalid');}catch{fail('Unrecognized profile reference',503);}
    const m=u.pathname.match(/^\/1\.0\/(instances|containers|virtual-machines)\/([^/]+)$/);
    if(u.origin!=='https://incus.invalid'||!m)fail('Unsupported profile reference; manage this profile in Control',409);
    let instance;try{instance=decodeURIComponent(m[2]);}catch{fail('Unrecognized profile reference',503);}
    return {instance,project:u.searchParams.get('project')||'default'};
  });
  return {name,description:p.description||'',cpu:p.config?.['limits.cpu']||'',memory:p.config?.['limits.memory']||'',etag,referencesRevision:createHash('sha256').update(JSON.stringify([...p.used_by].sort())).digest('hex'),references};
}
export function profileLimitsIntent(body){
  if(!body||['description','cpu','memory'].some(k=>typeof body[k]!=='string'))fail('Description, CPU and memory values are required');
  if(body.cpu.length>100||body.memory.length>100)fail('Resource limit is too long');
  const v=validateConfigEdit({description:body.description,cpu:body.cpu.trim(),memory:body.memory.trim()});
  return {description:v.description,cpu:v.cpu,memory:v.memory};
}
export function profileLimitsPreview(version,name,body){
  const before=profileLimitsView(version,name),after=profileLimitsIntent(body);
  const changes=Object.keys(after).filter(k=>before[k]!==after[k]).map(field=>({field,before:before[field],after:after[field]}));
  if(!changes.length)fail('No profile changes to apply');
  return {...before,after,changes};
}
export async function applyProfileLimits(client,name,body){
  const version=await client.getProfileVersion(name),review=profileLimitsPreview(version,name,body);
  if(body.confirmName!==name)fail('Confirm the exact profile name');
  if(body.etag!==review.etag||body.referencesRevision!==review.referencesRevision)fail('Profile or references changed; review again',409);
  const config={...(version.profile.config||{})};
  for(const [key,value]of [['limits.cpu',review.after.cpu],['limits.memory',review.after.memory]]){if(value)config[key]=value;else delete config[key];}
  await client.updateProfileConditional(name,{description:review.after.description,config,devices:version.profile.devices||{}},review.etag);
  return {ok:true,referenceCount:review.references.length};
}
