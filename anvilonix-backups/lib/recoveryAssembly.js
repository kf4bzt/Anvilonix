import {devicesAreIsolated,approvedRecoveryDisks} from './recoveryIsolation.js';
import {validVolumePart as valid,volumeFail as fail,volumeHash} from './volumeS3.js';

export function volumeRecoveryIdentity(v){
 if(!v||!/^[a-f0-9-]{36}$/.test(v.config?.['user.anvilonix.recovery']||'')||!valid(v.name)||v.type!=='custom'||!['filesystem','block'].includes(v.content_type)||!Number.isFinite(Date.parse(v.created_at))||(v.location&&!valid(v.location)))return null;
 return {recoveryId:v.config['user.anvilonix.recovery'],name:v.name,contentType:v.content_type,createdAt:v.created_at,member:v.location||''};
}
export async function recoveryAssembly({client,store,sourceId,jobId}){
 const jobs=await store.listRestores(),job=jobs.find(j=>j.id===jobId&&!j.resourceKind&&j.isolateDevices===true&&(j.destinationSourceId||j.sourceId)===sourceId);
 if(!job||job.status!=='success')fail('Choose a successful isolated system recovery on this destination');
 const [systems,archives]=await Promise.all([store.listS3Archives(),store.listS3VolumeArchives()]);
 const verified=r=>r?.status==='completed'&&r.verification==='sha256-gzip-metadata'&&Number.isSafeInteger(r.bytes)&&r.bytes>0&&/^[a-f0-9]{64}$/.test(r.sha256||'')&&Number.isFinite(Date.parse(r.createdAt))&&Number.isFinite(Date.parse(r.verifiedAt));
 const archive=systems.find(r=>r.sourceId===job.sourceId&&r.instance===job.instance&&r.name===job.backupName&&r.targetId===job.archiveTargetId&&verified(r));
 const inventory=archive?.metadata?.isolation,disks=inventory?.devices?.filter(d=>d.type==='disk'&&d.name!==inventory.rootDevice)||[];
 if(disks.length>128)fail('Recovered disk inventory exceeds review limit');
 let system={name:job.restoreAs,status:'unavailable',checks:null};
 try{const live=await client.getInstance(job.restoreAs),root=Object.values(live.expanded_devices||{}).find(d=>d.type==='disk'&&d.path==='/');system={name:job.restoreAs,status:live.status==='Stopped'?'Stopped':'Changed',checks:{uuid:live.config?.['volatile.uuid']===job.id,marker:live.config?.['user.anvilonix.recovery']===job.id,stopped:live.status==='Stopped',autostart:live.config?.['boot.autostart']==='false',pool:root?.pool===job.pool,member:!job.target||live.location===job.target,isolated:devicesAreIsolated(live,job.maskedDevices,approvedRecoveryDisks(jobs,job.id))}};}catch{}
 let inspected=0;const volumes=[];
 for(const disk of disks){
  const candidates=archives.filter(r=>verified(r)&&r.sourceId===job.sourceId&&r.resource?.attachments?.some(a=>a.instance===job.instance&&a.device===disk.name)).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,3),copies=[];
  for(const row of candidates){
   const attachment=row.resource.attachments.find(a=>a.instance===job.instance&&a.device===disk.name);
   const imports=jobs.filter(j=>j.resourceKind==='custom-volume'&&j.archiveId===row.id&&j.status==='success'&&(j.destinationSourceId||j.sourceId)===sourceId).sort((a,b)=>Date.parse(b.finishedAt)-Date.parse(a.finishedAt)).slice(0,1);
   const restored=[];
   for(const imported of imports){
    const item={jobId:imported.id,name:imported.restoreAs,pool:imported.pool,member:imported.target||'',importedAt:imported.finishedAt,checks:null,issue:null};
    if(inspected>=12){item.issue='Live inspection limit reached. Further copies remain unconfirmed.';restored.push(item);continue;}inspected++;
    try{const v=await client.getStorageVolume(imported.pool,'custom',imported.restoreAs,imported.target),identity=volumeRecoveryIdentity(v),approved=approvedRecoveryDisks(jobs,job.id).find(b=>b.config.pool===imported.pool&&b.config.source===imported.restoreAs);item.approvedAttachment=!!approved;item.checks={identity:identity?.recoveryId===imported.id&&!!imported.volumeIdentity&&!!identity&&volumeHash(identity)===volumeHash(imported.volumeIdentity),unattached:Array.isArray(v.used_by)&&v.used_by.length===0,member:(imported.target||'')===(job.target||'')&&(!v.location||v.location===imported.target),contentType:v.content_type===row.metadata?.contentType};if(approved)item.checks.usageMatches=Array.isArray(v.used_by)&&v.used_by.length===1&&[`/1.0/instances/${encodeURIComponent(job.restoreAs)}`,`/1.0/instances/${encodeURIComponent(job.restoreAs)}?project=default`].includes(v.used_by[0]);if(!imported.volumeIdentity)item.issue='This older import has no recorded volume recovery marker. Its name alone cannot confirm this copy.';}catch{item.issue='Current volume could not be inspected.';}
    restored.push(item);
   }
   copies.push({archiveId:row.id,name:row.name,createdAt:row.createdAt,verifiedAt:row.verifiedAt,path:attachment.path||'',originalVolume:row.resource.name,originalPool:row.resource.pool,sharedConsumers:row.resource.attachments.length,restored});
  }
  volumes.push({device:disk.name,candidates:copies});
 }
 const attachmentJobs=jobs.filter(j=>j.resourceKind==='recovery-attachment'&&j.rootJobId===job.id);
 return {canReviewAttachment:!!system.checks&&Object.values(system.checks).every(Boolean)&&attachmentJobs.length===0,attachments:attachmentJobs.map(j=>({id:j.id,status:j.status,binding:j.binding,startedAt:j.startedAt,finishedAt:j.finishedAt||null})),checkedAt:new Date().toISOString(),reviewOnly:true,system,archive:archive?{name:archive.name,createdAt:archive.createdAt,verifiedAt:archive.verifiedAt}:null,inventoryKnown:!!inventory,volumes,applicationConsistency:'unverified',warnings:[
  'This review does not attach disks, enable devices or start instances.',
  'Candidate data archives match recorded source, original instance and device names. They do not prove the same workload incarnation or that all required application data is present.',
  'System and data capture times are independent. Application consistency and recovered file contents remain unverified.',
  'A recovery marker links the observed copy to its import job; it does not establish unchanged file contents. Missing identity or failed checks require operator investigation.',
  'At most three archive candidates per disk, the newest successful import per candidate, and twelve live data copies are inspected. Uninspected copies remain unconfirmed.',
  'Remote archive availability is not rechecked here. Attachment reviews revalidate the selected copies, guest paths and network isolation.'
 ]};
}
