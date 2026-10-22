const fail=message=>{throw Object.assign(new Error(message),{statusCode:400,expose:true});};
const name=v=>typeof v==='string'&&/^[a-zA-Z][a-zA-Z0-9-]{0,62}$/.test(v);
const size=v=>typeof v==='string'&&/^[1-9]\d{0,5}(MiB|GiB|TiB)$/.test(v);
export function validateInstanceCreate(body,choices) {
  if(!name(body.name))fail('Use an instance name beginning with a letter, followed by letters, numbers or hyphens (up to 63 characters).');
  if(!['container','virtual-machine'].includes(body.type))fail('Choose container or virtual machine.');
  if(!Number.isInteger(body.cpu)||body.cpu<1||body.cpu>256)fail('CPU count must be between 1 and 256.');
  if(!size(body.memory)||!size(body.disk))fail('Use memory and disk sizes such as 512MiB or 8GiB.');
  if(body.type==='virtual-machine'&&(/MiB$/.test(body.memory)&&parseInt(body.memory)<512))fail('Virtual machines need at least 512MiB memory.');
  if(!Array.isArray(body.profiles)||body.profiles.length<1||body.profiles.length>8||new Set(body.profiles).size!==body.profiles.length||body.profiles.some(p=>!choices.profiles.some(v=>v.name===p)))fail('Choose at least one existing profile.');
  if(!choices.pools.some(p=>p.name===body.pool&&p.status==='Created'))fail('Choose an available storage pool.');
  if(body.network&&!choices.networks.some(n=>n.name===body.network&&(n.type==='bridge'||(n.managed&&n.type==='ovn'))))fail('Choose an available bridge or managed OVN network, or inherit the profile network.');
  if(body.target&&body.target!=='auto'&&!choices.members.some(m=>m.name===body.target&&m.status==='Online'))fail('Choose an online cluster member or automatic placement.');
  const local=body.imageSource==='local';
  if(!['local','remote'].includes(body.imageSource))fail('Choose an image source.');
  const image=local?choices.local.find(i=>i.fingerprint===body.image&&i.type===body.type):choices.remote.find(i=>i.alias===body.image&&(body.type==='container'?i.container:i.vm));
  if(!image)fail('Choose an available image compatible with this instance type. Refresh the image catalog if it changed.');
  if(typeof body.start!=='boolean')fail('Choose whether to start after creation.');
  const cloud={};let cloudBytes=0;
  for(const key of ['cloudInitUserData','cloudInitVendorData','cloudInitNetworkConfig']){
    const value=body[key]??'';
    if(typeof value!=='string'||value.length>8192)fail('Cloud-init values must be strings of at most 8192 characters.');
    if(value&&key!=='cloudInitNetworkConfig'&&!value.startsWith('#cloud-config'))fail('User-data and vendor-data must begin with #cloud-config.');
    if(value){cloud[key]=value;cloudBytes+=Buffer.byteLength(value,'utf8');}
  }
  if(cloudBytes>8192)fail('Combined cloud-init must be at most 8 KiB.');
  // Only these fields reach Control. No arbitrary source URL, devices or privileged config.
  return {name:body.name,type:body.type,cpu:body.cpu,memory:body.memory,disk:body.disk,profiles:[...body.profiles],pool:body.pool,...(body.network?{network:body.network}:{}),...(body.target&&body.target!=='auto'?{target:body.target}:{}),...(local?{imageFingerprint:body.image}:{image:body.image}),start:body.start,...cloud};
}
// Retry only this idempotent catalog read, once, for transport/server failures.
async function remoteCatalog(control,base){
  for(let attempt=0;attempt<2;attempt++){
    try{const result=await control.request(`${base}/images/remote`,{timeoutMs:12000});if(!Array.isArray(result))throw new Error('Invalid remote image catalog');return result;}
    catch(error){const status=error.status??error.statusCode;if(attempt||status&&status<500)throw error;}
  }
}
export async function instanceChoices(control,serverId) {
  const base=`/api/servers/${encodeURIComponent(serverId)}`;
  const paths=['resources','cluster','images/local','images/remote'];
  const results=await Promise.allSettled(paths.map(p=>p==='images/remote'?remoteCatalog(control,base):control.request(`${base}/${p}`,{timeoutMs:30000})));
  if(results[0].status==='rejected')throw results[0].reason;
  const value=i=>results[i].status==='fulfilled'?results[i].value:[];
  const resources=value(0);
  return {profiles:(resources.profiles||[]).map(p=>({name:p.name})),pools:(resources.pools||[]).map(p=>({name:p.name,status:p.status,driver:p.driver})),networks:(resources.networks||[]).map(n=>({name:n.name,type:n.type,managed:n.managed})),members:(value(1).members||[]).map(m=>({name:m.name,status:m.status})),local:value(2).map(i=>({alias:i.alias,fingerprint:i.fingerprint,type:i.type})),remote:value(3).map(i=>({alias:i.alias,container:i.container,vm:i.vm})),warnings:results.slice(1).flatMap((r,i)=>r.status==='rejected'?[['Cluster placement unavailable; use automatic placement.','Local image catalog unavailable.','Linux Containers catalog unavailable. Retry the image catalog or choose local images.'][i]]:[])};
}
