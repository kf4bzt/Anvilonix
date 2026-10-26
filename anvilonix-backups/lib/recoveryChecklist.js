import {s3Identity} from './storageTargets/s3.js';
import {validVolumePart as valid,volumeFail as fail} from './volumeS3.js';

// Catalog matches are candidates, not a coordinated or application-consistent backup set.
export async function recoveryChecklist({client,store,sourceId,instance}) {
  if(!valid(instance))fail('Choose a valid instance',400);
  const live=await client.getInstance(instance),devices=live.expanded_devices||live.devices;
  if(live.name!==instance||!devices||!live.config?.['volatile.uuid'])fail('Current instance identity or device inventory is unavailable');
  const entries=Object.entries(devices);if(entries.length>128)fail('Too many attached devices to review');
  const [targets,systemArchives,volumeArchives,restores]=await Promise.all([store.listTargets(),store.listS3Archives(),store.listS3VolumeArchives(),store.listRestores()]);
  const targetMap=new Map(targets.filter(t=>t.type==='s3').map(t=>[t.id,t]));
  const eligible=r=>r.status==='completed'&&r.verification==='sha256-gzip-metadata'&&Number.isSafeInteger(r.bytes)&&r.bytes>0&&/^[a-f0-9]{64}$/.test(r.sha256||'')&&Number.isFinite(Date.parse(r.createdAt))&&Number.isFinite(Date.parse(r.verifiedAt))&&targetMap.has(r.targetId)&&r.targetIdentity===s3Identity(targetMap.get(r.targetId));
  const afterCreation=(r,date)=>!Number.isFinite(Date.parse(date))||Date.parse(r.createdAt)>=Date.parse(date);
  const project=r=>({kind:r.resourceKind==='custom-volume'?'volume':'instance',id:r.id,name:r.name,targetId:r.targetId,targetName:targetMap.get(r.targetId).name,createdAt:r.createdAt,verifiedAt:r.verifiedAt,bytes:r.bytes,scope:r.coverage?.scope||'unknown',includeSnapshots:r.coverage?.includeSnapshots===true,importTestAt:r.resourceKind==='custom-volume'?restores.filter(j=>j.resourceKind==='custom-volume'&&j.archiveId===r.id&&j.status==='success').map(j=>j.finishedAt).filter(x=>Number.isFinite(Date.parse(x))).sort().at(-1)||null:null});
  const candidates=rows=>rows.filter(eligible).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,3).map(project);
  const volumes=[],unmanaged=[];
  for(const [device,d] of entries){
    if(d.type!=='disk'||d.path==='/')continue;
    if(!d.pool){if(d.source&&!['agent:config','cloud-init:config'].includes(d.source))unmanaged.push({device,path:d.path||'',reason:'Host path or external disk: arrange separate protection.'});continue;}
    if(!d.source||![d.pool,d.source].every(valid)){unmanaged.push({device,path:d.path||'',reason:'Disk source is not a supported custom-volume name.'});continue;}
    const item={device,pool:d.pool,name:d.source,path:d.path||'',member:live.location||'',dependent:['true','1','yes','on'].includes(String(d.dependent||'').toLowerCase()),candidates:[],issue:null,sharedUses:null};
    try{
      const v=await client.getStorageVolume(d.pool,'custom',d.source,live.location||'');
      if(v.name!==d.source||v.type!=='custom'||(v.location&&v.location!==live.location))throw Error('Volume identity changed');
      item.sharedUses=Array.isArray(v.used_by)?v.used_by.length:null;
      item.candidates=candidates(volumeArchives.filter(r=>(r.catalogSourceId||r.sourceId)===sourceId&&r.resource?.pool===d.pool&&r.resource?.name===d.source&&r.resource?.member===(live.location||'standalone')&&r.metadata?.contentType===v.content_type&&afterCreation(r,v.created_at)&&r.resource.attachments?.some(a=>a.instance===instance&&a.device===device&&(a.path||'')===(d.path||''))));
    }catch{item.issue='Live volume identity could not be confirmed. No archive was selected.';}
    volumes.push(item);
  }
  const root=entries.find(([,d])=>d.type==='disk'&&d.path==='/')?.[1];
  return {checkedAt:new Date().toISOString(),instance:{name:instance,type:live.type,status:live.status,member:live.location||'',uuid:live.config['volatile.uuid']},system:{pool:root?.pool||null,candidates:candidates(systemArchives.filter(r=>r.sourceId===sourceId&&r.instance===instance&&r.metadata?.instance===instance&&r.metadata?.type===live.type&&afterCreation(r,live.created_at)))},volumes,unmanaged,applicationConsistency:'unverified',warnings:[
    'Read-only checklist of current attachments and up to three matching verified S3 catalog records per disk. Local and legacy copies remain in Recovery points.',
    'Matching names, placement and recorded attachment paths do not prove the same instance or volume incarnation. Confirm the intended workload before recovery.',
    'Capture times are independent. No coordinated backup set or application quiescing is recorded; database and application consistency are unverified.',
    'Catalog records are not rechecked against S3 here. Recovery reviews revalidate remote objects; recorded import tests do not prove the test copy is still present.',
    'Recover under new names, leave instances stopped and volumes unattached, then review all required disks and networking before reconnecting data. Shared volumes require coordinating every consumer.'
  ]};
}
