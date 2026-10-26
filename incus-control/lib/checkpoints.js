import {createHash} from 'node:crypto';
import {normalizeSnapshot} from './snapshot.js';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const bytes=v=>Number.isFinite(v)&&v>=0?v:null;
export async function checkpointOptions(client,name){
  const [instance,snaps,operations]=await Promise.all([client.getInstance(name),client.listSnapshots(name),client.listOperations()]);
  const uuid=instance?.config?.['volatile.uuid'];if(instance?.name!==name||typeof uuid!=='string'||!uuid||uuid.length>128)fail('Stable instance identity unavailable',503);
  if(!Array.isArray(snaps)||snaps.length>1000||!operations||Array.isArray(operations)||typeof operations!=='object')fail('Complete snapshot/operation inventory unavailable',503);
  const opRows=Object.values(operations).flat();if(opRows.some(o=>!o||typeof o.status_code!=='number'))fail('Operation state unavailable',503);
  const snapshots=snaps.map(s=>{const v=normalizeSnapshot(s);if(v.name.startsWith(name+'/'))v.name=v.name.slice(name.length+1);if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v.name))fail('Snapshot identity unavailable',503);return v;}).sort((a,b)=>a.name.localeCompare(b.name));
  if(new Set(snapshots.map(s=>s.name)).size!==snapshots.length)fail('Ambiguous snapshot identity',503);
  const disks=Object.entries(instance.expanded_devices||instance.devices||{}).filter(([,d])=>d.type==='disk'&&d.source!=='cloud-init:config');
  const roots=disks.filter(([,d])=>d.path==='/');if(roots.length!==1||!roots[0][1].pool)fail('Root storage pool unavailable',503);
  const poolName=roots[0][1].pool,target=instance.location||undefined;
  const [pool,resources]=await Promise.all([client.getStoragePool(poolName,target),client.storagePoolResources(poolName,target)]);
  const total=bytes(resources?.space?.total),used=bytes(resources?.space?.used),available=total!==null&&used!==null&&used<=total?total-used:null,minimumFree=total?Math.max(2*1024**3,Math.ceil(total*.15)):null;
  const blockers=[];if(!['Running','Stopped'].includes(instance.status))blockers.push('The instance must be Running or Stopped.');
  if(!['btrfs','zfs','ceph'].includes(pool?.driver))blockers.push('This snapshot flow supports Btrfs, ZFS and Ceph pools only.');
  if(available===null||!minimumFree)blockers.push('Storage headroom is unavailable.');else if(available<minimumFree)blockers.push('The pool is below its 2 GiB / 15% free-space reserve.');
  const affectsInstance=o=>{
    if(o.status_code>=200)return false;
    const refs=o.resources?.instances;if(!Array.isArray(refs)||!refs.length)return true;
    return refs.some(ref=>{try{const url=new URL(ref,'https://incus.invalid'),m=url.pathname.match(/^\/1\.0\/instances\/([^/]+)(?:\/|$)/);return url.origin!=='https://incus.invalid'||!m||decodeURIComponent(m[1])===name;}catch{return true;}});
  };
  if(opRows.some(affectsInstance))blockers.push('Incus reports an active operation for this instance or an unscoped operation. Wait for it to finish before changing snapshots.');
  const dependent=d=>d.dependent!==undefined&&![false,0,'','false','0','no','off'].includes(typeof d.dependent==='string'?d.dependent.trim().toLowerCase():d.dependent);
  const dependentDisks=disks.filter(([,d])=>d.path!=='/'&&dependent(d)).map(([device,d])=>({name:device,pool:typeof d.pool==='string'?d.pool:null}));
  if(dependentDisks.length)blockers.push('Dependent custom volumes would be included by Incus. Coordinated volume capacity review is required before using this snapshot flow.');
  const excludedDisks=disks.filter(([,d])=>d.path!=='/'&&!dependent(d)).map(([device,d])=>({name:device,pool:typeof d.pool==='string'?d.pool:null}));
  const expiry=instance.expanded_config?.['snapshots.expiry']??instance.config?.['snapshots.expiry']??'';
  const identity={name,uuid,type:instance.type,status:instance.status,location:instance.location||null,pool:poolName,driver:pool?.driver,expiry,dependentDisks,excludedDisks,snapshots:snapshots.map(s=>s.name)};
  const revision=createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return {instance:{name,uuid,type:instance.type,status:instance.status,location:instance.location||null},expiryPolicy:expiry,snapshots,pool:{name:poolName,driver:pool?.driver||'Unknown',total,used,available,minimumFree},dependentDisks,excludedDisks,blockers,revision,warnings:['Local snapshots depend on the source pool and do not replace separate backups.','Only the instance root volume/configuration is checkpointed. Attached custom volumes, host mounts and external services need separate protection.','Guest memory is not saved. Applications are not quiesced; application consistency and restore verification are unconfirmed.']};
}
export async function checkpointPreview(client,name,body={}){
  if(typeof body.snapshotName!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(body.snapshotName)||body.snapshotName.includes('..'))fail('Use a snapshot name of up to 63 letters, digits, dots, underscores or hyphens, starting with a letter or digit.');
  const view=await checkpointOptions(client,name);if(view.snapshots.some(s=>s.name===body.snapshotName))fail('A snapshot already uses this name',409);
  if(view.blockers.length)fail(view.blockers.join(' '),409);
  return {...view,snapshotName:body.snapshotName,stateful:false};
}
export async function createCheckpoint(client,name,body){
  const review=await checkpointPreview(client,name,body);
  if(body.confirmName!==name)fail('Confirm the exact instance name');
  if(body.expectedUuid!==review.instance.uuid||body.revision!==review.revision)fail('Instance identity/state or snapshot inventory changed; review again',409);
  const final=await client.getInstance(name);if(final.config?.['volatile.uuid']!==review.instance.uuid||final.status!==review.instance.status)fail('Instance changed immediately before snapshot creation',409);
  await client.createSnapshot(name,review.snapshotName,false);
  const [after,snapshots]=await Promise.all([client.getInstance(name),client.listSnapshots(name)]);
  if(after.config?.['volatile.uuid']!==review.instance.uuid||!Array.isArray(snapshots)||!snapshots.some(s=>s.name===review.snapshotName||s.name===name+'/'+review.snapshotName))fail('Snapshot creation completion is unconfirmed. Inspect the target before retrying.',409);
  return {ok:true,name:review.snapshotName,stateful:false,applicationConsistency:'Unverified'};
}

// Hash private snapshot configuration without returning it to the browser or audit log.
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export async function checkpointActionPreview(client,name,body={}){
  if(!['restore','delete'].includes(body.action))fail('Choose restore or delete');
  if(typeof body.snapshotName!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(body.snapshotName)||body.snapshotName.includes('..'))fail('Invalid snapshot name');
  const view=await checkpointOptions(client,name),snapshot=view.snapshots.find(s=>s.name===body.snapshotName);
  if(!snapshot)fail('Snapshot no longer exists; refresh the inventory',409);
  if(!snapshot.createdAt||!Number.isFinite(Date.parse(snapshot.createdAt)))fail('Stable snapshot creation identity unavailable',409);
  const raw=await client.getSnapshot(name,body.snapshotName);
  if(!raw||![body.snapshotName,name+'/'+body.snapshotName].includes(raw.name)||raw.created_at!==snapshot.createdAt)fail('Snapshot identity changed during review',409);
  const normalized=normalizeSnapshot(raw);if(normalized.stateful!==snapshot.stateful||normalized.expiresAt!==snapshot.expiresAt)fail('Snapshot metadata changed during review',409);
  const current=await client.getInstance(name);if(current.config?.['volatile.uuid']!==view.instance.uuid||current.status!==view.instance.status)fail('Instance changed during review',409);
  const currentConfig={config:current.config,devices:current.devices,profiles:current.profiles,expanded_config:current.expanded_config,expanded_devices:current.expanded_devices};
  let blockers=view.blockers;
  // Deletion can recover space; it must not depend on the free-space reserve.
  if(body.action==='delete')blockers=blockers.filter(b=>!b.startsWith('Storage headroom')&&!b.startsWith('The pool is below'));
  if(body.action==='restore'){
    if(view.instance.status!=='Stopped')blockers.push('Stop the instance before reviewing a restore. It will remain stopped afterward.');
    if(snapshot.stateful)blockers.push('This workflow restores disk-only snapshots. Stateful snapshots require a separate recovery plan.');
    const disks=Object.values(raw.expanded_devices||raw.devices||{}).filter(d=>d.type==='disk'&&d.source!=='cloud-init:config'),roots=disks.filter(d=>d.path==='/');
    if(roots.length!==1||roots[0].pool!==view.pool.name)blockers.push('Snapshot root pool differs or cannot be verified.');
    if(disks.some(d=>d.path!=='/'&&d.dependent!==undefined&&![false,0,'','false','0','no','off'].includes(typeof d.dependent==='string'?d.dependent.trim().toLowerCase():d.dependent)))blockers.push('Snapshot contains dependent custom volumes; coordinated recovery is required.');
  }
  if(blockers.length)fail(blockers.join(' '),409);
  const revision=createHash('sha256').update(JSON.stringify({revision:view.revision,snapshot:canonical(raw),current:canonical(currentConfig),action:body.action})).digest('hex');
  return {...view,revision,action:body.action,snapshotName:body.snapshotName,snapshot,warnings:body.action==='restore'?['Restore overwrites the current root filesystem and instance configuration, including devices and profile assignments, with the snapshot version. Changes since the snapshot can be lost.','Attached disks and external services are not rolled back. Snapshot application consistency is unverified.','The instance stays stopped. No automatic backup, restart, retry or rollback is performed. If Incus rejects the restore, inspect its state; newer snapshots are not removed automatically.']:['Deletion permanently removes this snapshot recovery point. The instance and separate backups are not deleted.','Space reclamation depends on the storage driver and shared blocks; immediate free-space growth is not guaranteed.']};
}
export async function applyCheckpointAction(client,name,body){
  const review=await checkpointActionPreview(client,name,body);
  if(body.confirmName!==name||body.confirmSnapshot!==review.snapshotName)fail('Confirm the exact instance and snapshot names');
  if(body.expectedUuid!==review.instance.uuid||body.revision!==review.revision)fail('Instance or snapshot changed; review again',409);
  const final=await client.getInstance(name);if(final.config?.['volatile.uuid']!==review.instance.uuid||final.status!==review.instance.status)fail('Instance changed immediately before snapshot action',409);
  if(review.action==='restore')await client.restoreCheckpoint(name,review.snapshotName);else await client.deleteSnapshot(name,review.snapshotName);
  const [after,snaps]=await Promise.all([client.getInstance(name),client.listSnapshots(name)]);
  const retained=Array.isArray(snaps)&&snaps.some(s=>s.name===review.snapshotName||s.name===name+'/'+review.snapshotName);
  if(after.config?.['volatile.uuid']!==review.instance.uuid||!Array.isArray(snaps)||(review.action==='delete'?retained:after.status!=='Stopped'||!retained))fail('Snapshot action completion is unconfirmed. Inspect the instance and snapshots before retrying.',409);
  return {ok:true,action:review.action,name:review.snapshotName,applicationConsistency:'Unverified'};
}
