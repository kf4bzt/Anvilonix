import {createHash} from 'node:crypto';
import {normalizeLocalImage} from './imageNormalize.js';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const fingerprint=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const signature=(images,instances)=>hash({images:[...images].sort((a,b)=>a.fingerprint.localeCompare(b.fingerprint)),instances});
async function collect(client){
  const [images,instances,operations]=await Promise.all([client.listImages(),client.listMonitoringInstances(),client.listOperations()]);
  if(!Array.isArray(images)||images.length>5000||!Array.isArray(instances)||instances.length>10000||!operations||Array.isArray(operations)||typeof operations!=='object')fail('Complete image, all-project instance and operation inventories are required',503);
  if(images.some(i=>!i||!fingerprint(i.fingerprint))||new Set(images.map(i=>i.fingerprint)).size!==images.length)fail('Complete image identity unavailable',503);
  const refs=new Set(),instanceIdentity=[];
  for(const i of instances){
    if(!i||typeof i.name!=='string'||!i.name||!i.config||typeof i.config!=='object'||Array.isArray(i.config)||typeof i.config['volatile.uuid']!=='string'||!i.config['volatile.uuid']||typeof i.status!=='string')fail('Complete all-project instance configuration unavailable',503);
    const base=i.config['volatile.base_image'];if(base!==undefined&&base!==''&&!fingerprint(base))fail('Instance base-image reference unavailable',503);
    if(base)refs.add(base);
    instanceIdentity.push({name:i.name,project:i.project||'default',uuid:i.config['volatile.uuid']||null,base:base||null,status:i.status||null});
  }
  instanceIdentity.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const rows=Object.values(operations).flat();if(rows.some(o=>!o||!Number.isFinite(o.status_code)))fail('Complete operation inventory unavailable',503);
  const blockers=rows.some(o=>o.status_code<200)?['Wait for active Incus operations to finish before reviewing image cleanup.']:[];
  const inventory=images.map(i=>{
    const reasons=[];
    if(i.cached!==true)reasons.push('Not a cached image');
    if(!Array.isArray(i.aliases))reasons.push('Alias inventory unavailable');else if(i.aliases.length)reasons.push('Has aliases');
    if(refs.has(i.fingerprint))reasons.push('Referenced by an instance base image');
    if(!['number','string'].includes(typeof i.size)||i.size===''||!Number.isSafeInteger(Number(i.size))||Number(i.size)<0)reasons.push('Image size unavailable');
    if(!Number.isFinite(Date.parse(i.uploaded_at)))reasons.push('Upload identity unavailable');
    const normalized=normalizeLocalImage(i);
    return {...normalized,eligible:reasons.length===0,reasons};
  }).sort((a,b)=>a.fingerprint.localeCompare(b.fingerprint));
  const candidates=inventory.filter(i=>i.eligible);
  if(candidates.length>100)blockers.push('More than 100 eligible images; use Control to reduce this batch before reviewing again.');
  const estimatedBytes=candidates.reduce((n,i)=>n+i.size,0);if(!Number.isSafeInteger(estimatedBytes))fail('Image size total unavailable',503);
  return {images,instances:instanceIdentity,view:{images:inventory,candidates,estimatedBytes,blockers,revision:signature(images,instanceIdentity),warnings:['Only the reviewed cached, unaliased images without reported instance base-image references are removed from the current Incus project.','Image deletion does not delete instances or snapshots. Future instance creation may need to download images again; a remote copy may no longer be available.','Image sizes are estimates, not guaranteed reclaimed space. Other administrators and automatic cache maintenance can change inventory during cleanup.']}};
}
export async function imageCleanupOptions(client){return (await collect(client)).view;}
export async function imageCleanupPreview(client){
  const {view}=await collect(client);if(view.blockers.length)fail(view.blockers.join(' '),409);if(!view.candidates.length)fail('No eligible cached images to prune',409);return view;
}
export async function applyImageCleanup(client,body={}){
  const first=await collect(client),{view}=first;
  if(view.blockers.length)fail(view.blockers.join(' '),409);
  const selected=view.candidates.map(i=>i.fingerprint);
  if(!selected.length||selected.length>100||body.revision!==view.revision||!Array.isArray(body.fingerprints)||JSON.stringify(body.fingerprints)!==JSON.stringify(selected))fail('Image or instance inventory changed; review again',409);
  const removed=[];
  for(const fp of selected){
    const current=await collect(client),expected=signature(first.images.filter(i=>!removed.includes(i.fingerprint)),first.instances);
    if(current.view.blockers.length||current.view.revision!==expected)fail(`Cleanup stopped after ${removed.length} image(s): inventory or active operations changed. Inspect before reviewing again.`,409);
    try{await client.deleteImage(fp);}catch{fail(`Image deletion is unconfirmed after ${removed.length} confirmed removal(s). Inspect image inventory before reviewing again.`,409);}
    const verified=await collect(client),remaining=[...removed,fp];
    if(verified.view.revision!==signature(first.images.filter(i=>!remaining.includes(i.fingerprint)),first.instances))fail(`Image deletion completion is unconfirmed after ${removed.length} confirmed removal(s). Inspect before reviewing again.`,409);
    removed.push(fp);
  }
  const after=await collect(client),expected=signature(first.images.filter(i=>!removed.includes(i.fingerprint)),first.instances);
  if(after.view.revision!==expected)fail('Image cleanup completion is unconfirmed; inspect inventory before reviewing again',409);
  return {ok:true,removed:removed.length,estimatedBytes:view.estimatedBytes};
}
