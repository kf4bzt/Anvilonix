import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {gzipSync} from 'node:zlib';
import tar from 'tar-stream';
import {createHash} from 'node:crypto';
import {performDirectS3Backup,resolveS3Archive} from '../lib/directS3Backup.js';
import {parseSchedule} from '../lib/backupSchedule.js';
import {backupCoverage} from '../lib/backupCoverage.js';
import {s3Identity} from '../lib/storageTargets/s3.js';
const target={id:'s3-target',type:'s3',config:{endpoint:'s3.example.test',bucket:'backups',useSSL:true}};
async function archive(){const pack=tar.pack();pack.entry({name:'backup/index.yaml',mtime:new Date(0)},'name: web\npool: work\nbackend: btrfs\noptimized: true\ntype: container\nconfig:\n  container:\n    profiles: []\n');pack.entry({name:'backup/data',mtime:new Date(0)},'test data');pack.finalize();const chunks=[];for await(const c of pack)chunks.push(c);return gzipSync(Buffer.concat(chunks));}
async function fixture(){const data=await archive(),objects=new Map(),rows=new Map(),events=[];let tamper=false,failUpload=false,deleteCalls=0;
const storage={test:async()=>{},upload:async(s,k)=>{events.push('upload');if(failUpload)throw Error('access denied');const cs=[];for await(const c of s)cs.push(c);objects.set(k,Buffer.concat(cs));},download:async k=>Readable.from([tamper?Buffer.from('corrupt'):objects.get(k)]),stat:async k=>({size:objects.get(k).length,etag:'stable',mtime:'2026-10-19T00:00:00Z',versionId:null}),putManifest:async(k,v)=>{events.push('manifest');objects.set(k,Buffer.from(JSON.stringify(v)));},readManifest:async k=>JSON.parse(objects.get(k).toString()),abort:async()=>events.push('abort'),remove:async()=>deleteCalls++,close:()=>{}};
const store={saveS3Archive:async r=>{rows.set(r.id,r);events.push(r.status);},listS3Archives:async()=>[...rows.values()],getRawTarget:async()=>target};
const args={source:{id:'source'},instance:'web',target,secret:{},runId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',store,coverageReview:{scope:'full',includeSnapshots:true,boundBytes:1024**2},makeStorage:()=>storage,openStream:async()=>Readable.from([data])};
return {args,storage,store,objects,rows,events,tamper:()=>tamper=true,fail:()=>failUpload=true,deleteCalls:()=>deleteCalls};}
test('direct stream verifies remote bytes and metadata before publishing completion',async()=>{const f=await fixture();const result=await performDirectS3Backup(f.args);assert.equal(result.destination.mode,'s3');assert.equal(result.localLocation,undefined);assert.equal(result.bytes,(await archive()).length);const row=[...f.rows.values()][0];assert.equal(row.status,'completed');assert.equal(row.metadata.instance,'web');assert.equal(row.sha256,createHash('sha256').update(await archive()).digest('hex'));assert.ok(f.events.indexOf('manifest')<f.events.indexOf('completed'));assert.equal(f.deleteCalls(),0);
const selected=await resolveS3Archive({store:f.store,getSecret:()=>({}),sourceId:'source',instance:'web',name:row.name,targetId:target.id,makeStorage:()=>f.storage});assert.equal((await selected.storage.stat()).size,row.bytes);selected.close?.();});
test('upload denial never creates a completion manifest or falls back to local disk',async()=>{const f=await fixture();f.fail();await assert.rejects(performDirectS3Backup(f.args),/did not verify/);assert.equal([...f.rows.values()][0].status,'needs-review');assert.equal([...f.objects.keys()].some(k=>k.endsWith('manifest.json')),false);assert.ok(f.events.includes('abort'));assert.equal(f.deleteCalls(),0);});
test('remote corruption and truncated gzip never count as completed backups',async()=>{const f=await fixture();f.tamper();await assert.rejects(performDirectS3Backup(f.args));assert.equal([...f.rows.values()][0].status,'needs-review');const g=await fixture();const data=await archive();g.args.openStream=async()=>Readable.from([data.subarray(0,data.length-10)]);await assert.rejects(performDirectS3Backup(g.args),e=>!e.localStop);assert.equal([...g.rows.values()][0].status,'needs-review');});
test('stream errors and exceeding reviewed size fail closed without deleting older objects',async()=>{const f=await fixture();f.args.coverageReview.boundBytes=1;await assert.rejects(performDirectS3Backup(f.args),e=>e.localStop===true&&/exceeds its reviewed bound/.test(e.message));assert.equal([...f.rows.values()][0].status,'failed');assert.equal(f.deleteCalls(),0);const g=await fixture();g.args.openStream=async()=>Readable.from((async function*(){yield Buffer.from('part');throw Error('source disconnected');})());await assert.rejects(performDirectS3Backup(g.args),e=>!e.localStop&&/source disconnected/.test(e.message));assert.equal([...g.rows.values()][0].status,'needs-review');});
test('changed target identity or missing remote completion marker blocks recovery',async()=>{const f=await fixture();await performDirectS3Backup(f.args);const r=[...f.rows.values()][0];const args={store:f.store,getSecret:()=>({}),sourceId:'source',instance:'web',name:r.name,targetId:target.id,makeStorage:()=>f.storage};f.store.getRawTarget=async()=>({...target,config:{...target.config,bucket:'different'}});await assert.rejects(resolveS3Archive(args),/destination changed/);f.store.getRawTarget=async()=>target;f.objects.delete(r.manifestKey);await assert.rejects(resolveS3Archive(args));assert.equal(r.targetIdentity,s3Identity(target));});
test('legacy schedule destination semantics stay additive and S3-only is explicit',()=>{assert.equal(parseSchedule({targetId:'remote'}).destinationMode,'target');assert.equal(parseSchedule({}).destinationMode,'local');assert.equal(parseSchedule({targetId:'remote',destinationMode:'s3'}).includeSnapshots,true);assert.throws(()=>parseSchedule({destinationMode:'other'}));assert.throws(()=>parseSchedule({destinationMode:'s3'}));});
test('streaming capacity bypass requires explicit capability and known source bounds',async()=>{let capable=true;const client={getInstance:async()=>({type:'container',config:{'volatile.uuid':'uuid'},expanded_devices:{root:{type:'disk',path:'/',pool:'work',size:'100GiB'}}}),getServerInfo:async()=>({api_extensions:capable?['direct_backup']:[],environment:{server_version:'7.5.1'},config:{}}),listSnapshots:async()=>[],getStorageVolume:async()=>({config:{}})};
const args={client,source:{id:'source'},instance:'web',destinationMode:'s3',includeSnapshots:true,destinationCapacity:async()=>{throw Error('must not check local disk');}};assert.equal((await backupCoverage(args)).canStart,true);capable=false;assert.ok((await backupCoverage(args)).blockers.some(b=>b.includes('direct backup')));});
test('archive catalog survives store recreation and prevents deleting referenced targets',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{createBackupStore}=await import('../lib/backupStore.js');
 const dir=await mkdtemp(join(tmpdir(),'s3-catalog-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'backups.json'),store=createBackupStore(path),target=await store.addTarget({name:'S3',type:'s3',config:{endpoint:'s3.example',bucket:'backups'},secretEnc:'private'});
 await store.saveS3Archive({id:'owned-run',targetId:target.id,status:'uploading'});const restarted=createBackupStore(path);assert.equal((await restarted.listS3Archives()).length,1);await assert.rejects(restarted.deleteTarget(target.id),e=>e.statusCode===409);await assert.rejects(restarted.updateTarget(target.id,{config:{endpoint:'other',bucket:'backups'}}),e=>e.statusCode===409);await restarted.updateTarget(target.id,{secretEnc:'rotated'});assert.equal((await restarted.getRawTarget(target.id)).secretEnc,'rotated');
});

test('S3 transfer limits validate strictly and survive schedule parsing',()=>{
 const b={destinationMode:'s3',targetId:'remote',archiveLimitGiB:32};assert.equal(parseSchedule(b).archiveLimitGiB,32);
 for(const v of [0,-1,313,1.1,'32',NaN])assert.throws(()=>parseSchedule({...b,archiveLimitGiB:v}));
 assert.throws(()=>parseSchedule({...b,destinationMode:'target'}));assert.equal(parseSchedule({destinationMode:'s3',targetId:'remote'}).archiveLimitGiB,undefined);
});

test('total streaming deadline also aborts source preparation before response headers',async()=>{
 const f=await fixture();let fire,aborted=false,cleared=false;
 f.args.setTimer=fn=>{fire=fn;return {unref(){}};};f.args.clearTimer=()=>cleared=true;
 f.args.openStream=({signal})=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'));});queueMicrotask(()=>fire());});
 await assert.rejects(performDirectS3Backup(f.args),e=>e.localStop===true&&/did not verify: S3 backup deadline exceeded/.test(e.message));assert.equal(aborted,true);assert.equal(cleared,true);assert.equal([...f.rows.values()][0].status,'failed');assert.ok(f.events.includes('abort'));assert.equal([...f.objects.keys()].some(k=>k.endsWith('manifest.json')),false);
});

test('a deliberate stop whose S3 abort fails is not a known failure',async()=>{const f=await fixture();f.args.coverageReview.boundBytes=1;const make=f.args.makeStorage;f.args.makeStorage=(...a)=>{const st=make(...a);return {...st,abort:async()=>{throw Error('abort refused');}};};await assert.rejects(performDirectS3Backup(f.args),e=>e.localStop===false);assert.equal([...f.rows.values()][0].status,'needs-review');});
test('over its bound, the upload is aborted but the rest of the export is read so Incus can finish',async()=>{
 const f=await fixture(),phases=[];let read=0,ended=false,destroyed=false;
 f.args.coverageReview.boundBytes=64*1024;f.args.onPhase=async p=>{phases.push(p);};
 f.args.openStream=async()=>{const s=Readable.from((function*(){for(let i=0;i<64;i++){read+=16*1024;yield Buffer.alloc(16*1024,i);}ended=true;})());s.on('close',()=>{if(!ended)destroyed=true;});return s;};
 await assert.rejects(performDirectS3Backup(f.args),e=>e.localStop===true&&/exceeds its reviewed bound \(0\.1 GiB\)|exceeds its reviewed bound/.test(e.message));
 assert.equal(ended,true,'every byte Incus sent was read');assert.equal(read,64*16*1024);assert.equal(destroyed,false);
 assert.deepEqual(phases.slice(-2),['s3-upload','export-drain']);
 assert.equal([...f.rows.values()][0].status,'failed');
 assert.equal([...f.objects.keys()].some(k=>k.endsWith('archive.tar.gz')),false,'nothing partial is kept');
});
