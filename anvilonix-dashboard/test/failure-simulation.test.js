import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {failureOptions,failureView,readinessView} from '../lib/failureSimulation.js';
import {failureUI} from '../public/workspace/failure-ui.js';
import {renderReadiness} from '../public/workspace/insights-ui.js';

const GiB=1024**3;
const summary={displaced:2,stopped:0,relocatable:1,noCapacity:0,needsRestore:1,pinned:0,unknown:0,services:{affected:2,down:1,recoverable:1,unknown:0}};
const simulation=(extra={})=>({schemaVersion:1,readOnly:true,generatedAt:'2026-11-17T12:00:00Z',snapshotAt:'2026-11-17T12:00:00Z',server:{id:'lab',name:'Lab'},member:'one',standalone:false,
 reservePercent:10,includeInferred:false,complete:true,incompleteSources:[],unknownPlacement:[],survivors:['two'],quorum:{status:'kept',databaseMembers:3,surviving:2},summary,
 workloads:[{name:'db',status:'Running',running:true,outcome:'needs-restore',reason:'Root disk is local.',pool:'local',demandBytes:2*GiB,unbounded:false,placement:null,recovery:{latestBackupAt:'2026-11-17T01:00:00Z',lastRunStatus:'success',remoteStatus:'success',ambiguous:false,archive:'/PRIVATE'}},
  {name:'<web>',status:'Running',running:true,outcome:'relocatable',reason:'Shared.',pool:'ceph',demandBytes:GiB,unbounded:true,placement:'two',secret:'PRIVATE'}],
 survivorLoad:[{name:'two',known:true,memoryTotal:16*GiB,memoryFreeBefore:6*GiB,memoryFreeAfter:5*GiB,placed:['<web>'],vcpuRatioAfter:5,vcpuWarning:true}],
 services:[{id:'app',label:'App',outcome:'needs-restore',evidence:'declared',via:['db','<web>']}],recovery:{status:'available',checkedAt:'2026-11-17T12:00:00Z'},uncertainties:['This is a model, not a test.'],...extra});
const readiness=(extra={})=>({schemaVersion:1,readOnly:true,generatedAt:'2026-11-17T12:00:00Z',snapshotAt:'2026-11-17T12:00:00Z',standalone:false,complete:true,reservePercent:10,
 members:[{member:'one',quorum:'kept',complete:true,summary},{member:'two',quorum:'kept',complete:true,summary:{...summary,needsRestore:0,services:{...summary.services,down:0}}}],worst:'one',...extra});

test('failure options validate the host, reserve and inference flag',()=>{
 assert.deepEqual(failureOptions({member:'one'}),{member:'one',reservePercent:'10',includeInferred:'false'});
 for(const q of [{},{member:['one']},{member:'one\n'},{member:'one',reservePercent:'51'},{member:'one',reservePercent:'x'},{member:'one',includeInferred:'yes'}])assert.throws(()=>failureOptions(q),{statusCode:400});
});

test('the simulation view keeps only known fields and degrades unknown outcomes',()=>{
 const view=failureView(simulation({workloads:[...simulation().workloads,{name:'odd',outcome:'teleported'}]}));
 assert.ok(!JSON.stringify(view).includes('PRIVATE'));
 assert.equal(view.workloads.find(w=>w.name==='odd').outcome,'unknown');
 assert.equal(view.workloads[0].recovery.latestBackupAt,'2026-11-17T01:00:00.000Z');
 assert.throws(()=>failureView({...simulation(),readOnly:false}),{statusCode:502});
 assert.throws(()=>failureView(simulation({workloads:Array(301).fill({name:'x'})})),{statusCode:502});
 const r=readinessView(readiness({worst:'not-a-member'}));
 assert.equal(r.worst,null);
});

test('the readiness card names the worst host and its impact',()=>{
 const html=renderReadiness({...readinessView(readiness()),serverId:'lab'});
 assert.match(html,/worst case is <strong>one<\/strong>: 1 workload\(s\) cannot simply restart elsewhere/);
 assert.match(html,/pill bad/);assert.match(html,/1 of 2 dependent service\(s\) down/);
 assert.match(renderReadiness(readinessView(readiness({standalone:true}))),/Standalone server/);
 assert.match(renderReadiness(readinessView(readiness({members:[],worst:null}))),/no online hosts/);
});

test('the inspector panel loads a simulation for host nodes only and escapes names',async()=>{
 const requests=[];let rendered=0;
 const ui=failureUI({api:async(path)=>{requests.push(path);return failureView(simulation());},changed:()=>{rendered++;}});
 ui.setContext({serverId:'lab',node:{id:'inst:db',type:'instance',label:'db'},includeInferred:false,graph:{}});
 assert.equal(ui.render(),'');
 ui.setContext({serverId:'lab',node:{id:'host:one',type:'host',label:'one'},includeInferred:false,graph:{}});
 let click;const root={querySelector:sel=>sel==='[data-failure-load]'?{addEventListener:(_e,fn)=>{click=fn;}}:null};
 ui.bind(root);await click();
 assert.match(requests[0],/^\/api\/workspace\/servers\/lab\/topology\/failure-simulation\?member=one&reservePercent=10&includeInferred=false$/);
 const html=ui.render();
 assert.ok(rendered>=2);
 assert.match(html,/Needs restore/);assert.match(html,/Fits on <strong>two<\/strong>/);assert.match(html,/CPU overcommit/);
 assert.ok(html.includes('&lt;web&gt;'));assert.ok(!html.includes('<web>'));
 assert.match(html,/Restore success is not verified/);
});

test('the inspector panel reports a simulation for another host as an error',async()=>{
 const ui=failureUI({api:async()=>failureView(simulation({member:'two'})),changed:()=>{}});
 ui.setContext({serverId:'lab',node:{id:'host:one',type:'host',label:'one'},includeInferred:false,graph:{}});
 let click;ui.bind({querySelector:sel=>sel==='[data-failure-load]'?{addEventListener:(_e,fn)=>{click=fn;}}:null});await click();
 assert.match(ui.render(),/role="alert"/);
});

const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,handler){
 const dataDir=await mkdtemp(join(tmpdir(),'failure-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));let role='admin';const calls=[];
 const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{if(path==='/api/me')return {username:'alice',role};calls.push({path,opts});const r=await handler(path,opts);if(r!==undefined)return r;if(path==='/api/servers')return [];if(path==='/api/alerts')return {active:[]};return [];}};
 const app=createApp({...base,dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;
 await agent.post('/api/auth/login').send({username:'alice',password:'private'}).expect(200);return {agent,app,calls,role:v=>{role=v;}};
}
const upstreamError=(status,upstreamMessage)=>Object.assign(new Error('Upstream HTTP '+status),{status,upstreamMessage});

integration('failure routes validate input, require an administrator and only read from Control',async t=>{
 const {agent,app,calls,role}=await setup(t,path=>{if(path.includes('/failure-simulation'))return simulation();if(path.includes('/failure-readiness'))return readiness();});
 const url='/api/workspace/servers/lab/topology/failure-simulation';
 await request(app).get(url+'?member=one').expect(401);
 for(const q of ['','?member=one&reservePercent=99','?member=one&includeInferred=maybe'])await agent.get(url+q).expect(400);
 assert.equal(calls.filter(c=>c.path.includes('failure')).length,0);
 const r=await agent.get(url+'?member=one&reservePercent=20').expect(200);
 assert.equal(r.headers['cache-control'],'no-store');assert.equal(r.body.member,'one');assert.ok(!JSON.stringify(r.body).includes('PRIVATE'));
 assert.equal(calls.find(c=>c.path.includes('failure-simulation')).path,'/api/servers/lab/topology/failure-simulation?member=one&reservePercent=20&includeInferred=false');
 assert.equal((await agent.get('/api/workspace/servers/lab/topology/failure-readiness').expect(200)).body.worst,'one');
 assert.ok(calls.every(c=>!c.opts.method));
 role('viewer');await agent.get(url+'?member=one').expect(403);
});

integration('failure routes relay Control refusals and explain an outdated Control',async t=>{
 let error;const {agent}=await setup(t,path=>{if(path.includes('failure'))throw error;});
 const url='/api/workspace/servers/lab/topology/failure-simulation?member=one';
 error=upstreamError(404,'Host is not a cluster member. Refresh and select it again.');
 assert.match((await agent.get(url).expect(404)).body.error,/not a cluster member/);
 error=upstreamError(404);
 assert.match((await agent.get(url).expect(409)).body.error,/Update Incus Control/);
 error=upstreamError(503,'Cluster mode is unknown');
 await agent.get(url).expect(503);
});
