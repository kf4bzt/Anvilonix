import {createHash} from 'node:crypto';
import {parsePoolSizeBytes} from './storagePoolForm.js';
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const etag=v=>typeof v==='string'&&/^"[a-fA-F0-9]{64}"$/.test(v);
const canonical=v=>Array.isArray(v)?v.map(canonical):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))??'null').digest('hex');
const bytes=v=>{const n=typeof v==='string'?parsePoolSizeBytes(v):null;return Number.isSafeInteger(n)&&n>0?n:null;};
const missingState='Btrfs VMs need an explicit root-device size.state quota before expansion. Use Set state quota below, then review the disk expansion again.';
function busy(operations,name){
 if(!object(operations))fail('Complete operation inventory unavailable',503);
 return Object.values(operations).flat().some(o=>{if(!o||!Number.isInteger(o.status_code))fail('Operation state unavailable',503);if(o.status_code>=200)return false;const refs=o.resources?.instances;if(!Array.isArray(refs)||!refs.length)return true;return refs.some(ref=>{try{const u=new URL(ref,'https://incus.invalid'),m=u.pathname.match(/^\/1\.0\/instances\/([^/]+)(?:\/|$)/);return u.origin!=='https://incus.invalid'||!m||decodeURIComponent(m[1])===name;}catch{return true;}});});
}
async function context(client,name){
 const version=await client.getInstanceVersion(name),i=version?.instance;
 if(i?.name!==name||!valid(i.config?.['volatile.uuid'])||!etag(version.etag)||!object(i.config)||!object(i.devices)||!object(i.expanded_devices)||!Array.isArray(i.profiles)||i.profiles.length>32||i.profiles.some(p=>!valid(p))||new Set(i.profiles).size!==i.profiles.length||i.location&&!valid(i.location))fail('Complete instance identity/configuration unavailable',503);
 const [profiles,operations]=await Promise.all([Promise.all(i.profiles.map(p=>client.getProfileVersion(p))),client.listOperations()]);
 profiles.forEach((v,n)=>{if(v?.profile?.name!==i.profiles[n]||!etag(v.etag)||!object(v.profile.devices))fail('Assigned profile version unavailable',503);});
 const roots=Object.entries(i.expanded_devices).filter(([,d])=>d?.type==='disk'&&d.path==='/'),blockers=[];
 if(!['container','virtual-machine'].includes(i.type))blockers.push('Only Linux containers and virtual machines are supported.');
 if(i.status!=='Stopped')blockers.push('Stop this instance before expanding its disk. It will remain stopped.');
 if(busy(operations,name))blockers.push('Wait for target or unscoped Incus operations to finish.');
 const [key,root]=roots.length===1?roots[0]:[null,null],currentBytes=bytes(root?.size);
 if(!root||!valid(key)||!valid(root.pool)||root.source||(i.type==='container'&&root['size.state'])||root['initial.size'])blockers.push('A single standard pool-backed root disk is required.');
 if(!currentBytes)blockers.push('An explicit, finite current disk size is required; unlimited or unknown quotas cannot be expanded here.');
 let pool=null,capacity=null,volumeVersion=null,vm=null;
 if(root&&valid(root.pool)){
  const target=i.location||undefined;
  const [p,r]=await Promise.all([client.getStoragePool(root.pool,target),client.storagePoolResources(root.pool,target)]);
  if(p?.name!==root.pool||typeof p.driver!=='string'||!object(p.config))fail('Storage pool identity/configuration unavailable',503);
  pool=p;
  if(!['btrfs','zfs','ceph'].includes(p.driver)||p.status!=='Created')blockers.push('Expansion requires an available Btrfs, ZFS or Ceph pool.');
  const total=r?.space?.total,used=r?.space?.used;
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(used)||total<=0||used<0||used>total)blockers.push('Reliable storage headroom is unavailable on this member.');
  else capacity={totalBytes:total,freeBytes:total-used,reserveBytes:Math.max(2*1024**3,Math.ceil(total*.15))};
 }
 if(i.type==='virtual-machine'&&root&&valid(root.pool)){
  volumeVersion=await client.getVmRootVolumeVersion(root.pool,name,i.location||undefined);const v=volumeVersion?.volume;
  if(v?.name!==name||v.type!=='virtual-machine'||v.content_type!=='block'||!object(v.config)||!etag(volumeVersion.etag)||(v.location||null)!==(i.location||null))fail('VM root block-volume identity/version unavailable',503);
  if(v.config.size&&(!bytes(v.config.size)||bytes(v.config.size)>currentBytes))blockers.push('Stored VM volume size conflicts with the root-device size. Review storage configuration in Control first.');
  const blockType=v.config['block.type']||pool?.config['volume.block.type']||'raw';
  if(blockType!=='raw')blockers.push('Only raw VM root block volumes are supported in this flow.');
  const stateSize=root['size.state']||null,stateBytes=bytes(stateSize);
  if(stateSize&&!stateBytes)blockers.push('VM state-volume size is not a finite positive size.');
  if(v.config['size.state']&&(!bytes(v.config['size.state'])||!stateBytes||bytes(v.config['size.state'])>stateBytes))blockers.push('Root-device and stored VM state-volume limits differ. Review them in Control before expanding.');
  if(pool?.driver==='btrfs'&&!stateBytes)blockers.push(missingState);
  vm={blockType,stateSize,stateBytes,requiresDoubleState:pool?.driver==='btrfs',guestCapacity:'Unverified'};
 }
 const view={instance:{name,uuid:i.config['volatile.uuid'],type:i.type,status:i.status,location:i.location||null},disk:{key,pool:root?.pool||null,driver:pool?.driver||null,currentSize:root?.size||null,currentBytes,inherited:key?!Object.hasOwn(i.devices,key):false},capacity,vm,blockers,canSetStateQuota:i.type==='virtual-machine'&&pool?.driver==='btrfs'&&blockers.filter(b=>b!==missingState).length===0};
 // Capacity changes naturally; revalidate it at apply, without invalidating a review for normal disk activity.
 const revision=hash({etag:version.etag,uuid:view.instance.uuid,status:i.status,location:i.location||null,expandedDevices:i.expanded_devices,profiles:profiles.map(v=>({name:v.profile.name,etag:v.etag})),pool:pool?{name:pool.name,driver:pool.driver,status:pool.status,config:pool.config}:null,volume:volumeVersion?{etag:volumeVersion.etag,config:volumeVersion.volume.config,location:volumeVersion.volume.location}:null});
 return {i,version,key,root,view,revision,volumeVersion};
}
export async function rootDiskOptions(client,name){return (await context(client,name)).view;}
async function reviewContext(client,name,body){
 if(typeof body?.size!=='string'||body.size.trim()!==body.size||! /^[1-9]\d{0,5}(MiB|GiB|TiB)$/.test(body.size)||!bytes(body.size))fail('Enter a positive whole disk size such as 20GiB.',400);
 const ctx=await context(client,name),v=ctx.view;if(v.blockers.length)fail(v.blockers.join(' '));
 const requestedBytes=bytes(body.size),growthBytes=requestedBytes-v.disk.currentBytes;
 if(growthBytes<=0)fail('The new size must be larger than the current size. Shrinking is not supported.',400);
 if(v.vm?.requiresDoubleState&&v.vm.stateBytes<2*requestedBytes)fail('Btrfs VM state-volume quota must be at least twice the proposed disk size. Use Set state quota to increase size.state, then review again.');
 if(growthBytes+v.capacity.reserveBytes>v.capacity.freeBytes)fail('Insufficient storage headroom for this increase and the safety reserve.');
 return {...ctx,review:{...v,size:body.size,requestedBytes,growthBytes,revision:hash({context:ctx.revision,size:body.size}),warnings:['Disk expansion cannot be undone here. Verify that you have a recoverable backup before continuing.','An inherited root disk becomes an instance-local override; the shared profile is not edited. Other devices and configuration are preserved.','Headroom is checked again before apply. Quotas do not reserve physical space, and concurrent writes can consume capacity.','The instance stays stopped. Completion verifies the Incus disk configuration, not guest free space or application health.',...(v.vm?['This expands the VM virtual disk only. After starting the VM, inspect its disk and use the guest operating system’s tools if partitions or filesystems still need growing. No guest disk commands are run automatically.',...(v.vm.requiresDoubleState?['Btrfs VM state-volume quota must already cover at least twice the new root size. This action preserves that quota; Btrfs snapshot and copy-on-write risks still apply.']:[])]:[])]}};
}
export async function rootDiskPreview(client,name,body){return (await reviewContext(client,name,body)).review;}
export async function expandRootDisk(client,name,body){
 const ctx=await reviewContext(client,name,body),r=ctx.review,i=ctx.i;
 if(body.confirmName!==name||body.confirmSize!==r.size)fail('Confirm the instance name and new disk size.',400);
 if(body.expectedUuid!==r.instance.uuid||body.revision!==r.revision)fail('Instance, profile, disk or pool configuration changed; review again.');
 const final=await client.getInstance(name);if(final.config?.['volatile.uuid']!==r.instance.uuid||final.status!=='Stopped'||(final.location||null)!==r.instance.location)fail('Instance identity, state or member changed before apply.');
 const devices={...i.devices,[ctx.key]:{...ctx.root,size:r.size}};
 try{await client.updateInstanceConditional(name,{architecture:i.architecture,config:i.config,devices,ephemeral:i.ephemeral,profiles:i.profiles,description:i.description||''},ctx.version.etag);}catch(e){if(e.statusCode===412)fail('Instance changed at apply; review again.');fail('Disk expansion completion is unconfirmed. Inspect before retrying; no retry or rollback was performed.');}
 const after=await client.getInstance(name);
 if(after.config?.['volatile.uuid']!==r.instance.uuid||after.status!=='Stopped'||(after.location||null)!==r.instance.location||hash(after.devices)!==hash(devices)||bytes(after.expanded_devices?.[ctx.key]?.size)!==r.requestedBytes||hash(after.profiles)!==hash(i.profiles))fail('Disk expansion completion is unconfirmed. Inspect root disk configuration before retrying.');
 if(ctx.volumeVersion){const v=(await client.getVmRootVolumeVersion(ctx.root.pool,name,i.location||undefined))?.volume,before=ctx.volumeVersion.volume;if(v?.name!==name||v.type!=='virtual-machine'||v.content_type!=='block'||(v.location||null)!==(i.location||null)||v.config?.['volatile.uuid']!==before.config['volatile.uuid']||(v.config?.['size.state']&&(!bytes(v.config['size.state'])||bytes(v.config['size.state'])>r.vm.stateBytes))||after.expanded_devices?.[ctx.key]?.['size.state']!==ctx.root['size.state'])fail('VM disk/state-volume configuration is unconfirmed. Inspect before retrying.');}
 return {ok:true,size:r.size,status:'Stopped',verification:'Incus root disk configuration verified; guest capacity unverified'};
}

async function quotaContext(client,name,body){
 if(typeof body?.size!=='string'||body.size.trim()!==body.size||! /^[1-9]\d{0,5}(MiB|GiB|TiB)$/.test(body.size)||!bytes(body.size))fail('Enter a positive whole state quota such as 80GiB.',400);
 const ctx=await context(client,name),v=ctx.view;if(!v.canSetStateQuota)fail('State-quota setup requires a stopped Btrfs VM with a standard raw root disk, valid storage headroom and no active operations or conflicting settings.');
 const requestedBytes=bytes(body.size);
 if(requestedBytes<2*v.disk.currentBytes)fail('State quota must be at least twice the current root-disk size.',400);
 if(v.vm.stateBytes&&requestedBytes<=v.vm.stateBytes)fail('New state quota must exceed the existing explicit quota. Reductions are not supported here.',400);
 if(requestedBytes+v.capacity.reserveBytes>v.capacity.freeBytes)fail('Insufficient free storage for the full proposed quota and safety reserve.');
 return {...ctx,review:{...v,stateQuota:true,size:body.size,requestedBytes,revision:hash({context:ctx.revision,operation:'state-quota',size:body.size}),warnings:['This sets an explicit Btrfs state-volume quota. The root virtual-disk size stays unchanged.','A default quota is replaced by the reviewed explicit limit. Existing explicit quotas can only be increased here.','The full proposed quota plus the safety reserve must fit in current pool free space. Quotas do not reserve physical storage or eliminate Btrfs copy-on-write and snapshot risks.','An inherited root device becomes an instance-local override. Shared profiles, guest filesystems and other devices are preserved.','The VM stays stopped. No guest commands, disk expansion, automatic restart, retry or rollback are performed.']}};
}
export async function stateQuotaPreview(client,name,body){return (await quotaContext(client,name,body)).review;}
export async function setStateQuota(client,name,body){
 const ctx=await quotaContext(client,name,body),r=ctx.review,i=ctx.i;
 if(body.confirmName!==name||body.confirmSize!==r.size)fail('Confirm the instance name and state quota.',400);
 if(body.expectedUuid!==r.instance.uuid||body.revision!==r.revision)fail('Instance, profile, root disk, state volume or pool changed; review again.');
 const final=await client.getInstance(name);if(final.config?.['volatile.uuid']!==r.instance.uuid||final.status!=='Stopped'||(final.location||null)!==r.instance.location)fail('Instance identity, state or member changed before apply.');
 const devices={...i.devices,[ctx.key]:{...ctx.root,'size.state':r.size}};
 try{await client.updateInstanceConditional(name,{architecture:i.architecture,config:i.config,devices,ephemeral:i.ephemeral,profiles:i.profiles,description:i.description||''},ctx.version.etag);}catch(e){if(e.statusCode===412)fail('Instance changed at apply; review again.');fail('State quota completion is unconfirmed. Inspect settings before retrying; no retry or rollback was performed.');}
 const after=await client.getInstance(name),v=(await client.getVmRootVolumeVersion(ctx.root.pool,name,i.location||undefined))?.volume;
 if(after.config?.['volatile.uuid']!==r.instance.uuid||after.status!=='Stopped'||(after.location||null)!==r.instance.location||hash(after.devices)!==hash(devices)||hash(after.profiles)!==hash(i.profiles)||bytes(after.expanded_devices?.[ctx.key]?.size)!==r.disk.currentBytes||bytes(after.expanded_devices?.[ctx.key]?.['size.state'])!==r.requestedBytes||v?.name!==name||v.type!=='virtual-machine'||v.content_type!=='block'||(v.location||null)!==r.instance.location||v.config?.['volatile.uuid']!==ctx.volumeVersion.volume.config['volatile.uuid'])fail('State quota completion is unconfirmed. Inspect the VM before retrying.');
 return {ok:true,stateQuota:r.size,rootSize:r.disk.currentSize,status:'Stopped'};
}
