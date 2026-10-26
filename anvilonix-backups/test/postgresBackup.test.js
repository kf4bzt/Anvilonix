import {s3Identity} from '../lib/storageTargets/s3.js';
import test from 'node:test';import assert from 'node:assert/strict';import {Readable} from 'node:stream';
import {createPostgresGuest,reviewPostgres,exportPostgres,databaseName,databaseArchiveKey,discoverPostgresArchives} from '../lib/postgresBackup.js';
const GiB=1024**3,source={id:'source',apiUrl:'https://lab:8443',fingerprint:'AA'},target={id:'target',type:'s3',config:{endpoint:'s3.example',bucket:'backups'}};
const metadata={version:'17.10',systemIdentifier:'123456',oid:16000,bytes:400000000,freeBytes:10*GiB,totalBytes:20*GiB};
const instance={name:'joplin',type:'container',status:'Running',location:'node',config:{'volatile.uuid':'instance-id'},devices:{},expanded_config:{},expanded_devices:{},profiles:[]};
test('review binds database incarnation, source, instance and target while allowing normal data growth',async()=>{
 let m={...metadata},i={...instance};const args={client:{getInstance:async()=>i},guest:{metadata:async()=>m},source,instance:'joplin',database:'joplin',archiveLimitGiB:1,target};
 const a=await reviewPostgres(args);m.bytes++;assert.equal((await reviewPostgres(args)).revision,a.revision);m.oid++;assert.notEqual((await reviewPostgres(args)).revision,a.revision);m={...metadata};i={...i,location:'other'};assert.notEqual((await reviewPostgres(args)).revision,a.revision);
 i={...instance};m.freeBytes=GiB;await assert.rejects(reviewPostgres(args),/reserve/);m={...metadata};i={...instance,status:'Stopped'};await assert.rejects(reviewPostgres(args),/running/i);
 for(const database of ["x'; rm -rf /",'-other','a/b','a.b','',null])await assert.rejects(reviewPostgres({...args,database}));
 for(const archiveLimitGiB of [0,9,1.5,'1'])await assert.rejects(reviewPostgres({...args,archiveLimitGiB}));
 assert.ok(databaseName('app_123'));assert.throws(()=>databaseArchiveKey({sourceId:'../bad',instance:'app',database:'db',id:'id'}));
});
test('guest reads bounded metadata only and pins local PostgreSQL connection settings',async()=>{
 const commands=[];const guest=createPostgresGuest(source,{call:async(method,path,body)=>{commands.push(body);return {metadata:{return:0,output:{1:'/1.0/instances/joplin/logs/exec_a.stdout'}}};},open:async()=>Readable.from([Buffer.from(JSON.stringify({...metadata,freeBytes:undefined,totalBytes:undefined})+'\n10485760 1024 20971520\n')])});
 const m=await guest.metadata('joplin','joplin');assert.equal(m.oid,16000);assert.ok(commands[0].command.at(-1).includes("'oid',oid::bigint"));assert.equal(m.freeBytes,10*GiB);assert.deepEqual(commands[0].command.slice(0,6),['/usr/bin/env','-i','LANG=C','PATH=/usr/sbin:/usr/bin:/sbin:/bin','PGPASSFILE=/dev/null','PGSERVICEFILE=/dev/null']);assert.equal(commands[0].environment,undefined);assert.ok(!commands[0].command.some(v=>v.startsWith('PGSERVICE=')));assert.ok(commands[0].command.at(-1).includes('test ! -x /opt/gitlab/bin/gitlab-ctl'));await assert.rejects(guest.metadata('joplin','bad;command'));assert.equal(commands.length,1);
 await guest.dump('joplin','joplin','run-id',GiB);assert.equal(commands.at(-1)['record-output'],false);assert.ok(commands.at(-1).command.at(-1).includes('timeout 180'));assert.ok(commands.at(-1).command.at(-1).includes('ulimit -f 2097152'));
 const bad=createPostgresGuest(source,{call:async()=>({metadata:{return:0,output:{1:'/wrong'}}})});await assert.rejects(bad.metadata('joplin','joplin'),/output unavailable/);
});
function fixture(){
 let data=Buffer.from('PGDMPfixture-content'),corrupt=false,cleanups=0,puts=0;const rows=[];const storage={test:async()=>{},upload:async stream=>{const chunks=[];for await(const b of stream)chunks.push(b);data=Buffer.concat(chunks);},download:async()=>Readable.from([corrupt?Buffer.from('PGDMPwrong-content!!'):data]),stat:async()=>({size:data.length,etag:'fixed',versionId:null}),putManifest:async()=>{puts++;},close:()=>{},abort:async()=>{}};
 const args={source,guest:{dump:async()=>'/private/dump',open:async()=>Readable.from([data]),cleanup:async()=>cleanups++},plan:{instance:'joplin',database:'joplin',member:'node',postgresVersion:'17.10',archiveLimitGiB:1,limitBytes:1024,identity:{systemIdentifier:'123',oid:16,instanceIdentity:'hash'}},target,secret:{},store:{saveS3DatabaseArchive:async r=>rows.push(r)},runId:'run-id',makeStorage:()=>storage};
 return {args,storage,rows,corrupt:()=>corrupt=true,data:v=>data=Buffer.from(v),counts:()=>({cleanups,puts})};
}
test('native export verifies remote bytes and custom header, cleans its own staging file and writes a separate completion marker',async()=>{const x=fixture();const r=await exportPostgres(x.args);assert.ok(r.bytes>0);const row=x.rows.at(-1);assert.equal(row.status,'completed');assert.equal(row.resourceKind,'postgresql-database');assert.equal(row.verification,'sha256-pg-custom');assert.equal(row.restoreValidated,false);assert.equal(row.scheduled,false);assert.match(row.key,/^anvilonix\/v1\/databases\//);assert.deepEqual(x.counts(),{cleanups:1,puts:1});});
for(const fault of ['corrupt','oversize','not-pg','cleanup','manifest'])test('native export never completes on '+fault,async()=>{const x=fixture();if(fault==='corrupt')x.corrupt();if(fault==='oversize')x.args.plan.limitBytes=5;if(fault==='not-pg')x.data('wrong');if(fault==='cleanup')x.args.guest.cleanup=async()=>{throw Error('private raw error');};if(fault==='manifest')x.storage.putManifest=async()=>{throw Error('private raw error');};await assert.rejects(exportPostgres(x.args),/^Error: Database export needs inspection$/);assert.equal(x.rows.at(-1).status,'needs-review');assert.ok(!x.rows.some(r=>r.status==='completed'));if(['corrupt','oversize','not-pg'].includes(fault))assert.equal(x.counts().cleanups,0);});

function discoveryFixture(){
 const row={schemaVersion:1,resourceKind:'postgresql-database',id:'12345678-1234-1234-1234-123456789012',sourceId:'old-source',instance:'notes',database:'notes',status:'completed',targetIdentity:s3Identity(target),format:'pg_dump-custom',verification:'sha256-pg-custom',bytes:100,sha256:'a'.repeat(64),createdAt:'2026-10-21T12:00:00Z',verifiedAt:'2026-10-21T12:01:00Z',postgresVersion:'17.10',globalsIncluded:false,applicationFilesIncluded:false,etag:'etag',versionId:null,restoreValidated:true,secret:'must-not-import'};
 row.key=databaseArchiveKey(row);row.manifestKey=row.key.replace('database.dump','manifest.json');const rows=[];let closed=0;
 const storage={listManifests:async()=>['anvilonix/v1/volumes/other/manifest.json',row.manifestKey],readManifest:async()=>row,stat:async()=>({size:100,etag:'etag',versionId:null}),close:()=>closed++};
 const store={listS3DatabaseArchives:async()=>rows,saveS3DatabaseArchive:async r=>rows.push(r)};
 return {row,rows,storage,closed:()=>closed,args:{store,target,secret:{},sourceId:'new-source',makeStorage:()=>storage}};
}
test('database discovery rebuilds a separate catalog with a new source/target registration and no restore claims or remote writes',async()=>{
 const x=discoveryFixture();const r=await discoverPostgresArchives(x.args);assert.deepEqual(r,{added:1,skipped:0,scanned:2});const row=x.rows[0];assert.equal(row.sourceId,'old-source');assert.equal(row.catalogSourceId,'new-source');assert.equal(row.targetId,target.id);assert.equal(row.restoreValidated,false);assert.equal(row.secret,undefined);assert.equal(row.discovered,true);assert.equal(x.closed(),1);
 assert.equal((await discoverPostgresArchives(x.args)).added,0);assert.equal(x.rows.length,1);
});
for(const [field,value]of Object.entries({resourceKind:'custom-volume',schemaVersion:2,status:'uploading',targetIdentity:'wrong',id:'../bad',key:'elsewhere',manifestKey:'elsewhere',format:'sql',verification:'header-only',bytes:0,sha256:'bad',createdAt:'invalid',verifiedAt:'invalid',postgresVersion:'99.1',globalsIncluded:true,applicationFilesIncluded:true}))test('database discovery rejects invalid '+field,async()=>{const x=discoveryFixture();x.row[field]=value;assert.equal((await discoverPostgresArchives(x.args)).added,0);assert.equal(x.rows.length,0);assert.equal(x.closed(),1);});
test('database discovery rejects changed objects and ID conflicts, and closes storage on failures',async()=>{
 const x=discoveryFixture();x.storage.stat=async()=>({size:99,etag:'etag',versionId:null});assert.equal((await discoverPostgresArchives(x.args)).added,0);
 x.rows.push({...x.row,key:'conflicting'});await assert.rejects(discoverPostgresArchives(x.args),/conflicts/);assert.equal(x.rows.length,1);
 x.storage.listManifests=async()=>{throw Error('Unavailable');};await assert.rejects(discoverPostgresArchives(x.args),/Unavailable/);assert.equal(x.closed(),3);
});
