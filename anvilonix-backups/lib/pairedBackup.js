import {volumeHash,reviewVolume,volumeFail as fail} from './volumeS3.js';
const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
// Bind scheduled coverage to reviewed disks, while allowing new snapshot history.
export async function reviewPairedBackup({source,client,instance,schedule,reviewCoverage}) {
 if(schedule.destinationMode!=='s3'||schedule.pairIndependentData!==true)fail('Paired backups require explicit S3-only selection',400);
 const guest=await client.getInstance(instance),devices=guest.expanded_devices||{},disks=Object.entries(devices).filter(([,d])=>d.type==='disk'&&d.path!=='/'&&d.pool&&d.source);
 if(!guest.config?.['volatile.uuid']||!disks.length||disks.length>8)fail('Pairing requires one to eight attached custom volumes');
 const seen=new Set(),volumes=[],bindings=[];
 for(const [device,d] of disks.sort(([a],[b])=>a.localeCompare(b))){
  const key=d.pool+'/'+d.source;if(seen.has(key))fail('Duplicate volume attachments need a separate backup plan');seen.add(key);
  const options={client,source,pool:d.pool,name:d.source,member:guest.location||'',includeSnapshots:schedule.includeSnapshots!==false,limitGiB:schedule.dataArchiveLimitGiB,portable:!!schedule.portable};
  const plan=await reviewVolume(options),v=await client.getStorageVolume(d.pool,'custom',d.source,guest.location||'');
  if(typeof v.created_at!=='string'||!v.created_at||typeof d.path!=='string')fail('Stable volume identity or attachment path is unavailable');
  bindings.push({device,pool:d.pool,volume:d.source,path:d.path,dependent:d.dependent||false,createdAt:v.created_at,contentType:v.content_type});
  volumes.push({options,plan});
 }
 const identity=volumeHash({source:{id:source.id,apiUrl:source.apiUrl,fingerprint:pin(source.fingerprint)},uuid:guest.config['volatile.uuid'],host:guest.location||'',type:guest.type,root:Object.entries(devices).find(([,d])=>d.type==='disk'&&d.path==='/'),bindings});
 if(schedule.pairedIdentity&&schedule.pairedIdentity!==identity)fail('Paired instance, volume or attachment identity changed; review the schedule again');
 const system=await reviewCoverage({source,client,instance,scope:'system',destinationMode:'s3',includeSnapshots:schedule.includeSnapshots!==false,archiveLimitGiB:schedule.archiveLimitGiB??null});
 if(!system.canStart)fail(system.blockers.join(' '));
 return {identity,system,volumes,bindings,revision:volumeHash({identity,system:system.revision,volumes:volumes.map(v=>v.plan.revision)}),warnings:['System and data are separate captures, not an atomic application checkpoint.','All components must complete; partial archives are retained and reported.','Attachment or volume replacement stops future paired runs until reviewed.']};
}

export async function performPairedBackup({plan,verify,runSystem,runVolume,persist}) {
 const components=[{kind:'system',status:'pending'},...plan.bindings.map(b=>({kind:'custom-volume',pool:b.pool,volume:b.volume,path:b.path,status:'pending'}))];
 await persist(components);
 let root;
 for(let n=0;n<components.length;n++){
  try{
   await verify();components[n].status='running';await persist(components);
   const result=n===0?await runSystem():await runVolume(n-1);
   if(!result?.archiveId)throw Error('Completed component archive identity is missing');
   if(n===0)root=result;
   Object.assign(components[n],{status:'success',archiveId:result.archiveId,name:result.name,bytes:result.bytes});await persist(components);
  }catch(e){
   components[n].status=e.backupUncertain?'needs-review':e.backupDeferred?'deferred':'failed';
   for(let j=n+1;j<components.length;j++)components[j].status='not-started';
   await persist(components);
   throw Object.assign(Error('Paired backup incomplete; inspect component results. Completed archives are retained.'),{backupDeferred:e.backupDeferred,backupUncertain:e.backupUncertain,cause:e});
  }
 }
 return {...root,pairedComponents:components};
}
