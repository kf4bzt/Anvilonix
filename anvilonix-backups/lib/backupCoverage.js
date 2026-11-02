import {archiveLimitGiB as parseLimit} from './archiveLimit.js';
import {createHash} from 'node:crypto';
const GiB=1024**3;
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
export function sizeBytes(value){
 const m=String(value??'').match(/^(\d+(?:\.\d+)?)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)?$/i);if(!m)return null;
 const unit=(m[2]||'B').toLowerCase(),units={b:1,kib:1024,mib:1024**2,gib:GiB,tib:1024**4,kb:1000,mb:1000**2,gb:1000**3,tb:1000**4};const n=Math.ceil(Number(m[1])*units[unit]);return Number.isSafeInteger(n)&&n>0?n:null;
}
export async function backupCoverage({client,source,instance,scope='full',includeSnapshots=true,destinationMode='local',archiveLimitGiB=null,destinationCapacity,resolveSource}){
 if(!['full','system'].includes(scope)||typeof includeSnapshots!=='boolean')throw Object.assign(Error('Choose valid backup coverage'),{statusCode:400,expose:true});
 if(!['local','target','s3'].includes(destinationMode))throw Object.assign(Error('Invalid backup destination mode'),{statusCode:400,expose:true});
 const direct=destinationMode==='s3',limit=parseLimit(archiveLimitGiB,destinationMode);
 const explicitLimit=limit!==null;
 const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
 if(resolveSource){const current=await resolveSource(source.id);if(current?.type!=='incus'||current.apiUrl!==source.apiUrl||!pin(current.fingerprint)||pin(current.fingerprint)!==pin(source.fingerprint))throw Object.assign(Error('Source connection changed. Review again; export not started'),{statusCode:409,expose:true,backupDeferred:true});}
 const i=await client.getInstance(instance),host=i.location||'',devices=i.expanded_devices||i.devices;
 const blockers=[],warnings=['Live exports do not establish application consistency.',direct?'S3 streaming avoids a full local archive. Driver temporary space, host pressure and S3 capacity still require monitoring.':'Only local capacity is checked; an additional off-site copy is verified after local storage.'];
 if(!devices||!i.config?.['volatile.uuid'])blockers.push('Instance identity or expanded devices are unavailable.');
 const entries=Object.entries(devices||{}),root=entries.find(([,d])=>d.type==='disk'&&d.path==='/')?.[1];
 if(entries.length>128)throw Object.assign(Error('Too many devices to review'),{statusCode:409,expose:true});
 const data=entries.filter(([,d])=>d.type==='disk'&&d.path!=='/'&&d.pool&&d.source);
 if(entries.some(([,d])=>d.type==='disk'&&d.path!=='/'&&!d.pool&&d.source&&!['agent:config','cloud-init:config'].includes(d.source)))blockers.push('Host-mounted disks require a separate backup plan.');
 if(!root?.pool||!valid(root.pool))blockers.push('Root storage pool is unavailable.');
 const info=await client.getServerInfo(host),version=info.environment?.server_version||'';
 if(direct&&!info.api_extensions?.includes('direct_backup'))blockers.push('This member does not advertise direct backup streaming. No local fallback will run.');
 const dependentSupported=Array.isArray(info.api_extensions)&&info.api_extensions.includes('dependent');
 if(data.length&&!dependentSupported)blockers.push('Dependent-volume behavior cannot be verified on this Incus version.');
 const snapshots=await client.listSnapshots(instance),snapshotNames=snapshots.map(s=>typeof s==='string'?s:s.name).sort();
 const disks=[],identities=[];
 if(root?.pool){
  const v=await client.getStorageVolume(root.pool,i.type,instance,host),bytes=sizeBytes(root.size)||sizeBytes(v.config?.size);
  const history=snapshots.map(s=>({name:typeof s==='string'?s:s.name,stateful:s.stateful===true,size:Object.values(s.expanded_devices||s.devices||{}).find(d=>d.type==='disk'&&d.path==='/')?.size||null}));
  if(includeSnapshots&&history.some(s=>s.stateful))blockers.push('Stateful snapshots require a separate memory and disk capacity review.');
  if(!explicitLimit&&includeSnapshots&&history.some(s=>!sizeBytes(s.size)))blockers.push('Historical system disk limits are unavailable. Exclude snapshots or use a separate capacity review.');
  identities.push({rootSize:v.config?.size||null,history});
  disks.push({name:'System disk',pool:root.pool,bytes,included:true,snapshots:includeSnapshots?snapshotNames.length:0,snapshotBytes:includeSnapshots?history.reduce((n,s)=>n+(sizeBytes(s.size)||0),0):0});
 }
 for(const [name,d] of data){
  if(!valid(d.pool)||!valid(d.source)){blockers.push('Attached volume identity is unsupported.');continue;}
  const dependent=['true','1','yes','on'].includes(String(d.dependent||'').toLowerCase()),included=scope==='full'&&dependent;
  if(scope==='full'&&!dependent)blockers.push('Full coverage is unavailable: '+name+' is not marked dependent and Incus excludes it. Review a separate data backup plan.');
  const v=await client.getStorageVolume(d.pool,'custom',d.source,host),snaps=await client.listStorageVolumeSnapshots(d.pool,'custom',d.source,host);
  const names=snaps.map(s=>typeof s==='string'?s:s.name).sort();
  const history=snaps.map(s=>({name:typeof s==='string'?s:s.name,size:s.config?.size||null}));
  if(!explicitLimit&&included&&includeSnapshots&&history.some(s=>!sizeBytes(s.size)))blockers.push('Historical attached volume limits are unavailable. Exclude snapshots or use a separate capacity review.');
  identities.push({name,pool:d.pool,source:d.source,size:v.config?.size||null,contentType:v.content_type,snapshots:history});
  disks.push({name,pool:d.pool,volume:d.source,bytes:sizeBytes(v.config?.size),included,reason:!dependent?'Incus excludes this disk because it is not marked dependent.':scope==='system'?'Excluded by system disk only selection.':null,snapshots:included&&includeSnapshots?names.length:0,snapshotBytes:included&&includeSnapshots?history.reduce((n,s)=>n+(sizeBytes(s.size)||0),0):0});
 }
 if(scope==='system'&&data.length)warnings.push('Attached data volumes are excluded. This archive is partial; automated recovery is disabled until its dependencies can be isolated.');
 if(scope==='full'&&disks.some(d=>d.volume&&d.included))warnings.push('Dependent data volumes are included. Automated recovery requires a separate dependency review.');
 if(scope==='full'&&disks.some(d=>!d.included))warnings.push('Some attached data is excluded by Incus. Full coverage cannot be confirmed.');
 if(!explicitLimit&&disks.some(d=>d.included&&!d.bytes))blockers.push('An included disk has no known capacity limit. Set a limit or use a separately reviewed backup plan.');
 const sum=disks.filter(d=>d.included).reduce((n,d)=>n+(d.bytes||0)+(d.snapshotBytes||0),0);
 if(explicitLimit)warnings.push(`Explicit S3 transfer limit: ${limit} GiB compressed. The upload stops if this limit is exceeded; a complete archive is not guaranteed to fit. This does not set a guest disk quota or limit Incus temporary space, CPU or memory. Existing snapshot history is preserved.`);
 const boundBytes=explicitLimit?limit*GiB:Math.ceil(sum*1.1)+GiB;if(!Number.isSafeInteger(boundBytes))blockers.push('Backup size bound is unsupported.');
 const destination=direct?{available:null,total:0}:await destinationCapacity(),reserveBytes=Math.max(2*GiB,Math.ceil((destination.total||0)*0.05));
 if(!direct&&(!Number.isFinite(destination.available)||destination.available<boundBytes+reserveBytes))blockers.push('Local backup storage cannot hold the conservative archive bound plus reserve.');
 const staging=info.config?.['storage.backups_volume']||'';
 let stagingAvailable=null;
 const split=staging.split('/');
 if(!direct&&split.length===2&&split.every(valid)){
  const volume=await client.getStorageVolume(split[0],'custom',split[1],host),pool=await client.getStoragePoolResources(split[0],host);
  stagingAvailable=pool.space?.total-pool.space?.used;
  const quota=sizeBytes(volume.config?.size);if(quota){const state=await client.getStorageVolumeState(split[0],'custom',split[1],host);if(!Number.isFinite(state.usage?.used))stagingAvailable=null;else stagingAvailable=Math.min(stagingAvailable,quota-state.usage.used);}
 }else if(!direct)blockers.push('A verified dedicated staging volume is required for reviewed exports.');
 if(!direct&&(!Number.isFinite(stagingAvailable)||stagingAvailable<boundBytes+2*GiB))blockers.push('Staging capacity is unknown or below the archive bound plus reserve.');
 if(direct&&boundBytes>312*GiB)blockers.push('Archive bound exceeds the 312 GiB streaming limit for 32 MiB multipart uploads. Use another reviewed storage strategy.');
 const revision=createHash('sha256').update(JSON.stringify({source:{id:source.id,apiUrl:source.apiUrl,fingerprint:source.fingerprint},uuid:i.config?.['volatile.uuid'],host,devices,rootSnapshots:snapshotNames,volumes:identities,scope,includeSnapshots,destinationMode,archiveLimitGiB:limit,staging,version})).digest('hex');
 return {instance,host,scope,includeSnapshots,destinationMode,archiveLimitGiB:limit,boundKind:explicitLimit?'transfer-limit':'capacity-bound',revision,disks,boundBytes,destinationAvailableBytes:destination.available,stagingAvailableBytes:stagingAvailable,reserveBytes,blockers,warnings,canStart:blockers.length===0,checkedAt:new Date().toISOString()};
}
