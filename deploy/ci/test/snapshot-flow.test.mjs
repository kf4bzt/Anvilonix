// Real Dashboard -> Control HTTP regression; only the Incus client is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeApp,loggedInAgent} from '../../../incus-control/test/_agent.js';
import {createApp as createDashboard} from '../../../anvilonix-dashboard/app.js';
async function harness(t,{missing=false,uncertain=false}={}){
 const state={uuid:'original',status:'Running',snapshots:[],creates:0,restores:0,deletes:0};
 const root={root:{type:'disk',path:'/',pool:'data'}};
 const client={getInstance:async name=>({name,type:'container',status:state.status,location:'member-a',config:{'volatile.uuid':state.uuid},expanded_devices:root}),listSnapshots:async()=>structuredClone(state.snapshots),getSnapshot:async(_name,snapshotName)=>structuredClone(state.snapshots.find(s=>s.name===snapshotName)),getStoragePool:async()=>({driver:'btrfs'}),storagePoolResources:async()=>({space:{total:100*1024**3,used:10*1024**3}}),listOperations:async()=>({}),createSnapshot:async(_name,name,stateful)=>{assert.equal(stateful,false);state.creates++;state.snapshots.push({name,created_at:'2026-11-17T12:00:00Z',stateful:false,config:{'user.secret':'synthetic-private'},expanded_devices:root});if(uncertain)throw Error('Synthetic connection lost after dispatch');},restoreCheckpoint:async()=>{state.restores++;},deleteSnapshot:async(_name,name)=>{state.deletes++;state.snapshots=state.snapshots.filter(s=>s.name!==name);}};
 Object.assign(client,{listInstances:async()=>[{name:'npm-proxy01',type:'container',status:state.status,created_at:'2026-11-01T00:00:00Z',expanded_devices:root,config:{'user.secret':'synthetic-private','volatile.uuid':state.uuid}}],listNetworks:async()=>[],listStoragePools:async()=>[{name:'data',driver:'btrfs',status:'Created'}],serverInfo:async()=>({environment:{server_name:'host-a'}}),getCluster:async()=>({enabled:false})});
 const control=await makeApp({clientFactory:async()=>client}),admin=await loggedInAgent(control.app);
 const registered=await admin.post('/api/servers').send({name:'Synthetic lab',apiUrl:'https://incus.invalid:8443',fingerprint:'F'}).expect(201);
 const serverId=registered.body.id;
 const controlServer=http.createServer((req,res)=>{if(missing&&req.method==='POST'&&req.url.endsWith('/checkpoints')){res.writeHead(404,{'content-type':'text/plain'});return res.end('Cannot POST reviewed checkpoint');}control.app(req,res);});
 await new Promise(resolve=>controlServer.listen(0,'127.0.0.1',resolve));
 const dataDir=await mkdtemp(join(tmpdir(),'snapshot-cross-app-'));
 const dashboard=createDashboard({sessionSecret:'snapshot-test-session-'.repeat(3),dataDir,controlUrl:`http://127.0.0.1:${controlServer.address().port}`,apps:{}});await dashboard.locals.native.ready;
 const dashboardServer=http.createServer(dashboard);await new Promise(resolve=>dashboardServer.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{dashboardServer.closeAllConnections?.();controlServer.closeAllConnections?.();await Promise.all([new Promise(resolve=>dashboardServer.close(resolve)),new Promise(resolve=>controlServer.close(resolve))]);await rm(dataDir,{recursive:true,force:true});await rm(control.dir,{recursive:true,force:true});});
 const origin=`http://127.0.0.1:${dashboardServer.address().port}`;
 const login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',password:'pw'})});assert.equal(login.status,200);
 const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
 async function request(path,{method='GET',body}={}){const r=await fetch(origin+path,{method,headers:{cookie,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,body:await r.json()};}
 async function finished(){for(let n=0;n<200;n++){const r=await request('/api/workspace/operations');const job=r.body[0];if(job&&!['queued','running'].includes(job.status))return job;await new Promise(resolve=>setTimeout(resolve,10));}throw Error('Operation did not finish');}
 return {state,request,finished,url:`/api/workspace/servers/${serverId}/instances/npm-proxy01/checkpoints`};
}
const submit=(review,requestId='real-snapshot-request-1234')=>({reviewId:review.reviewId,confirmName:'npm-proxy01',requestId});
test('actual Dashboard and Control create one reviewed manual snapshot and record success',async t=>{
 const f=await harness(t),r=await f.request(f.url+'/preview',{method:'POST',body:{snapshotName:'manual-check'}});assert.equal(r.status,200);assert.equal(f.state.creates,0);
 assert.equal((await f.request(f.url,{method:'POST',body:{...submit(r.body),confirmName:'wrong'}})).status,400);assert.equal(f.state.creates,0);
 assert.equal((await f.request(f.url,{method:'POST',body:submit(r.body)})).status,202);const completed=await f.finished();assert.equal(completed.status,'succeeded');assert.equal(f.state.creates,1);assert.equal(f.state.snapshots[0].name,'manual-check');const detail=await f.request('/api/workspace/operations/'+completed.id);assert.equal(detail.body.canInspectSnapshot,true);const observed=await f.request('/api/workspace/operations/'+completed.id+'/snapshot-observation');assert.equal(observed.body.state,'snapshot-present');assert.ok(!JSON.stringify(observed.body).includes('synthetic-private'));assert.equal(f.state.creates,1);
 assert.equal((await f.request(f.url,{method:'POST',body:submit(r.body)})).status,202);assert.equal(f.state.creates,1);
});
test('a changed instance is rejected through the real HTTP path without dispatching a snapshot',async t=>{
 const f=await harness(t),r=await f.request(f.url+'/preview',{method:'POST',body:{snapshotName:'manual-check'}});f.state.uuid='replacement';assert.equal((await f.request(f.url,{method:'POST',body:submit(r.body)})).status,202);const job=await f.finished();assert.equal(job.status,'needs-attention');assert.match(job.message,/changed/);assert.equal(f.state.creates,0);
});
test('an uncertain create may leave a snapshot but is never replayed automatically',async t=>{
 const f=await harness(t,{uncertain:true}),r=await f.request(f.url+'/preview',{method:'POST',body:{snapshotName:'manual-check'}});await f.request(f.url,{method:'POST',body:submit(r.body)});const uncertain=await f.finished();assert.equal(uncertain.status,'needs-attention');assert.equal(f.state.creates,1);assert.equal(f.state.snapshots.length,1);const observed=await f.request('/api/workspace/operations/'+uncertain.id+'/snapshot-observation');assert.equal(observed.body.state,'snapshot-present');assert.equal((await f.request('/api/workspace/operations/'+uncertain.id)).body.status,'needs-attention');assert.equal(f.state.creates,1);await f.request(f.url,{method:'POST',body:submit(r.body)});assert.equal(f.state.creates,1);
});
test('a missing Control apply route records an actionable message and makes no Incus mutation',async t=>{
 const f=await harness(t,{missing:true}),r=await f.request(f.url+'/preview',{method:'POST',body:{snapshotName:'manual-check'}});await f.request(f.url,{method:'POST',body:submit(r.body)});const job=await f.finished();assert.equal(job.status,'needs-attention');assert.match(job.message,/reviewed snapshot endpoint/);assert.match(job.message,/not retried/);assert.equal(job.failure.httpStatus,404);assert.equal(job.failure.category,'not-found');assert.equal(f.state.creates,0);
});
test('reviewed restore and deletion also traverse the real Control apply route',async t=>{
 const f=await harness(t);f.state.status='Stopped';f.state.snapshots.push({name:'kept',created_at:'2026-11-17T12:00:00Z',stateful:false,config:{'user.secret':'private'},expanded_devices:{root:{type:'disk',path:'/',pool:'data'}}});
 for(const action of ['restore','delete']){const r=await f.request(f.url+'/action-preview',{method:'POST',body:{action,snapshotName:'kept'}});assert.equal(r.status,200);assert.equal((await f.request(f.url+'/action',{method:'POST',body:{...submit(r.body,'snapshot-'+action+'-request-1234'),confirmSnapshot:'kept'}})).status,202);assert.equal((await f.finished()).status,'succeeded');}
 assert.equal(f.state.restores,1);assert.equal(f.state.deletes,1);assert.equal(f.state.snapshots.length,0);assert.equal(f.state.status,'Stopped');
});

test('actual Dashboard and Control topology preserve configuration evidence and source coverage',async t=>{
 const f=await harness(t),url=f.url.split('/instances/')[0]+'/topology';const r=await f.request(url);assert.equal(r.status,200);assert.ok(r.body.nodes.some(n=>n.id==='inst:npm-proxy01'));assert.ok(r.body.edges.some(e=>e.type==='storage'&&e.kind==='observed'));assert.equal(r.body.sources.instances.status,'available');assert.ok(!JSON.stringify(r.body).includes('synthetic-private'));assert.equal(f.state.creates,0);assert.equal(f.state.restores,0);assert.equal(f.state.deletes,0);
});

test('actual Dashboard maintenance preview reads Control evidence without issuing maintenance actions',async t=>{
 const f=await harness(t),url=f.url.split('/instances/')[0]+'/topology/maintenance-preview?nodeId='+encodeURIComponent('pool:data');const r=await f.request(url);assert.equal(r.status,200);assert.equal(r.body.readOnly,true);assert.equal(r.body.target.id,'pool:data');assert.ok(r.body.workloads.some(w=>w.name==='npm-proxy01'));assert.equal(r.body.recovery.status,'unassessed');assert.ok(!JSON.stringify(r.body).includes('synthetic-private'));assert.equal(f.state.creates+f.state.restores+f.state.deletes,0);assert.deepEqual((await f.request('/api/workspace/operations')).body,[]);
});

test('actual Dashboard and Control create, edit and delete reviewed service declarations',async t=>{
 const f=await harness(t),base=f.url.split('/instances/')[0]+'/topology/services';let inventory=(await f.request(base)).body;
 const create={action:'create',label:'Application',url:'https://app.example.test',dependsOn:['inst:npm-proxy01'],revision:inventory.revision};let review=await f.request(base+'/preview',{method:'POST',body:create});assert.equal(review.status,200);assert.equal((await f.request(base+'/apply',{method:'POST',body:{reviewId:review.body.reviewId,requestId:'service-http-create-1234',confirmLabel:'Application'}})).status,202);assert.equal((await f.finished()).status,'succeeded');
 inventory=(await f.request(base)).body;assert.equal(inventory.services.length,1);const id=inventory.services[0].id;
 review=await f.request(base+'/preview',{method:'POST',body:{...create,action:'update',id,label:'Updated application',revision:inventory.revision}});assert.equal(review.status,200);await f.request(base+'/apply',{method:'POST',body:{reviewId:review.body.reviewId,requestId:'service-http-update-1234',confirmLabel:'Updated application'}});assert.equal((await f.finished()).status,'succeeded');
 inventory=(await f.request(base)).body;assert.equal(inventory.services[0].label,'Updated application');review=await f.request(base+'/preview',{method:'POST',body:{action:'delete',id,revision:inventory.revision}});assert.equal(review.status,200);await f.request(base+'/apply',{method:'POST',body:{reviewId:review.body.reviewId,requestId:'service-http-delete-1234',confirmLabel:'Updated application'}});assert.equal((await f.finished()).status,'succeeded');assert.equal((await f.request(base)).body.services.length,0);assert.equal(f.state.creates+f.state.restores+f.state.deletes,0);
});

test('actual Dashboard maintenance baseline persists checks and observes UUID replacement without infrastructure actions',async t=>{
 const f=await harness(t),base=f.url.split('/instances/')[0]+'/topology/maintenance-runs',body={nodeId:'inst:npm-proxy01',includeInferred:false,confirmName:'npm-proxy01',requestId:'real-baseline-record-1234',note:'Before maintenance',preparation:{window:true,recovery:false,access:true}};
 const created=await f.request(base,{method:'POST',body});assert.equal(created.status,201);const r=created.body;assert.equal(r.requestOutcome,'not-submitted');assert.ok(!JSON.stringify(r).includes('synthetic-private'));assert.equal(r.workloads[0].uuid,undefined);assert.equal((await f.request(base,{method:'POST',body})).body.id,r.id);
 const notes=await f.request(base+'/'+r.id+'/notes',{method:'PUT',body:{note:'Application tested',preparation:body.preparation,checks:{applications:true,console:true,owners:false},expectedUpdatedAt:r.notes.updatedAt}});assert.equal(notes.status,200);assert.equal(notes.body.notes.checks.applications,true);
 const first=await f.request(base+'/'+r.id+'/verify',{method:'POST',body:{expectedVerificationAt:null}});assert.equal(first.status,200);assert.equal(first.body.verification.summary,'expected-state-observed');f.state.uuid='replacement';const next=await f.request(base+'/'+r.id+'/verify',{method:'POST',body:{expectedVerificationAt:first.body.verification.checkedAt}});assert.equal(next.body.verification.rows[0].status,'unknown');assert.equal((await f.request(base+'/'+r.id)).body.verification.summary,'review-required');assert.equal(f.state.creates+f.state.restores+f.state.deletes,0);assert.deepEqual((await f.request('/api/workspace/operations')).body,[]);
});
