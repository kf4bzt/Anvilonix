import {createHash} from 'node:crypto';
import {PassThrough,Transform,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createGunzip} from 'node:zlib';
import {backupName,buildBackupSpec} from './backup.js';
import {openPinnedStream} from './incusTransport.js';
import {readBackupMetadata} from './backupMetadata.js';
import {s3Storage,S3_MAX_BYTES,s3Identity} from './storageTargets/s3.js';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
export const archiveKey=(sourceId,instance,name)=>{
 if(![sourceId,instance,name].every(valid))throw Error('Invalid remote archive identity');
 return `anvilonix/v1/${sourceId}/${instance}/${name}/archive.tar.gz`;
};
export async function verifyRemoteArchive({storage,key,bytes,sha256,instance,metadataReader=readBackupMetadata}){
 const before=await storage.stat(key);if(before.size!==bytes||bytes<=0)throw Error('Remote archive length mismatch');
 const stream=await storage.download(key),hash=createHash('sha256');let count=0;
 await pipeline(stream,new Transform({transform(chunk,enc,cb){count+=chunk.length;if(count>bytes)return cb(Error('Remote archive grew'));hash.update(chunk);cb(null,chunk);}}),createGunzip(),new Writable({write(chunk,enc,cb){cb();}}));
 if(count!==bytes||hash.digest('hex')!==sha256)throw Error('Remote archive checksum mismatch');
 const metadata=await metadataReader({storageTarget:storage,key,instance,timeoutMs:30000});
 const after=await storage.stat(key);if(after.size!==before.size||after.etag!==before.etag||after.versionId!==before.versionId)throw Error('Remote archive changed during verification');
 return {file:after,metadata};
}
export async function performDirectS3Backup({source,instance,target,secret,runId,store,coverageReview,portable=false,scheduled=false,onPhase=async()=>{},resource,setTimer=setTimeout,clearTimer=clearTimeout,makeStorage=s3Storage,openStream,metadataReader}){
 if(!coverageReview||!valid(runId)||!valid(source.id)||!valid(instance))throw Error('Reviewed streaming request required');
 if(resource&&(!['pool','name','member'].every(k=>valid(resource[k]))||resource.kind!=='custom-volume'))throw Error('Invalid custom volume resource');
 const name=`${backupName()}-${runId.slice(0,8)}`,key=resource?`anvilonix/v1/volumes/${source.id}/${resource.pool}/${resource.member}/${resource.name}/${name}/archive.tar.gz`:archiveKey(source.id,instance,name),manifestKey=key.replace('archive.tar.gz','manifest.json');
 const storage=makeStorage(target,secret),startedAt=new Date().toISOString();
 let stream,uploadStream,timer,cancelled=false,stopReason=null;const controller=new AbortController();
 const checkActive=()=>{if(cancelled)throw Error('Transfer cancelled');};
 const identity=s3Identity(target),entry={...(resource?{resourceKind:'custom-volume',resource}:{}),id:runId,sourceId:source.id,instance,name,targetId:target.id,targetIdentity:identity,key,manifestKey,createdAt:startedAt,scheduled,coverage:{scope:coverageReview.scope,includeSnapshots:coverageReview.includeSnapshots,archiveLimitGiB:coverageReview.archiveLimitGiB??null},portable,status:'uploading'};
 try{
  const current=await store.getRawTarget(target.id);if(!current||s3Identity(current)!==identity)throw Error('S3 destination changed');
  await store.saveS3Archive(entry);
  const timeout=new Promise((_,reject)=>{timer=setTimer(()=>{cancelled=true;controller.abort();stream?.destroy();uploadStream?.destroy();storage.close?.();stopReason='S3 backup deadline exceeded (6 hours)';reject(Error(stopReason));},6*60*60*1000);timer?.unref?.();});
  await Promise.race([storage.test(),timeout]);
  await onPhase('export');
  const spec=buildBackupSpec({optimizedStorage:!portable,rootOnly:coverageReview.scope==='system',instanceOnly:!coverageReview.includeSnapshots});delete spec.name;
  // Direct mode returns bytes from POST instead of creating a named local backup.
  stream=await Promise.race([openStream?openStream({source,instance,spec,signal:controller.signal}):openPinnedStream({...source,path:`/1.0/instances/${encodeURIComponent(instance)}/backups`,method:'POST',body:spec,accept:'application/octet-stream',signal:controller.signal}),timeout]);
  let bytes=0;const hash=createHash('sha256'),limit=Math.min(S3_MAX_BYTES,coverageReview.boundBytes||0);
  // Incus writes the export to this connection and ends its operation only once the
  // last byte is taken: a connection closed early leaves the export running in Incus
  // with nobody reading, and the queue lock held. So when the archive goes over its
  // bound, the S3 upload is aborted but the rest of the export is still read (and
  // discarded) until Incus finishes, within the overall deadline.
  uploadStream=new PassThrough();
  const forward=(chunk,cb)=>{
   if(uploadStream.write(chunk))return cb();
   const done=err=>{uploadStream.off('drain',ok);uploadStream.off('close',closed);cb(err);},ok=()=>done(),closed=()=>done(stopReason?undefined:Error('S3 upload stream closed'));
   uploadStream.once('drain',ok);uploadStream.once('close',closed);
  };
  const sink=new Writable({
   write(chunk,enc,cb){
    if(stopReason)return cb();
    if(bytes+chunk.length>limit){bytes+=chunk.length;stopReason=`Streaming archive exceeds its reviewed bound (${Math.round(limit/1024**3*10)/10} GiB)`;uploadStream.destroy(Error(stopReason));return cb();}
    bytes+=chunk.length;hash.update(chunk);forward(chunk,cb);
   },
   final(cb){if(!stopReason)uploadStream.end();cb();},
  });

  const work=async()=>{
   await onPhase('s3-upload');
   const source=pipeline(stream,sink);source.catch(()=>{});
   try{await Promise.all([source,storage.upload(uploadStream,key)]);}
   catch(e){
    // Over the bound: read the rest so Incus can end the export, then fail.
    if(stopReason&&!cancelled){await onPhase('export-drain').catch(()=>{});await source.catch(()=>{});}
    throw e;
   }
   if(stopReason)throw Error(stopReason);
   checkActive();const sha256=hash.digest('hex');await onPhase('s3-verify');
   const verified=await verifyRemoteArchive({storage,key,bytes,sha256,instance,metadataReader});
   checkActive();const completed={...entry,status:'completed',bytes,sha256,etag:verified.file.etag,versionId:verified.file.versionId,metadata:verified.metadata,verifiedAt:new Date().toISOString(),verification:'sha256-gzip-metadata'};
   // A durable manifest is the remote completion marker; unfinished objects are
   // never listed as recovery points. Persist it before the local catalog row.
   await storage.putManifest(manifestKey,{...completed,schemaVersion:1});
   checkActive();await store.saveS3Archive(completed);
   await onPhase('s3-stored');
   return {name,bytes,archiveId:entry.id,destination:{mode:'s3',targetId:target.id},remoteStatus:'success',remoteDestination:`S3 / ${target.config.bucket}/${key}`};
  };
  return await Promise.race([work(),timeout]);
 }catch(error){
  stream?.destroy();uploadStream?.destroy();
  // Only a unique key owned by this persisted run is eligible for cleanup.
  const aborted=await storage.abort(key).then(()=>true,()=>false);
  // A transfer this engine stopped on purpose, whose upload was aborted, is a
  // known failure; anything else may have left a partial object behind.
  const localStop=!!stopReason&&aborted;
  await store.saveS3Archive({...entry,status:localStop?'failed':'needs-review',...(stopReason?{error:stopReason}:{})}).catch(()=>{});
  const reason=stopReason||String(error?.message||error).slice(0,300);
  throw Object.assign(Error(`S3 streaming backup did not verify: ${reason}`),{cause:error,localStop,stopReason});
 }finally{clearTimer(timer);controller.abort();stream?.destroy();uploadStream?.destroy();storage.close?.();}
}
export async function resolveS3Archive({store,getSecret,sourceId,instance,name,targetId,makeStorage=s3Storage}){
 const row=(await store.listS3Archives()).find(r=>r.sourceId===sourceId&&r.instance===instance&&r.name===name&&r.targetId===targetId&&r.status==='completed');
 if(!row||row.key!==archiveKey(sourceId,instance,name))throw Error('Verified S3 archive not found');
 const target=await store.getRawTarget(row.targetId);
 if(!target||target.type!=='s3'||s3Identity(target)!==row.targetIdentity)throw Error('S3 destination changed or is unavailable');
 const storage=makeStorage(target,getSecret(target));
 try{
  const manifest=await storage.readManifest(row.manifestKey),file=await storage.stat(row.key);
  if(manifest.id!==row.id||manifest.status!=='completed'||manifest.sha256!==row.sha256||manifest.key!==row.key||manifest.targetIdentity!==row.targetIdentity||manifest.bytes!==row.bytes||file.size!==row.bytes||file.etag!==row.etag||file.versionId!==row.versionId)throw Error('S3 archive identity changed');
  // Adapt the storage interface used by the existing metadata/import workflows.
  return {row,storage:{stat:async()=>file,download:()=>storage.download(row.key)},close:storage.close};
 }catch(e){storage.close?.();throw e;}
}
