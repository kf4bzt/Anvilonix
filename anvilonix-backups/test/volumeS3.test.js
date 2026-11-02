import test from 'node:test';import assert from 'node:assert/strict';
import {Readable} from 'node:stream';import {gzipSync} from 'node:zlib';import tar from 'tar-stream';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {parseVolumeIndex,reviewVolume,performVolumeBackup,resolveVolumeArchive,volumeArchiveKey} from '../lib/volumeS3.js';
import {createBackupStore} from '../lib/backupStore.js';
import {volumeTar,volumeText as text} from './_volumeFixture.js';
const source={id:'src',type:'incus',apiUrl:'https://lab:8443',fingerprint:'pin'};
const client=()=>({getStoragePoolResources:async()=>({space:{total:1024**4,used:0}}),getStoragePool:async()=>({name:'work',status:'Created',driver:'btrfs'}),getStorageVolume:async(p,t,n)=>n==='staging'?({name:'staging',config:{}}):({name:'data',type:'custom',location:'node',content_type:'filesystem',created_at:'2026-10-01',config:{size:'8GiB'},used_by:['/1.0/instances/web']}),getServerInfo:async()=>({api_extensions:['direct_backup','custom_volume_backup'],config:{'storage.backups_volume':'work/staging'}}),listStorageVolumeSnapshots:async()=>[],listInstances:async()=>[{name:'web',location:'node',status:'Running',expanded_devices:{data:{type:'disk',pool:'work',source:'data',path:'/data'}}}]});
const args=c=>({source,client:c||client(),pool:'work',name:'data',member:'node',includeSnapshots:true,limitGiB:16,portable:false});
test('custom metadata is bounded, typed and separate from instance metadata',()=>{const m=parseVolumeIndex(text,'data');assert.equal(m.kind,'custom-volume');assert.equal(m.quotaBytes,8*1024**3);assert.throws(()=>parseVolumeIndex(text,'other'));assert.throws(()=>parseVolumeIndex(text.replace('type: custom','type: container'),'data'));assert.throws(()=>parseVolumeIndex(text+'name: duplicate\n','data'));assert.throws(()=>parseVolumeIndex(text.replace('content_type: filesystem','content_type: iso'),'data'));});
test('review binds source, member, config, attachments, snapshots, format and transfer ceiling',async()=>{const c=client(),p=await reviewVolume(args(c));assert.equal(p.attachments.length,1);assert.equal(p.resource.standalone,false);assert.notEqual(p.revision,(await reviewVolume({...args(c),limitGiB:32})).revision);c.listInstances=async()=>[];assert.notEqual(p.revision,(await reviewVolume(args(c))).revision);c.getServerInfo=async()=>({api_extensions:['direct_backup']});await assert.rejects(reviewVolume(args(c)),/advertise/);await assert.rejects(reviewVolume({...args(),name:'../data'}));await assert.rejects(reviewVolume({...args(),limitGiB:null}));});
test('volume stream has an independent catalog and namespace, verifies bytes, and locks target configuration',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'volume-s3-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'state.json'),store=createBackupStore(path),target=await store.addTarget({name:'S3',type:'s3',config:{endpoint:'s3.example',bucket:'backups'},secretEnc:'secret'}),objects=new Map(),data=await volumeTar();let aborts=0;
 const storage={test:async()=>{},upload:async(s,k)=>{const c=[];for await(const b of s)c.push(b);objects.set(k,Buffer.concat(c));},download:async k=>Readable.from([objects.get(k)]),stat:async k=>({size:objects.get(k).length,etag:'stable',versionId:null,mtime:'2026-10-19'}),putManifest:async(k,v)=>objects.set(k,Buffer.from(JSON.stringify(v))),readManifest:async k=>JSON.parse(objects.get(k)),abort:async()=>aborts++,close:()=>{}};
 const review=await reviewVolume(args());await performVolumeBackup({source,review,target,secret:{},store,runId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',makeStorage:()=>storage,openStream:async()=>Readable.from([data])});
 assert.deepEqual(await store.listS3Archives(),[]);const restarted=createBackupStore(path),[row]=await restarted.listS3VolumeArchives();assert.equal(row.status,'completed');assert.equal(row.key,volumeArchiveKey(row));assert.ok(row.key.startsWith('anvilonix/v1/volumes/'));assert.equal(row.metadata.kind,'custom-volume');assert.equal(aborts,0);assert.equal(row.scheduled,false);
 await performVolumeBackup({source,review,target,secret:{},store,runId:'cccccccc-cccc-cccc-cccc-cccccccccccc',scheduled:true,makeStorage:()=>storage,openStream:async()=>Readable.from([data])});
 const scheduled=(await store.listS3VolumeArchives()).find(r=>r.id.startsWith('cccc'));assert.equal(scheduled.scheduled,true);assert.equal((await storage.readManifest(scheduled.manifestKey)).scheduled,true);
 await assert.rejects(restarted.deleteTarget(target.id),e=>e.statusCode===409);await assert.rejects(restarted.updateTarget(target.id,{config:{endpoint:'changed',bucket:'backups'}}),e=>e.statusCode===409);
 const selected=await resolveVolumeArchive({store:restarted,id:row.id,getSecret:()=>({}),makeStorage:()=>storage});assert.equal(selected.row.id,row.id);objects.set(row.manifestKey,Buffer.from('{}'));await assert.rejects(resolveVolumeArchive({store,id:row.id,getSecret:()=>({}),makeStorage:()=>storage}));
 review.boundBytes=1;await assert.rejects(performVolumeBackup({source,review,target,secret:{},store,runId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',makeStorage:()=>storage,openStream:async()=>Readable.from([data])}));assert.equal((await store.listS3VolumeArchives()).find(r=>r.id.startsWith('bbbb')).status,'needs-review');assert.equal(aborts,1);
});

test('recovery capacity includes Incus archive staging and restored data on a shared pool',async()=>{
 const {volumeRestoreCapacity}=await import('../lib/volumeS3.js'),GiB=1024**3;let total=20*GiB;
 const c={getStoragePool:async()=>({status:'Created',config:{}}),getStoragePoolResources:async()=>({space:{total,used:0}}),getServerInfo:async()=>({config:{'storage.backups_volume':'work/staging'}}),getStorageVolume:async()=>({config:{}})};
 const a={client:c,pool:'work',member:'node',metadata:{quotaBytes:8*GiB,snapshotQuotaBytes:[],snapshots:[]},archiveBytes:2*GiB};assert.equal((await volumeRestoreCapacity(a)).stagingRequiredBytes,2*GiB);
 total=12*GiB;await assert.rejects(volumeRestoreCapacity(a),/Shared pool/);
 total=20*GiB;c.getServerInfo=async()=>({config:{}});await assert.rejects(volumeRestoreCapacity(a),/dedicated/);
 c.getServerInfo=async()=>({config:{'storage.backups_volume':'work/staging'}});c.getStorageVolume=async()=>({config:{size:'1GiB'}});c.getStorageVolumeState=async()=>({usage:{used:0}});await assert.rejects(volumeRestoreCapacity(a),/staging capacity/);
});

test('staging capacity honors inherited pool volume quotas',async()=>{
 const {volumeRestoreCapacity}=await import('../lib/volumeS3.js'),GiB=1024**3,c={getStoragePoolResources:async()=>({space:{total:100*GiB,used:0}}),getServerInfo:async()=>({config:{'storage.backups_volume':'stage/working'}}),getStoragePool:async()=>({status:'Created',config:{'volume.size':'1GiB'}}),getStorageVolume:async()=>({config:{}}),getStorageVolumeState:async()=>({usage:{used:0}})};
 await assert.rejects(volumeRestoreCapacity({client:c,pool:'work',member:'node',metadata:{quotaBytes:8*GiB,snapshotQuotaBytes:[],snapshots:[]},archiveBytes:2*GiB}),/staging capacity/);
});

test('drivers without an optimized backup format require an explicit portable export',async()=>{const c=client();c.getStoragePool=async()=>({name:'work',status:'Created',driver:'dir'});await assert.rejects(reviewVolume(args(c)),/portable export/);const p=await reviewVolume({...args(c),portable:true});assert.equal(p.portable,true);assert.equal(p.workingSpace,null);});
