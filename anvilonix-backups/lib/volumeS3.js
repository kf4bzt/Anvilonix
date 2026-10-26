import {createHash} from 'node:crypto';
import {parseDocument} from 'yaml';
import {readBackupMetadata} from './backupMetadata.js';
import {sizeBytes} from './backupCoverage.js';
import {archiveLimitGiB} from './archiveLimit.js';
import {performDirectS3Backup} from './directS3Backup.js';
import {s3Storage,s3Identity} from './storageTargets/s3.js';
import {openPinnedStream} from './incusTransport.js';
export const validVolumePart=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
export const volumeHash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const volumeFail=(m,statusCode=409)=>{throw Object.assign(Error(m),{statusCode,expose:true});};
const resource=r=>({kind:'custom-volume',pool:r.pool,name:r.name,member:r.member||'standalone',standalone:!r.member});
export function volumeArchiveKey(row){const r=row.resource;if(row.resourceKind!=='custom-volume'||![row.sourceId,row.name,r?.pool,r?.name,r?.member].every(validVolumePart))volumeFail('Volume archive identity is invalid');return `anvilonix/v1/volumes/${row.sourceId}/${r.pool}/${r.member}/${r.name}/${row.name}/archive.tar.gz`;}
export function parseVolumeIndex(text,name){
 const doc=parseDocument(text,{strict:true,uniqueKeys:true});if(doc.errors.length||Buffer.byteLength(text)>1024**2)volumeFail('Volume archive metadata is invalid');
 const v=doc.toJS({maxAliasCount:0}),vol=v?.config?.volume;
 if(v?.type!=='custom'||v.name!==name||!validVolumePart(v.pool)||!validVolumePart(v.backend)||typeof v.optimized!=='boolean'||vol?.name!==name||vol.type!=='custom'||!['filesystem','block'].includes(vol.content_type)||!Array.isArray(v.snapshots||[])||(v.snapshots||[]).length>1000||(v.snapshots||[]).some(x=>!validVolumePart(x)))volumeFail('Unsupported or mismatched custom-volume metadata');
 return {kind:'custom-volume',volume:name,pool:v.pool,driver:v.backend,optimized:v.optimized,contentType:vol.content_type,quotaBytes:sizeBytes(vol.config?.size),snapshotQuotaBytes:(v.config?.volume_snapshots||[]).map(s=>sizeBytes(s.config?.size)),snapshots:v.snapshots||[],indexDigest:volumeHash(text)};
}
export const readVolumeMetadata=args=>readBackupMetadata({...args,parseIndex:parseVolumeIndex,timeoutMs:30000});
export async function reviewVolume({client,source,pool,name,member,includeSnapshots,limitGiB,portable}){
 if(![pool,name].every(validVolumePart)||(member&&!validVolumePart(member))||typeof includeSnapshots!=='boolean'||typeof portable!=='boolean')volumeFail('Choose a valid volume, member and coverage',400);
 const ceiling=archiveLimitGiB(limitGiB,'s3');if(ceiling===null)volumeFail('Choose an explicit S3 transfer limit',400);
 const p=await client.getStoragePool(pool,member),v=await client.getStorageVolume(pool,'custom',name,member),info=await client.getServerInfo(member||'');
 if(p.status!=='Created'||!validVolumePart(p.driver)||v.name!==name||v.type!=='custom'||!['filesystem','block'].includes(v.content_type)||(v.location&&v.location!==member))volumeFail('Volume or member identity changed');
 if(!portable&&!['btrfs','zfs'].includes(p.driver))volumeFail('Choose portable export for this storage driver');
 if(!info.api_extensions?.includes('direct_backup')||!info.api_extensions.includes('custom_volume_backup'))volumeFail('This member does not advertise direct custom-volume backups');
 const snaps=await client.listStorageVolumeSnapshots(pool,'custom',name,member);if(snaps.length>1000)volumeFail('Too many snapshots for review');
 const instances=await client.listInstances();if(instances.length>2000)volumeFail('Instance inventory exceeds review limit');
 const attachments=instances.flatMap(i=>Object.entries(i.expanded_devices||i.devices||{}).filter(([,d])=>d.type==='disk'&&d.pool===pool&&d.source===name&&(!v.location||i.location===v.location)).map(([device,d])=>({instance:i.name,member:i.location||'',device,path:d.path,dependent:d.dependent||false,status:i.status}))).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 // The volume API is authoritative for all uses, including uses not recognized by this UI.
 if(!Array.isArray(v.used_by))volumeFail('Volume usage inventory is unavailable');
 let workingSpace=null;if(!portable&&p.driver==='btrfs')workingSpace=await volumeRestoreCapacity({client,pool,member,metadata:{quotaBytes:sizeBytes(v.config?.size),snapshotQuotaBytes:includeSnapshots?snaps.map(s=>sizeBytes(s.config?.size)):[],snapshots:includeSnapshots?snaps.map(s=>s.name):[]},archiveBytes:1,workingOnly:true});
 const identity={stagingVolume:workingSpace?.stagingVolume||null,source:{id:source.id,apiUrl:source.apiUrl,fingerprint:source.fingerprint},pool:{name:p.name||pool,driver:p.driver,config:p.config},volume:v,snapshots:snaps,attachments,includeSnapshots,ceiling,portable,member:member||''};
 return {workingSpace,resource:resource({pool,name,member}),driver:p.driver,contentType:v.content_type,includeSnapshots,portable,archiveLimitGiB:ceiling,boundBytes:ceiling*1024**3,snapshots:includeSnapshots?snaps.map(s=>s.name):[],attachments,usedBy:v.used_by,revision:volumeHash(identity),warnings:['This is a separate data-volume archive, not a full instance backup.','Live system and data backups are not an atomic application checkpoint. Quiesce the application for application-consistent recovery.','A compressed transfer ceiling does not limit Incus CPU, memory or temporary disk use. Exceeding it fails the backup.','Restored volumes remain unattached. Existing attachments and dependent flags are preserved.']};
}
export async function performVolumeBackup({source,review,target,secret,store,runId,onPhase,makeStorage=s3Storage,openStream,scheduled=false}){
 const {resource:r}=review;
 return performDirectS3Backup({source,instance:r.name,resource:{...r,attachments:review.attachments},target,secret,runId,onPhase,scheduled,portable:review.portable,coverageReview:{scope:'full',includeSnapshots:review.includeSnapshots,archiveLimitGiB:review.archiveLimitGiB,boundBytes:review.boundBytes},store:{getRawTarget:id=>store.getRawTarget(id),saveS3Archive:r=>store.saveS3VolumeArchive(r)},makeStorage,metadataReader:async args=>{const meta=await readVolumeMetadata(args);if(meta.pool!==r.pool||meta.driver!==review.driver||meta.contentType!==review.contentType||meta.optimized!==!review.portable||JSON.stringify([...meta.snapshots].sort())!==JSON.stringify(review.snapshots.map(x=>x.includes('/')?x.split('/').at(-1):x).sort()))volumeFail('Volume metadata changed during export');return meta;},openStream:openStream||(({signal})=>openPinnedStream({signal,preparationTimeoutMs:6*60*60*1000,...source,path:`/1.0/storage-pools/${encodeURIComponent(r.pool)}/volumes/custom/${encodeURIComponent(r.name)}/backups${r.standalone?'':'?target='+encodeURIComponent(r.member)}`,method:'POST',accept:'application/octet-stream',body:{volume_only:!review.includeSnapshots,optimized_storage:!review.portable,compression_algorithm:'gzip'}}))});
}
export async function resolveVolumeArchive({store,id,getSecret,makeStorage=s3Storage}){
 const row=(await store.listS3VolumeArchives()).find(r=>r.id===id&&r.status==='completed');if(!row||row.key!==volumeArchiveKey(row)||row.manifestKey!==row.key.replace('archive.tar.gz','manifest.json'))volumeFail('Completed volume archive not found',404);
 const target=await store.getRawTarget(row.targetId);if(!target||s3Identity(target)!==row.targetIdentity)volumeFail('Archive destination changed');
 const storage=makeStorage(target,getSecret(target));
 try{const m=await storage.readManifest(row.manifestKey),file=await storage.stat(row.key);if(m.resourceKind!=='custom-volume'||m.status!=='completed'||m.id!==row.id||m.key!==row.key||m.sha256!==row.sha256||m.bytes!==row.bytes||m.targetIdentity!==row.targetIdentity||volumeHash(m.resource)!==volumeHash(row.resource)||file.size!==row.bytes||file.etag!==row.etag||file.versionId!==row.versionId)volumeFail('Volume archive changed');return {row,storage,file};}catch(e){storage.close?.();throw e;}
}

export async function volumeRestoreCapacity({client,pool,member,metadata,archiveBytes,workingOnly=false}){
 const GiB=1024**3,quotas=[metadata.quotaBytes,...metadata.snapshotQuotaBytes];
 if(!metadata.quotaBytes||metadata.snapshotQuotaBytes.length!==metadata.snapshots.length||quotas.some(n=>!Number.isSafeInteger(n)||n<=0))volumeFail(workingOnly?'Optimized Btrfs export requires known current and historical volume capacities; choose portable format or review disk limits':'Volume restore requires known current and historical capacity limits');
 const boundBytes=Math.ceil(quotas.reduce((n,v)=>n+v,0)*1.1)+GiB;if(!Number.isSafeInteger(boundBytes))volumeFail('Volume capacity bound is unsupported');
 const capacity=await client.getStoragePoolResources(pool,member),free=capacity.space?.total-capacity.space?.used,reserve=Math.max(2*GiB,Math.ceil((capacity.space?.total||0)*0.05));
 if(!Number.isFinite(free)||free<(workingOnly?0:boundBytes)+reserve)volumeFail('Destination pool lacks reviewed capacity plus reserve');
 const info=await client.getServerInfo(member||''),staging=info.config?.['storage.backups_volume']||'',parts=staging.split('/');
 if(parts.length!==2||!parts.every(validVolumePart))volumeFail('A verified dedicated Incus backup staging volume is required for volume recovery');
 const v=await client.getStorageVolume(parts[0],'custom',parts[1],member),space=(await client.getStoragePoolResources(parts[0],member)).space,stagingReserve=Math.max(2*GiB,Math.ceil((space?.total||0)*0.05));let stagingAvailable=space?.total-space?.used;
 const stagingPool=await client.getStoragePool(parts[0],member);if(stagingPool.status!=='Created')volumeFail('Staging pool is unavailable');
 const quotaSetting=v.config?.size||stagingPool.config?.['volume.size'],quota=sizeBytes(quotaSetting);if(quotaSetting&&!quota)volumeFail('Staging volume quota is invalid');if(quota){const state=await client.getStorageVolumeState(parts[0],'custom',parts[1],member);if(!Number.isFinite(state.usage?.used)||state.usage.used<0)volumeFail('Staging quota usage is unavailable');stagingAvailable=Math.min(stagingAvailable,quota-state.usage.used);}
 const stagingBytes=workingOnly?boundBytes:archiveBytes;
 if(!Number.isSafeInteger(stagingBytes)||stagingBytes<=0||!Number.isFinite(stagingAvailable)||stagingAvailable<stagingBytes+stagingReserve)volumeFail('Incus staging capacity is below the archive size plus reserve');
 if(!workingOnly&&parts[0]===pool&&Math.min(free,stagingAvailable)<boundBytes+archiveBytes+Math.max(reserve,stagingReserve))volumeFail('Shared pool cannot hold both the staged archive and restored volume plus reserve');
 return {boundBytes,freeBytes:free,reserveBytes:reserve,stagingVolume:staging,stagingAvailableBytes:stagingAvailable,stagingRequiredBytes:stagingBytes};
}
