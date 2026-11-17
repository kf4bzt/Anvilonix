import {readTopology} from './topology.js';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
export const serviceId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
export function serviceValue(input){
 const label=typeof input?.label==='string'?input.label.trim():'';
 if(!label||label.length>80||/[\u0000-\u001f\u007f]/.test(label))fail('Enter a service label of 1–80 characters.');
 if(input.url!==undefined&&typeof input.url!=='string')fail('Enter a valid service URL.');
 const raw=(input.url||'').trim();let url='';
 if(raw){try{const p=new URL(raw);if(raw.length>2048||!['http:','https:'].includes(p.protocol)||p.username||p.password||p.search||p.hash)throw Error();url=p.href;}catch{fail('Use an HTTP(S) URL without credentials, query strings or fragments.');}}
 if(!Array.isArray(input.dependsOn)||!input.dependsOn.length||input.dependsOn.length>50||input.dependsOn.some(id=>typeof id!=='string'||id.length>1024||/[\u0000-\u001f\u007f]/.test(id)||!/^(host|pool|net|iface|inst|lb|fwd|endpoint|service):.+/.test(id)))fail('Select 1–50 dependency resources.');
 return{label,url,dependsOn:[...new Set(input.dependsOn)]};
}
export async function declarationView(control,serverId){
 let raw;try{raw=await control.request(`/api/servers/${encodeURIComponent(serverId)}/topology/services`);}catch(e){if(e.status===404)fail('Update Incus Control before managing service declarations.',409);throw e;}
 if(raw?.schemaVersion!==1||! /^[a-f0-9]{64}$/.test(raw.revision)||!Array.isArray(raw.services)||raw.services.length>300)fail('Service declaration inventory is unavailable or too large.',502);
 const seen=new Set();const services=raw.services.map(row=>{
  if(!serviceId(row?.id)||seen.has(row.id))fail('Service declaration inventory is invalid.',502);seen.add(row.id);
  let value;try{value=serviceValue(row);}catch{fail('A stored declaration is invalid; inspect it in Control.',502);}
  return{id:row.id,...value};
 });return{revision:raw.revision,services};
}
export async function serviceChoices(control,serverId){
 const before=await declarationView(control,serverId),graph=await readTopology(control,serverId),after=await declarationView(control,serverId);
 if(before.revision!==after.revision)fail('Declarations changed while loading. Refresh and try again.',409);
 return{...after,choices:graph.nodes.filter(n=>n.id.length<=1024).map(n=>({id:n.id,label:n.label,type:n.type,known:n.known})),sources:graph.sources};
}
export function serviceChange(input,inventory){
 const action=input?.action,id=input?.id;
 if(!['create','update','delete'].includes(action)||action!=='create'&&!serviceId(id))fail('Select a valid declaration change.');
 if(input.revision!==inventory.revision)fail('Declarations changed. Reload and review again.',409);
 const before=action==='create'?null:inventory.services.find(s=>s.id===id);if(action!=='create'&&!before)fail('Declaration is no longer present.',409);
 if(action==='create'&&inventory.services.length>=300)fail('Dashboard supports up to 300 service declarations per connection.',409);
 const after=action==='delete'?null:serviceValue(input);
 if(after){
  if(id&&after.dependsOn.includes('service:'+id))fail('A service cannot depend on itself.');
  const available=new Set(inventory.choices.filter(n=>n.known).map(n=>n.id)),retained=new Set(before?.dependsOn||[]);
  if(after.dependsOn.some(dep=>!available.has(dep)&&!retained.has(dep)))fail('Select dependencies from the loaded known resources and services. Reload if a resource changed.',409);
 }
 const incoming=before?inventory.services.filter(s=>s.id!==before.id&&s.dependsOn.includes('service:'+before.id)).map(s=>({id:s.id,label:s.label})):[];
 const unknown=(after?.dependsOn||before?.dependsOn||[]).filter(id=>!inventory.choices.some(n=>n.id===id&&n.known));
 return{action,id:before?.id||null,before,after,revision:inventory.revision,incoming,warnings:[
  'This changes topology declarations only. Workloads, DNS, gateway routes and infrastructure configuration are unchanged.',
  'Declared relationships express administrator intent; they do not verify traffic, application reachability or failover.',
  ...(unknown.length?['Some retained dependencies are unconfirmed or missing. Review their identifiers before saving.']:[]),
  ...(action==='delete'&&incoming.length?['Other service declarations reference this service. Deleting it leaves those references unresolved; they are not removed automatically.']:[]),
 ]};
}
