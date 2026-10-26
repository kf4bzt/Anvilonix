import {backupIsolationSummary} from './recoveryIsolation.js';
import {createGunzip} from 'node:zlib';
import {Transform} from 'node:stream';
import tar from 'tar-stream';
import {parseDocument} from 'yaml';
import {createHash} from 'node:crypto';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const unavailable=()=>Object.assign(new Error('Backup metadata is unsupported or unreadable. Use a current Incus gzip export.'),{statusCode:409,expose:true,recoverySafe:true});
export function parseBackupIndex(text,instance){
 try {
  if(Buffer.byteLength(text)>1024*1024)throw unavailable();
  const doc=parseDocument(text,{strict:true,uniqueKeys:true});if(doc.errors.length)throw unavailable();
  const v=doc.toJS({maxAliasCount:0});
  if(!v||Array.isArray(v)||v.name!==instance||!valid(v.pool)||!valid(v.backend)||typeof v.optimized!=='boolean'||!['container','virtual-machine'].includes(v.type||'container'))throw unavailable();
  const config=v.config?.container||v.config?.instance;
  const profiles=config?.profiles;
  if(profiles!==undefined&&(!Array.isArray(profiles)||profiles.length>100||profiles.some(p=>!valid(p))))throw unavailable();
  const arch=config?.architecture;
  if(arch!==undefined&&(typeof arch!=='string'||arch.length>64))throw unavailable();
  const devices={...config?.devices,...config?.expanded_devices};
  const dependentDevices=Object.entries(devices).filter(([,d])=>d?.type==='disk'&&d.path!=='/'&&d.pool&&d.source).map(([name])=>name);
  let isolation=null;try{isolation=backupIsolationSummary(v,config);}catch{}
  return {isolation,...(dependentDevices.length?{dependentDevices}:{}),instance:v.name,type:v.type||'container',pool:v.pool,driver:v.backend,optimized:v.optimized,profiles:profiles||[],profilesKnown:!!config&&Array.isArray(profiles),architecture:arch||null,indexDigest:createHash('sha256').update(text).digest('hex')};
 }catch{throw unavailable();}
}
// Read only a bounded gzip/tar prefix. Never extract paths or guest data to disk.
// The metadata probe is not a CRC/integrity check of the whole archive.
export async function readBackupMetadata({storageTarget,key,instance,timeoutMs=4000,parseIndex=parseBackupIndex}){
 const source=await storageTarget.download(key),gunzip=createGunzip(),extract=tar.extract();
 const limit=max=>{let n=0;return new Transform({transform(chunk,enc,cb){n+=chunk.length;cb(n>max?unavailable():null,chunk);}});};
 const compressed=limit(8*1024*1024),expanded=limit(4*1024*1024),streams=[source,compressed,gunzip,expanded,extract];
 return new Promise((resolve,reject)=>{
  let done=false;const timer=setTimeout(()=>finish(unavailable()),timeoutMs);
  const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);for(const s of streams)s.destroy();error?reject(unavailable()):resolve(value);};
  for(const s of streams)s.on('error',finish);
  extract.on('entry',(header,stream,next)=>{
   stream.on('error',finish);
   if(header.name!=='backup/index.yaml'){if(header.size>4*1024*1024)return finish(unavailable());stream.resume();stream.on('end',next);return;}
   if(header.type!=='file'||header.size>1024*1024)return finish(unavailable());
   const chunks=[];let bytes=0;stream.on('data',chunk=>{bytes+=chunk.length;if(bytes>1024*1024)finish(unavailable());else chunks.push(chunk);});
   stream.on('end',()=>{try{finish(null,parseIndex(Buffer.concat(chunks).toString('utf8'),instance));}catch(e){finish(e);}});
  });
  extract.on('finish',()=>finish(unavailable()));
  source.pipe(compressed).pipe(gunzip).pipe(expanded).pipe(extract);
 });
}
