import test from 'node:test';
import assert from 'node:assert/strict';
import {checkpointOptions,checkpointPreview,createCheckpoint,checkpointActionPreview,applyCheckpointAction} from '../lib/checkpoints.js';
import {makeApp,loggedInAgent} from './_agent.js';
function fixture(){let uuid='original',status='Running',driver='btrfs',used=10*1024**3;const snaps=[],calls=[];const c={getInstance:async name=>({name,type:'container',status,location:'node1',config:{'volatile.uuid':uuid,'user.secret':'private','snapshots.expiry':'4w'},expanded_devices:{root:{type:'disk',path:'/',pool:'data'},extra:{type:'disk',path:'/app',source:'/private/path'}}}),listSnapshots:async()=>snaps,getStoragePool:async(p,t)=>{calls.push(['pool',p,t]);return {driver};},storagePoolResources:async(_p,_t)=>({space:{total:100*1024**3,used}}),listOperations:async()=>({}),createSnapshot:async(name,snapshotName,stateful)=>{calls.push(['create',name,snapshotName,stateful]);snaps.push({name:snapshotName,created_at:'2026-10-13T12:00:00Z',stateful});}};return {c,calls,snaps,uuid:v=>uuid=v,status:v=>status=v,driver:v=>driver=v,used:v=>used=v};}
test('snapshot options project no secrets and target the actual member/root pool',async()=>{const f=fixture(),r=await checkpointOptions(f.c,'web');assert.equal(r.instance.uuid,'original');assert.equal(r.blockers.length,0);assert.deepEqual(r.excludedDisks,[{name:'extra',pool:null}]);assert.equal(r.expiryPolicy,'4w');assert.ok(f.calls.some(c=>c[0]==='pool'&&c[2]==='node1'));assert.ok(!JSON.stringify(r).includes('private'));});
test('low/unknown headroom, unsupported pools, busy operations and transitional instance states block creation',async()=>{
 for(const change of [f=>f.used(99*1024**3),f=>f.driver('dir'),f=>f.status('Starting'),f=>f.c.storagePoolResources=async()=>({}),f=>f.c.listOperations=async()=>({running:[{status_code:103}]})]){const f=fixture();change(f);const r=await checkpointOptions(f.c,'web');assert.ok(r.blockers.length);await assert.rejects(checkpointPreview(f.c,'web',{snapshotName:'snap1'}));assert.ok(!f.calls.some(c=>c[0]==='create'));}
});
test('invalid/duplicate names, changed UUID/state and changed snapshot inventory reject before writes',async()=>{
 for(const value of ['../bad','a'.repeat(64),'has/slash'])await assert.rejects(checkpointPreview(fixture().c,'web',{snapshotName:value}));
 for(const change of [f=>f.uuid('replacement'),f=>f.status('Stopped'),f=>f.snaps.push({name:'other'})]){const f=fixture(),r=await checkpointPreview(f.c,'web',{snapshotName:'snap1'});change(f);await assert.rejects(createCheckpoint(f.c,'web',{snapshotName:'snap1',expectedUuid:r.instance.uuid,revision:r.revision,confirmName:'web'}),/changed/);assert.ok(!f.calls.some(c=>c[0]==='create'));}
});
test('snapshot creation saves no memory, verifies presence and never retries uncertain writes',async()=>{const f=fixture(),r=await checkpointPreview(f.c,'web',{snapshotName:'snap1'});await createCheckpoint(f.c,'web',{snapshotName:'snap1',expectedUuid:r.instance.uuid,revision:r.revision,confirmName:'web'});assert.deepEqual(f.calls.filter(c=>c[0]==='create'),[['create','web','snap1',false]]);
 const g=fixture();let writes=0;g.c.createSnapshot=async()=>{writes++;throw Error('connection lost');};const v=await checkpointPreview(g.c,'web',{snapshotName:'snap1'});await assert.rejects(createCheckpoint(g.c,'web',{snapshotName:'snap1',expectedUuid:v.instance.uuid,revision:v.revision,confirmName:'web'}));assert.equal(writes,1);
});
test('a replaced instance or missing result after submission cannot be reported successful',async()=>{for(const mode of ['missing','replacement']){const f=fixture();f.c.createSnapshot=async(n,s)=>{if(mode==='replacement'){f.snaps.push({name:s});f.uuid('new');}};const r=await checkpointPreview(f.c,'web',{snapshotName:'snap1'});await assert.rejects(createCheckpoint(f.c,'web',{snapshotName:'snap1',expectedUuid:r.instance.uuid,revision:r.revision,confirmName:'web'}),/unconfirmed/);}});
test('new checkpoint routes are administrator-only and preview creates no snapshot',async()=>{const f=fixture(),{app}=await makeApp({users:[{username:'op',role:'operator'}],clientFactory:async()=>f.c}),admin=await loggedInAgent(app),op=await loggedInAgent(app,'pw','op'),id=(await admin.post('/api/servers').send({name:'lab',apiUrl:'https://h:8443',fingerprint:'F'})).body.id,url=`/api/servers/${id}/instances/web/checkpoints`;await op.get(url+'/options').expect(403);await admin.get(url+'/options').expect(200);await admin.post(url+'/preview').send({snapshotName:'snap1'}).expect(200);assert.ok(!f.calls.some(c=>c[0]==='create'));});

test('dependent custom volumes block root-only creation instead of being mislabeled excluded',async()=>{
 const f=fixture(),get=f.c.getInstance;f.c.getInstance=async name=>{const i=await get(name);i.expanded_devices.extra.dependent='true';i.expanded_devices.extra.pool='other';return i;};
 const r=await checkpointOptions(f.c,'web');assert.equal(r.dependentDisks.length,1);assert.equal(r.excludedDisks.length,0);assert.match(r.blockers.join(' '),/Dependent custom volumes/);await assert.rejects(checkpointPreview(f.c,'web',{snapshotName:'snap1'}));assert.ok(!f.calls.some(c=>c[0]==='create'));
});

test('effective inherited snapshot expiry is displayed and changing it invalidates review',async()=>{
 const f=fixture(),get=f.c.getInstance;let expiry='2w';f.c.getInstance=async name=>({...await get(name),expanded_config:{'snapshots.expiry':expiry}});const r=await checkpointPreview(f.c,'web',{snapshotName:'snap1'});assert.equal(r.expiryPolicy,'2w');expiry='1w';await assert.rejects(createCheckpoint(f.c,'web',{snapshotName:'snap1',expectedUuid:r.instance.uuid,revision:r.revision,confirmName:'web'}),/changed/);assert.ok(!f.calls.some(c=>c[0]==='create'));
});

test('active operations on another explicit instance do not block this target; unknown/target resources do',async()=>{
 const f=fixture();for(const ref of ['/1.0/instances/other','/1.0/instances/web-other']){f.c.listOperations=async()=>({running:[{status_code:103,resources:{instances:[ref]}}]});assert.equal((await checkpointOptions(f.c,'web')).blockers.length,0);}
 for(const ref of ['/1.0/instances/web','/1.0/instances/web/snapshots/snap0','https://unknown.test/1.0/instances/other','malformed']){f.c.listOperations=async()=>({running:[{status_code:103,resources:{instances:[ref]}}]});assert.ok((await checkpointOptions(f.c,'web')).blockers.length);}
});

function actionFixture(){const f=fixture();f.status('Stopped');const snapshot={name:'snap1',created_at:'2026-10-13T12:00:00Z',stateful:false,config:{'user.secret':'private'},expanded_devices:{root:{type:'disk',path:'/',pool:'data'}}};f.snaps.push(snapshot);f.c.getSnapshot=async()=>snapshot;f.c.restoreCheckpoint=async(n,s)=>f.calls.push(['restore',n,s]);f.c.deleteSnapshot=async(n,s)=>{f.calls.push(['delete',n,s]);f.snaps.splice(0,1);};return {...f,snapshot};}
const applyBody=r=>({action:r.action,snapshotName:r.snapshotName,expectedUuid:r.instance.uuid,revision:r.revision,confirmName:'web',confirmSnapshot:r.snapshotName});
test('restore and delete reviews project no private snapshot configuration and require exact confirmations',async()=>{
 for(const action of ['restore','delete']){const f=actionFixture(),r=await checkpointActionPreview(f.c,'web',{action,snapshotName:'snap1'});assert.ok(!JSON.stringify(r).includes('private'));assert.equal(r.snapshot.createdAt,f.snapshot.created_at);for(const change of [{confirmName:'other'},{confirmSnapshot:'other'},{expectedUuid:'replacement'},{revision:'stale'}])await assert.rejects(applyCheckpointAction(f.c,'web',{...applyBody(r),...change}));assert.equal(f.calls.filter(c=>['restore','delete'].includes(c[0])).length,0);await applyCheckpointAction(f.c,'web',applyBody(r));assert.equal(f.calls.filter(c=>c[0]===action).length,1);}
});
test('restore rejects running/stateful/changed-root/dependent snapshots without changing instance power',async()=>{
 for(const change of [f=>f.status('Running'),f=>f.snapshot.stateful=true,f=>f.snapshot.expanded_devices.root.pool='other',f=>f.snapshot.expanded_devices.extra={type:'disk',path:'/data',pool:'other',dependent:'true'}]){const f=actionFixture();change(f);await assert.rejects(checkpointActionPreview(f.c,'web',{action:'restore',snapshotName:'snap1'}));assert.equal(f.calls.filter(c=>c[0]==='restore').length,0);}
});
test('snapshot expiry/config/replacement and instance changes invalidate an action review',async()=>{
 for(const change of [f=>f.snapshot.created_at='2026-10-13T13:00:00Z',f=>f.snapshot.config['user.secret']='changed',f=>f.snapshot.expires_at='2026-11-01T00:00:00Z',f=>f.uuid('replacement'),f=>f.status('Running')]){const f=actionFixture(),r=await checkpointActionPreview(f.c,'web',{action:'restore',snapshotName:'snap1'});change(f);await assert.rejects(applyCheckpointAction(f.c,'web',applyBody(r)));assert.equal(f.calls.filter(c=>c[0]==='restore').length,0);}
});
test('deletion works below free-space reserve but active target operations still block',async()=>{
 const f=actionFixture();f.used(99*1024**3);await checkpointActionPreview(f.c,'web',{action:'delete',snapshotName:'snap1'});await assert.rejects(checkpointActionPreview(f.c,'web',{action:'restore',snapshotName:'snap1'}));f.c.listOperations=async()=>({running:[{status_code:103}]});await assert.rejects(checkpointActionPreview(f.c,'web',{action:'delete',snapshotName:'snap1'}));
});
test('uncertain mutation outcomes are never retried and failed postconditions do not report success',async()=>{
 for(const action of ['restore','delete']){const f=actionFixture();let writes=0;f.c[action==='restore'?'restoreCheckpoint':'deleteSnapshot']=async()=>{writes++;throw Error('connection lost');};const r=await checkpointActionPreview(f.c,'web',{action,snapshotName:'snap1'});await assert.rejects(applyCheckpointAction(f.c,'web',applyBody(r)));assert.equal(writes,1);}
 for(const action of ['restore','delete']){const f=actionFixture();f.c[action==='restore'?'restoreCheckpoint':'deleteSnapshot']=async()=>{if(action==='restore')f.status('Running');};const r=await checkpointActionPreview(f.c,'web',{action,snapshotName:'snap1'});await assert.rejects(applyCheckpointAction(f.c,'web',applyBody(r)),/unconfirmed/);}
});
test('snapshot action endpoints require admin and review has no side effects',async()=>{
 const f=actionFixture(),{app}=await makeApp({users:[{username:'op',role:'operator'}],clientFactory:async()=>f.c}),admin=await loggedInAgent(app),op=await loggedInAgent(app,'pw','op'),id=(await admin.post('/api/servers').send({name:'lab',apiUrl:'https://h:8443',fingerprint:'F'})).body.id,url=`/api/servers/${id}/instances/web/checkpoints`;
 await op.post(url+'/action-preview').send({action:'delete',snapshotName:'snap1'}).expect(403);await op.post(url+'/action').send({}).expect(403);const r=await admin.post(url+'/action-preview').send({action:'delete',snapshotName:'snap1'}).expect(200);assert.equal(f.snaps.length,1);await admin.post(url+'/action').send(applyBody(r.body)).expect(200);assert.equal(f.snaps.length,0);
});

test('current instance config and snapshot metadata changes cannot slip through action review',async()=>{
 const f=actionFixture(),get=f.c.getInstance;let description='before';f.c.getInstance=async n=>{const i=await get(n);i.config['user.note']=description;return i;};const r=await checkpointActionPreview(f.c,'web',{action:'restore',snapshotName:'snap1'});description='changed';await assert.rejects(applyCheckpointAction(f.c,'web',applyBody(r)),/changed/);assert.equal(f.calls.filter(c=>c[0]==='restore').length,0);
 const g=actionFixture();g.c.getSnapshot=async()=>({...g.snapshot,stateful:true});await assert.rejects(checkpointActionPreview(g.c,'web',{action:'restore',snapshotName:'snap1'}),/metadata changed/);
});

test('reviewed create HTTP route validates roles, confirmation and stale identity before dispatch',async()=>{
 const f=fixture(),{app}=await makeApp({users:[{username:'op',role:'operator'},{username:'val',role:'viewer'}],clientFactory:async()=>f.c}),admin=await loggedInAgent(app),id=(await admin.post('/api/servers').send({name:'lab',apiUrl:'https://h:8443',fingerprint:'F'})).body.id,url=`/api/servers/${id}/instances/web/checkpoints`;
 const r=await admin.post(url+'/preview').send({snapshotName:'manual-check'}).expect(200),body={snapshotName:r.body.snapshotName,expectedUuid:r.body.instance.uuid,revision:r.body.revision,confirmName:'web'};
 for(const user of ['op','val']){const agent=await loggedInAgent(app,'pw',user);await agent.post(url).send(body).expect(403);}
 await admin.post(url).send({...body,confirmName:'wrong'}).expect(400);assert.equal(f.calls.filter(c=>c[0]==='create').length,0);
 f.uuid('replacement');await admin.post(url).send(body).expect(409);assert.equal(f.calls.filter(c=>c[0]==='create').length,0);f.uuid('original');
 const result=await admin.post(url).send(body).expect(200);assert.equal(result.headers['cache-control'],'no-store');assert.equal(result.body.name,'manual-check');assert.equal(f.calls.filter(c=>c[0]==='create').length,1);
});
test('snapshot apply lock is acquired before async client lookup and also blocks policy/expiry writes',async t=>{
 const f=fixture();let delay=false,entered,release;const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});t.after(()=>release());
 const {app}=await makeApp({clientFactory:async()=>{if(delay){entered();await gate;}return f.c;}}),admin=await loggedInAgent(app),id=(await admin.post('/api/servers').send({name:'lab',apiUrl:'https://h:8443',fingerprint:'F'})).body.id,base=`/api/servers/${id}/instances/web`,r=await admin.post(base+'/checkpoints/preview').send({snapshotName:'manual-check'}).expect(200);
 delay=true;const first=admin.post(base+'/checkpoints').send({snapshotName:'manual-check',expectedUuid:r.body.instance.uuid,revision:r.body.revision,confirmName:'web'}).then(r=>r);await waiting;
 await admin.post(base+'/checkpoints').send({}).expect(409);await admin.post(base+'/snapshot-policy').send({}).expect(409);await admin.post(base+'/snapshot-expiry').send({}).expect(409);
 release();assert.equal((await first).status,200);assert.equal(f.calls.filter(c=>c[0]==='create').length,1);
});
