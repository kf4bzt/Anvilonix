import {createHash} from 'node:crypto';
import {Transform,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createIncusCall,createHttpsTransport,openPinnedStream} from './incusTransport.js';
import {s3Storage,s3Identity} from './storageTargets/s3.js';
const GiB=1024**3;
export const databaseName=v=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(v);
const part=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(v);
export const databaseHash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const databaseFail=(message,statusCode=409)=>{throw Object.assign(Error(message),{statusCode,expose:true});};
export const databaseWarnings=['Online export of one local PostgreSQL database only. Services stay running.','Excludes global roles, passwords, tablespaces, application configuration and files. Separate captures are not an atomic application recovery set.','A private temporary dump is staged inside the guest, then streamed to S3 and checksum verified. The byte ceiling bounds this file, not database CPU or memory.','This export is not a tested application restore. Restore only into a separately reviewed database; no production database is restored here.'];
export function createPostgresGuest(source,{call=createIncusCall({request:createHttpsTransport(source)}),open=openPinnedStream}={}){
 async function exec(instance,command,record=false){
  const op=await call('POST',`/1.0/instances/${encodeURIComponent(instance)}/exec`,{command:['/usr/bin/env','-i','LANG=C','PATH=/usr/sbin:/usr/bin:/sbin:/bin','PGPASSFILE=/dev/null','PGSERVICEFILE=/dev/null',...command],interactive:false,'wait-for-websocket':false,'record-output':record},{headerTimeoutMs:10000,totalTimeoutMs:15000},{waitTimeoutMs:240000});
  if(op.metadata?.return!==0)databaseFail('PostgreSQL guest operation did not complete. Check local peer authentication, tools and available space.');
  if(!record)return;
  const path=op.metadata?.output?.['1'];if(typeof path!=='string'||!path.startsWith('/1.0/instances/')||!path.includes('/logs/'))databaseFail('PostgreSQL metadata output unavailable');
  const stream=await open({...source,path,preparationTimeoutMs:15000});let bytes=0;const chunks=[];try{for await(const chunk of stream){bytes+=chunk.length;if(bytes>16384)databaseFail('PostgreSQL metadata exceeds review limit');chunks.push(chunk);}return Buffer.concat(chunks).toString('utf8');}finally{stream.destroy();}
 }
 const directory=id=>{if(!part(id))databaseFail('Invalid database export ID',400);return '/var/tmp/anvilonix-postgres-'+id;};
 return {
  async metadata(instance,database){
   if(!part(instance)||!databaseName(database))databaseFail('Use a simple PostgreSQL database name (letters, digits and underscores)',400);
   const sql=`SELECT json_build_object('version',current_setting('server_version'),'systemIdentifier',(pg_control_system()).system_identifier::text,'oid',oid::bigint,'bytes',pg_database_size(oid)) FROM pg_database WHERE datname='${database}' AND NOT datistemplate;`;
   const text=await exec(instance,['/usr/bin/timeout','20','/bin/sh','-c',`set -eu; test ! -x /opt/gitlab/bin/gitlab-ctl; runuser -u postgres -- psql -X -w -h /var/run/postgresql -p 5432 -d postgres -At -c "${sql}"; stat -f -c '%a %S %b' /var/tmp`],true);
   try{const lines=text.trim().split('\n');if(lines.length!==2)throw Error();const m=JSON.parse(lines[0]),space=lines[1].split(' ').map(Number);if(!/^[0-9]{1,20}$/.test(m.systemIdentifier)||!Number.isInteger(m.oid)||m.oid<=0||!Number.isSafeInteger(m.bytes)||m.bytes<=0||!/^1[2-8]\./.test(m.version)||space.length!==3||space.some(n=>!Number.isSafeInteger(n)||n<=0))throw Error();const freeBytes=space[0]*space[1],totalBytes=space[2]*space[1];if(!Number.isSafeInteger(freeBytes)||!Number.isSafeInteger(totalBytes)||freeBytes>totalBytes)throw Error();return {...m,freeBytes,totalBytes};}catch{databaseFail('Local PostgreSQL database, identity or guest staging space could not be verified');}
  },
  async dump(instance,database,id,limitBytes){
   if(!part(instance)||!databaseName(database)||!Number.isSafeInteger(limitBytes)||limitBytes<GiB||limitBytes>8*GiB)databaseFail('Invalid PostgreSQL export request',400);
   const dir=directory(id);await exec(instance,['/usr/bin/timeout','15','/usr/bin/install','-d','-o','postgres','-g','postgres','-m','0700',dir]);
   // dash uses 512-byte blocks for ulimit; the streaming ceiling is rechecked independently.
   await exec(instance,['/usr/bin/timeout','210','runuser','-u','postgres','--','/bin/sh','-c',`umask 077; ulimit -f ${Math.floor(limitBytes/512)}; exec /usr/bin/timeout 180 /usr/bin/nice -n 10 pg_dump -w -h /var/run/postgresql -p 5432 -Fc --lock-wait-timeout=5s --dbname=${database} --file=${dir}/database.dump`]);
   return `${dir}/database.dump`;
  },
  open:(instance,file,signal)=>open({...source,path:`/1.0/instances/${encodeURIComponent(instance)}/files?path=${encodeURIComponent(file)}`,signal,preparationTimeoutMs:30000}),
  async cleanup(instance,id){const dir=directory(id);await exec(instance,['/usr/bin/timeout','15','/bin/rm','-f','--',dir+'/database.dump']);await exec(instance,['/usr/bin/timeout','15','/bin/rmdir','--',dir]);},
 };
}
export async function reviewPostgres({client,guest,source,instance,database,archiveLimitGiB,target}){
 if(!part(instance)||!databaseName(database)||!Number.isInteger(archiveLimitGiB)||archiveLimitGiB<1||archiveLimitGiB>8)databaseFail('Choose an instance, database name and 1–8 GiB dump ceiling',400);
 const i=await client.getInstance(instance);if(i.status!=='Running'||!i.config?.['volatile.uuid'])databaseFail('A running identified Incus instance is required');
 const metadata=await guest.metadata(instance,database),limitBytes=archiveLimitGiB*GiB;
 if(metadata.freeBytes<limitBytes+Math.max(2*GiB,metadata.totalBytes*.05))databaseFail('Guest /var/tmp needs the dump ceiling plus 5% or 2 GiB free reserve');
 const instanceIdentity=databaseHash({uuid:i.config['volatile.uuid'],type:i.type,location:i.location,config:i.config,devices:i.devices,expanded_config:i.expanded_config,expanded_devices:i.expanded_devices,profiles:i.profiles});
 const identity={instanceIdentity,sourceId:source.id,apiUrl:source.apiUrl,pin:String(source.fingerprint).replace(/[:\s]/g,'').toLowerCase(),database,systemIdentifier:metadata.systemIdentifier,oid:metadata.oid,version:metadata.version,archiveLimitGiB,targetIdentity:s3Identity(target)};
 return {revision:databaseHash(identity),instance,database,member:i.location||'',postgresVersion:metadata.version,databaseBytes:metadata.bytes,guestFreeBytes:metadata.freeBytes,limitBytes,archiveLimitGiB,identity,warnings:databaseWarnings};
}
export const databaseArchiveKey=r=>{if(![r.sourceId,r.instance,r.id].every(part)||!databaseName(r.database))databaseFail('Invalid database archive identity');return `anvilonix/v1/databases/${r.sourceId}/${r.instance}/${r.database}/${r.id}/database.dump`;};
export async function exportPostgres({source,guest,plan,target,secret,store,runId,onPhase=async()=>{},makeStorage=s3Storage,verify=async()=>{}}){
 const storage=makeStorage(target,secret),controller=new AbortController();let stream,meter;const timer=setTimeout(()=>{controller.abort();stream?.destroy(Error('Database transfer deadline exceeded'));meter?.destroy(Error('Database transfer deadline exceeded'));storage.close();},6*60*1000);timer.unref?.();
 const entry={resourceKind:'postgresql-database',id:runId,sourceId:source.id,instance:plan.instance,database:plan.database,member:plan.member,postgresVersion:plan.postgresVersion,databaseIdentity:{systemIdentifier:plan.identity.systemIdentifier,oid:plan.identity.oid,instanceIdentity:plan.identity.instanceIdentity},targetId:target.id,targetIdentity:s3Identity(target),createdAt:new Date().toISOString(),status:'exporting',format:'pg_dump-custom',archiveLimitGiB:plan.archiveLimitGiB,scheduled:false,globalsIncluded:false,applicationFilesIncluded:false};entry.key=databaseArchiveKey(entry);entry.manifestKey=entry.key.replace('database.dump','manifest.json');
 try{
  await store.saveS3DatabaseArchive(entry);await storage.test();await onPhase('database-export');await verify();const file=await guest.dump(plan.instance,plan.database,runId,plan.limitBytes);await verify();
  if(controller.signal.aborted)throw Error('Database transfer deadline exceeded');await onPhase('s3-upload');stream=await guest.open(plan.instance,file,controller.signal);let bytes=0;const hash=createHash('sha256');let prefix=Buffer.alloc(0);
  meter=new Transform({transform(chunk,enc,cb){bytes+=chunk.length;if(bytes>plan.limitBytes)return cb(Error('Database dump exceeds ceiling'));if(prefix.length<5)prefix=Buffer.concat([prefix,chunk.subarray(0,5-prefix.length)]);hash.update(chunk);cb(null,chunk);}});
  try{await Promise.all([pipeline(stream,meter),storage.upload(meter,entry.key)]);}catch(e){stream.destroy();meter.destroy();throw e;}
  if(bytes<=5||prefix.toString()!=='PGDMP')throw Error('Invalid PostgreSQL archive');const sha256=hash.digest('hex');await onPhase('s3-verify');const before=await storage.stat(entry.key);if(before.size!==bytes)throw Error('Database archive length mismatch');let count=0;const remoteHash=createHash('sha256');stream=await storage.download(entry.key);await pipeline(stream,new Writable({write(chunk,enc,cb){count+=chunk.length;if(count>bytes)return cb(Error('Remote database grew'));remoteHash.update(chunk);cb();}}));
  if(count!==bytes||remoteHash.digest('hex')!==sha256||JSON.stringify(await storage.stat(entry.key))!==JSON.stringify(before))throw Error('Database archive verification failed');
  await verify();await guest.cleanup(plan.instance,runId);if(controller.signal.aborted)throw Error('Database transfer deadline exceeded');
  const completed={...entry,status:'completed',bytes,sha256,etag:before.etag,versionId:before.versionId,verifiedAt:new Date().toISOString(),verification:'sha256-pg-custom',guestTemporaryFileRemoved:true,restoreValidated:false};
  await storage.putManifest(entry.manifestKey,{...completed,schemaVersion:1});await store.saveS3DatabaseArchive(completed);return {archiveId:runId,bytes,remoteStatus:'success'};
 }catch{stream?.destroy();meter?.destroy();await storage.abort(entry.key).catch(()=>{});await store.saveS3DatabaseArchive({...entry,status:'needs-review',message:'Export did not verify. Inspect the guest private staging directory, remote object and safety lease. No automatic retry or file cleanup was attempted.'}).catch(()=>{});throw Error('Database export needs inspection');}
 finally{clearTimeout(timer);storage.close();}
}

// Discovery trusts only typed completion fields; it never imports remote restore claims.
export async function discoverPostgresArchives({store,target,secret,sourceId,makeStorage=s3Storage}){
 const storage=makeStorage(target,secret);let added=0,skipped=0;
 try{const keys=await storage.listManifests();
  for(const key of keys){
   if(!key.startsWith('anvilonix/v1/databases/'))continue;
   const row=await storage.readManifest(key);let expected;
   try{expected=databaseArchiveKey(row);}catch{skipped++;continue;}
   if(row.resourceKind!=='postgresql-database'||row.schemaVersion!==1||row.status!=='completed'||row.targetIdentity!==s3Identity(target)||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id)||row.key!==expected||row.manifestKey!==key||key!==expected.replace('database.dump','manifest.json')||row.format!=='pg_dump-custom'||row.verification!=='sha256-pg-custom'||!Number.isSafeInteger(row.bytes)||row.bytes<=5||row.bytes>8*GiB||typeof row.etag!=='string'||!row.etag||row.etag.length>200||!(row.versionId===null||(typeof row.versionId==='string'&&row.versionId.length<=1024))||!/^[a-f0-9]{64}$/.test(row.sha256||'')||!Number.isFinite(Date.parse(row.createdAt))||!Number.isFinite(Date.parse(row.verifiedAt))||typeof row.postgresVersion!=='string'||!/^1[2-8]\./.test(row.postgresVersion)||row.postgresVersion.length>200||row.globalsIncluded!==false||row.applicationFilesIncluded!==false){skipped++;continue;}
   const old=(await store.listS3DatabaseArchives()).find(r=>r.id===row.id);
   if(old){if(old.key!==row.key||old.targetIdentity!==row.targetIdentity)databaseFail('Discovered database archive ID conflicts with catalog');skipped++;continue;}
   const file=await storage.stat(expected);if(file.size!==row.bytes||file.etag!==row.etag||file.versionId!==row.versionId){skipped++;continue;}
   const {id,instance,database,postgresVersion,createdAt,verifiedAt,bytes,sha256,etag,versionId}=row;
   await store.saveS3DatabaseArchive({id,sourceId:row.sourceId,catalogSourceId:sourceId,instance,database,postgresVersion,createdAt,verifiedAt,bytes,sha256,etag,versionId,targetId:target.id,targetIdentity:s3Identity(target),resourceKind:'postgresql-database',key:expected,manifestKey:key,status:'completed',format:'pg_dump-custom',verification:'sha256-pg-custom',globalsIncluded:false,applicationFilesIncluded:false,restoreValidated:false,discovered:true});added++;
  }return {added,skipped,scanned:keys.length};
 }finally{storage.close();}
}
