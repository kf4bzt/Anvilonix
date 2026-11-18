import {createHash} from 'node:crypto';
import {nicDeviceFor} from './nic.js';
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const canonical=v=>Array.isArray(v)?v.map(canonical):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))??'null').digest('hex');
const attachable=n=>valid(n?.name)&&((n.managed===true&&['bridge','ovn'].includes(n.type)&&n.status==='Created')||(n.managed===false&&n.type==='bridge'));
function busy(operations,name){
  if(!object(operations))fail('Complete operation inventory unavailable',503);
  return Object.values(operations).flat().some(o=>{
    if(!o||typeof o.status_code!=='number')fail('Operation state unavailable',503);
    if(o.status_code>=200)return false;
    const refs=o.resources?.instances;if(!Array.isArray(refs)||!refs.length)return true;
    return refs.some(ref=>{try{const u=new URL(ref,'https://incus.invalid'),m=u.pathname.match(/^\/1\.0\/instances\/([^/]+)(?:\/|$)/);return u.origin!=='https://incus.invalid'||!m||decodeURIComponent(m[1])===name;}catch{return true;}});
  });
}
async function context(client,name){
  const version=await client.getInstanceVersion(name),i=version?.instance;
  if(!i||i.name!==name||!['container','virtual-machine'].includes(i.type)||!valid(i.config?.['volatile.uuid'])||!/^"[a-fA-F0-9]{64}"$/.test(version.etag||'')||!object(i.devices)||!object(i.expanded_devices)||!Array.isArray(i.profiles)||i.profiles.length>32||i.profiles.some(p=>!valid(p))||new Set(i.profiles).size!==i.profiles.length)fail('Complete instance identity/configuration version unavailable',503);
  const target=i.location||undefined;if(target&&!valid(target))fail('Member identity unavailable',503);
  const [networks,profiles,operations]=await Promise.all([client.listMemberNetworks(target),Promise.all(i.profiles.map(p=>client.getProfileVersion(p))),client.listOperations()]);
  if(!Array.isArray(networks)||networks.length>1000)fail('Complete member network inventory unavailable',503);
  const profileKeys=new Set();profiles.forEach((v,n)=>{if(v?.profile?.name!==i.profiles[n]||!object(v.profile.devices)||!/^"[a-fA-F0-9]{64}"$/.test(v.etag||''))fail('Profile version unavailable',503);Object.keys(v.profile.devices).forEach(k=>profileKeys.add(k));});
  const nics=Object.entries(i.expanded_devices).filter(([,d])=>d?.type==='nic').map(([key,d])=>({key,name:d.name||key,network:d.network||d.parent||'',nictype:d.nictype||'',hwaddr:d.hwaddr||'',inherited:!Object.hasOwn(i.devices,key),profileOverride:Object.hasOwn(i.devices,key)&&profileKeys.has(key),removable:Object.hasOwn(i.devices,key)&&!profileKeys.has(key)}));
  const blockers=[];if(i.status!=='Stopped')blockers.push('Stop this instance before changing network interfaces. It will remain stopped.');if(busy(operations,name))blockers.push('An active operation affects this instance or has unknown scope. Wait for it to finish.');
  const view={instance:{name,uuid:i.config['volatile.uuid'],type:i.type,status:i.status,location:i.location||null},nics,networks:networks.filter(attachable).map(n=>({name:n.name,type:n.type,managed:n.managed})),blockers,warnings:['Changing a NIC can remove connectivity or expose the guest to a different network. Review the selected bridge/network before applying.','Guest addressing, routes, DNS and firewall configuration are not changed or tested. A VM may require guest configuration for its new interface.','Inherited profile NICs and local overrides of profile devices are protected here. The instance will not be started automatically.']};
  return {version,i,profiles,profileKeys,view,revision:hash({etag:version.etag,uuid:view.instance.uuid,status:i.status,location:i.location||null,expandedDevices:i.expanded_devices,profiles:profiles.map((p,n)=>({name:i.profiles[n],etag:p.etag}))})};
}
export async function nicOptions(client,name){return (await context(client,name)).view;}
async function reviewContext(client,name,body={}){
  if(!['add','remove'].includes(body.action)||typeof body.key!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(body.key))fail('Choose add/remove and a device key of up to 32 letters, digits, underscores or hyphens.',400);
  const ctx=await context(client,name),{i,view}=ctx;if(view.blockers.length)fail(view.blockers.join(' '));
  let device,network=null;
  if(body.action==='add'){
    if(typeof body.interfaceName!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,14}$/.test(body.interfaceName)||!valid(body.network))fail('Choose a network and a guest interface name of up to 15 letters, digits, underscores or hyphens.',400);
    if(Object.hasOwn(i.expanded_devices,body.key)||Object.hasOwn(i.devices,body.key)||ctx.profileKeys.has(body.key))fail('Device key is already in use or defined by a profile.');
    if(view.nics.some(n=>n.name===body.interfaceName))fail('Guest interface name is already in use.');
    if(!view.networks.some(n=>n.name===body.network))fail('Selected network is unavailable on this member.');
    network=await client.getMemberNetwork(body.network,i.location||undefined);if(!attachable(network)||network.name!==body.network)fail('Selected network changed or cannot be attached.');
    device=nicDeviceFor(network,body.interfaceName);
  }else{
    const nic=view.nics.find(n=>n.key===body.key);if(!nic||!nic.removable)fail('Only instance-local NICs without a profile definition can be removed here.');
    if(view.nics.length<=1)fail('The last interface is protected here; use Control with a recovery plan.');
    device=i.devices[body.key];
  }
  const networkIdentity=network?{name:network.name,type:network.type,managed:network.managed,status:network.status,config:network.config,locations:network.locations}:null;
  return {...ctx,review:{...view,action:body.action,key:body.key,interfaceName:device.name||body.key,network:network?.name||device.network||device.parent||'',device:{type:'nic',name:device.name||body.key,network:device.network||null,parent:device.parent||null,nictype:device.nictype||null},revision:hash({revision:ctx.revision,action:body.action,key:body.key,device,network:networkIdentity})},device};
}
export async function nicPreview(client,name,body){return (await reviewContext(client,name,body)).review;}
export async function applyNic(client,name,body){
  const ctx=await reviewContext(client,name,body),r=ctx.review;
  if(body.confirmName!==name||body.confirmDevice!==r.key)fail('Confirm the exact instance name and device key.',400);
  if(body.expectedUuid!==r.instance.uuid||body.revision!==r.revision)fail('Instance, profiles, member or selected network changed; review again.');
  const final=await client.getInstance(name);if(final.config?.['volatile.uuid']!==r.instance.uuid||final.status!=='Stopped'||(final.location||null)!==r.instance.location)fail('Instance identity, placement or state changed immediately before apply.');
  const devices={...ctx.i.devices};if(r.action==='add')devices[r.key]=ctx.device;else delete devices[r.key];
  const i=ctx.i;
  try{await client.updateInstanceConditional(name,{architecture:i.architecture,config:i.config,devices,ephemeral:i.ephemeral,profiles:i.profiles,description:i.description||''},ctx.version.etag);}catch(e){if(e.statusCode===412)fail('Instance configuration changed at apply; review again.');fail('NIC change completion is unconfirmed. Inspect devices before retrying. No retry or rollback was performed.');}
  const after=await client.getInstance(name),observed=after.devices?.[r.key];
  if(after.config?.['volatile.uuid']!==r.instance.uuid||after.status!=='Stopped'||(after.location||null)!==r.instance.location||(r.action==='add'?hash(observed)!==hash(ctx.device):Object.hasOwn(after.devices||{},r.key)||Object.hasOwn(after.expanded_devices||{},r.key)))fail('NIC change completion is unconfirmed. Inspect the instance before retrying.');
  return {ok:true,action:r.action,key:r.key,status:'Stopped',connectivity:'Unverified'};
}
