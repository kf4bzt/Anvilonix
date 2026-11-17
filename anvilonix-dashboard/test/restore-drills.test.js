import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRestoreDrills,drillName,drillOutcome,suggestedPorts} from '../lib/restoreDrills.js';

test('drill names are valid Incus names with a drill- prefix',()=>{
 assert.equal(drillName('web','a1b2c3'),'drill-web-a1b2c3');
 const long=drillName('x'.repeat(80)+'_y','a1b2c3');assert.ok(long.length<=63);assert.match(long,/^drill-[A-Za-z0-9-]+-a1b2c3$/);
 assert.equal(drillName('db.main','a1b2c3'),'drill-db-main-a1b2c3');
});

test('suggested ports come only from service URLs that depend directly on the instance',()=>{
 const services=[{url:'https://git.lab/',dependsOn:['inst:git']},{url:'http://git.lab:3000/',dependsOn:['inst:git']},{url:'https://other/',dependsOn:['inst:other']},{url:'',dependsOn:['inst:git']}];
 assert.deepEqual(suggestedPorts(services,'git'),[443,3000]);
});

test('outcomes separate passed, degraded and inconclusive',()=>{
 const healthy={agent:'available',init:'running',failedUnits:[],listeningPorts:[22,80]};
 assert.equal(drillOutcome(healthy,[80]).outcome,'passed');
 assert.deepEqual(drillOutcome(healthy,[80,443]),{outcome:'degraded',missingPorts:[443],summary:'expected port(s) 443 were not listening.'});
 assert.match(drillOutcome({...healthy,init:'degraded',failedUnits:['nginx.service']},[]).summary,/systemd reported degraded \(failed: nginx.service\)/);
 assert.equal(drillOutcome({agent:'unavailable'},[80]).outcome,'inconclusive');
 assert.equal(drillOutcome({...healthy,init:'unsupported'},[]).outcome,'inconclusive');
 assert.equal(drillOutcome({...healthy,init:'unsupported'},[80]).outcome,'passed');
 assert.equal(drillOutcome({...healthy,listeningPorts:null},[80]).outcome,'degraded');
});

const point={serverId:'lab',sourceId:'src',instance:'web',backupName:'web-2026-11-17',archiveTargetId:'s3',pool:'default'};
// Fake Control + Backups: tracks the drill copy's lifecycle and records every mutation.
function world({importStatus='success',bootsTo='Running',checks,labelOnImport=true,deleteFails=false}={}){
 const calls=[],state={copy:null,restores:[]};
 const control={request:async(path,opts={})=>{
  calls.push(`${opts.method||'GET'} ${path}`);
  if(path==='/api/servers/lab/topology/services')return {schemaVersion:1,revision:'a'.repeat(64),services:[{id:'site',label:'Site',url:'http://web.lab:8080/',dependsOn:['inst:web']}]};
  if(path==='/api/servers/lab/instances')return state.copy?[{name:state.copy.name}]:[];
  const m=path.match(/^\/api\/servers\/lab\/instances\/([^/]+)(\/.*)?$/);
  if(m){
   const [,name,rest]=m;
   if(!state.copy||state.copy.name!==decodeURIComponent(name))throw Object.assign(new Error('Upstream HTTP 404'),{status:404});
   if(!rest&&opts.method==='DELETE'){if(deleteFails)throw Object.assign(new Error('Upstream HTTP 500'),{status:500});state.copy=null;return {};}
   if(!rest)return {name:state.copy.name,status:state.copy.status,created_at:'2026-11-17',config:{'volatile.uuid':state.copy.uuid,...(labelOnImport?{'user.anvilonix.drill':state.copy.drillId}:{})}};
   if(rest==='/action'){state.copy.status=bootsTo;return {};}
   if(rest==='/drill-checks'){const body=JSON.parse(opts.body);assert.equal(body.uuid,state.copy.uuid);return checks??{agent:'available',init:'running',failedUnits:[],listeningPorts:[22,8080]};}
  }
  throw new Error('unexpected '+path);
 }};
 const recoveryCall=async(session,action,body)=>{
  calls.push(`recovery ${action}`);
  assert.equal(body.isolateDevices,true);assert.match(body.drillId,/^drill-[a-f0-9]{16}$/);assert.ok(body.restoreAs.startsWith('drill-web-'));
  if(action==='preview')return {drillId:body.drillId,revision:'rev-1',pool:body.pool,target:null,bytes:1024,isolation:{maskedDevices:[{name:'eth0',type:'nic'}]},warnings:['masked']};
  assert.equal(body.revision,'rev-1');assert.equal(body.confirmName,body.restoreAs);
  const id='11111111-2222-3333-4444-555555555555';
  if(importStatus==='success')state.copy={name:body.restoreAs,uuid:id,drillId:body.drillId,status:'Stopped'};
  state.restores=[{id,status:importStatus,message:importStatus==='success'?'Imported':'Recovery outcome is unconfirmed.'}];
  return {id,status:'running'};
 };
 const getBackups=()=>({request:async()=>({restores:state.restores})});
 return {calls,state,control,recoveryCall,getBackups};
}
async function harness(t,options={},{seed,wrapRecovery=f=>f}={}){
 const dataDir=await mkdtemp(join(tmpdir(),'drills-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 if(seed)await writeFile(join(dataDir,'drills.json'),JSON.stringify(seed));
 // A fake clock that each sleep advances, so boot deadlines elapse without real waiting.
 let now=Date.parse('2026-11-17T12:00:00Z');const clock=()=>now,sleep=async()=>{now+=5000;};
 const w=world(options),session={user:{username:'alice'},control:w.control,expires:now+3600000};
 const drills=createRestoreDrills({dataDir,getBackups:w.getBackups,recoveryCall:wrapRecovery(w.recoveryCall),clock,sleep,pollMs:5000});
 const app=express();app.use(express.json());app.use((req,res,next)=>{req.dashboard=session;next();});app.use('/drills',drills.router);
 app.use((err,req,res,next)=>res.status(err.statusCode||500).json({error:err.expose?err.message:'internal'}));
 return {...w,app,drills,session};
}
async function settle(app){for(let n=0;n<200;n++){const [d]=(await request(app).get('/drills')).body;if(d&&d.status!=='running')return d;await new Promise(r=>setTimeout(r,5));}assert.fail('drill did not finish');}
async function start(x,{ports=[8080],confirm='web',requestId='drill-request-0001'}={}){
 const review=(await request(x.app).post('/drills/preview').send(point).expect(200)).body;
 return {review,response:await request(x.app).post('/drills/apply').send({reviewId:review.reviewId,confirmName:confirm,requestId,expectedPorts:ports,bootDeadlineSeconds:120})};
}

integration('a healthy drill imports, boots, checks, deletes the copy and records timings',async t=>{
 const x=await harness(t);
 const {review,response}=await start(x);
 assert.deepEqual(review.suggestedPorts,[8080]);assert.deepEqual(review.maskedDevices,[{name:'eth0',type:'nic'}]);assert.match(review.restoreAs,/^drill-web-[a-f0-9]{6}$/);
 assert.equal(response.status,202);
 const d=await settle(x.app);
 assert.equal(d.outcome,'passed');assert.equal(d.cleanup,'deleted');assert.equal(d.status,'completed');
 assert.deepEqual(d.checks.listeningPorts,[22,8080]);assert.deepEqual(d.checks.missingPorts,[]);
 for(const k of ['importSeconds','bootSeconds','checksSeconds','recoverySeconds'])assert.equal(typeof d.timings[k],'number');
 assert.equal(x.state.copy,null);assert.equal(d.requestId,undefined);
 assert.deepEqual(x.calls.filter(c=>!c.startsWith('GET')),['recovery preview','recovery apply',`POST /api/servers/lab/instances/${d.restoreAs}/action`,`POST /api/servers/lab/instances/${d.restoreAs}/drill-checks`,`DELETE /api/servers/lab/instances/${d.restoreAs}`]);
});

integration('a missing expected port is degraded and the copy is still deleted',async t=>{
 const x=await harness(t);await start(x,{ports:[8080,5432]});
 const d=await settle(x.app);assert.equal(d.outcome,'degraded');assert.deepEqual(d.checks.missingPorts,[5432]);assert.equal(d.cleanup,'deleted');
});

integration('a copy that never boots fails and is cleaned up',async t=>{
 const x=await harness(t,{bootsTo:'Stopped'});await start(x);
 const d=await settle(x.app);assert.equal(d.outcome,'failed');assert.match(d.message,/did not reach Running/);assert.equal(d.cleanup,'deleted');
});

integration('an uncertain import is never cleaned up automatically',async t=>{
 const x=await harness(t,{importStatus:'needs-review'});await start(x);
 const d=await settle(x.app);assert.equal(d.outcome,'failed');assert.equal(d.cleanup,'skipped-uncertain');assert.equal(d.status,'needs-attention');
 assert.ok(!x.calls.some(c=>c.startsWith('DELETE')));
});

integration('cleanup refuses a copy without the drill label and reports failed cleanup',async t=>{
 const x=await harness(t,{labelOnImport:false});await start(x);
 const d=await settle(x.app);assert.equal(d.outcome,'failed');assert.equal(d.cleanup,'failed');assert.equal(d.status,'needs-attention');
 assert.ok(!x.calls.some(c=>c.startsWith('DELETE')));assert.ok(x.state.copy);
});

integration('a failed delete leaves the drill needing attention',async t=>{
 const x=await harness(t,{deleteFails:true});await start(x);
 const d=await settle(x.app);assert.equal(d.outcome,'passed');assert.equal(d.cleanup,'failed');assert.equal(d.status,'needs-attention');
});

integration('apply validates the review, confirmation, ports and deadline, and is idempotent',async t=>{
 const x=await harness(t);
 const review=(await request(x.app).post('/drills/preview').send(point).expect(200)).body;
 const base={reviewId:review.reviewId,confirmName:'web',requestId:'drill-request-0002'};
 await request(x.app).post('/drills/apply').send({...base,confirmName:'wrong'}).expect(400);
 await request(x.app).post('/drills/apply').send({...base,expectedPorts:[70000]}).expect(400);
 await request(x.app).post('/drills/apply').send({...base,bootDeadlineSeconds:5}).expect(400);
 await request(x.app).post('/drills/apply').send({...base,reviewId:'missing'}).expect(409);
 const first=(await request(x.app).post('/drills/apply').send(base).expect(202)).body;
 const again=(await request(x.app).post('/drills/apply').send(base).expect(200)).body;assert.equal(again.id,first.id);
 await request(x.app).post('/drills/preview').send({...point,pool:'../x'}).expect(400);
 await settle(x.app);
 assert.equal(x.calls.filter(c=>c==='recovery apply').length,1);
});

integration('only one drill runs per connection',async t=>{
 const x=await harness(t);
 const a=(await request(x.app).post('/drills/preview').send(point).expect(200)).body,b=(await request(x.app).post('/drills/preview').send(point).expect(200)).body;
 await request(x.app).post('/drills/apply').send({reviewId:a.reviewId,confirmName:'web',requestId:'drill-request-000a'}).expect(202);
 await request(x.app).post('/drills/apply').send({reviewId:b.reviewId,confirmName:'web',requestId:'drill-request-000b'}).expect(409);
 await settle(x.app);
});

integration('an older Backups engine without drill support is refused at review',async t=>{
 const x=await harness(t,{},{wrapRecovery:call=>async(s,a,b)=>{const r=await call(s,a,b);delete r.drillId;return r;}});
 assert.match((await request(x.app).post('/drills/preview').send(point).expect(409)).body.error,/Update the Backups engine/);
});

integration('a restart marks running drills for attention without replaying them',async t=>{
 const x=await harness(t,{},{seed:[{id:'old',serverId:'lab',status:'running',startedAt:'2026-11-17T00:00:00Z',restoreAs:'drill-web-abcdef'}]});
 const [d]=(await request(x.app).get('/drills').expect(200)).body;assert.equal(d.status,'needs-attention');assert.match(d.message,/restarted/);
 assert.ok(!x.calls.some(c=>c.startsWith('recovery')));
});

integration('leftover drill copies are listed and deleted only when label and UUID match',async t=>{
 const x=await harness(t,{importStatus:'success',deleteFails:false,labelOnImport:true});
 x.state.copy={name:'drill-web-abcdef',uuid:'u-1',drillId:'drill-0123456789abcdef',status:'Stopped'};
 const list=(await request(x.app).get('/drills/leftovers?serverId=lab').expect(200)).body;
 assert.deepEqual(list.copies.map(c=>[c.name,c.uuid,c.active]),[['drill-web-abcdef','u-1',false]]);
 await request(x.app).post('/drills/leftovers/drill-web-abcdef/delete').send({serverId:'lab',expectedUuid:'u-2',confirmName:'drill-web-abcdef'}).expect(409);
 await request(x.app).post('/drills/leftovers/web/delete').send({serverId:'lab',expectedUuid:'u-1',confirmName:'web'}).expect(400);
 assert.ok(x.state.copy);
 await request(x.app).post('/drills/leftovers/drill-web-abcdef/delete').send({serverId:'lab',expectedUuid:'u-1',confirmName:'drill-web-abcdef'}).expect(200);
 assert.equal(x.state.copy,null);
});

test('drill evidence uses the latest finished drill per instance or backup',async()=>{
 const {latestDrills,drillBadge,drillSummary}=await import('../public/workspace/drills-ui.js');
 const rows=[
  {instance:'web',sourceId:'src',backupName:'b2',status:'running',outcome:null,startedAt:'2026-11-17T03:00:00Z'},
  {instance:'web',sourceId:'src',backupName:'b2',status:'needs-attention',outcome:'degraded',startedAt:'2026-11-17T02:00:00Z',finishedAt:'2026-11-17T02:05:00Z',timings:{recoverySeconds:260}},
  {instance:'web',sourceId:'src',backupName:'b1',status:'completed',outcome:'passed',startedAt:'2026-11-16T02:00:00Z',finishedAt:'2026-11-16T02:04:00Z'},
  {instance:'db',sourceId:'src',backupName:'d1',status:'completed',outcome:'passed',startedAt:'2026-09-01T02:00:00Z',finishedAt:'2026-09-01T02:04:00Z'},
 ];
 assert.equal(latestDrills(rows).get('web').outcome,'degraded');
 assert.equal(latestDrills(rows,{byBackup:true}).get('src/web/b1').outcome,'passed');
 assert.match(drillBadge(latestDrills(rows).get('web')),/pill warn">Drill degraded · .* · 4m20s/);
 assert.match(drillBadge(undefined,{empty:'Never drilled'}),/Never drilled/);
 assert.deepEqual(drillSummary(rows,Date.parse('2026-11-17T12:00:00Z')),{proven:1,drilled:1,runs:2});
});
