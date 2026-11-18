import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {configInput,configView,driftView,auditView,fileContent,fileTarget} from '../lib/gitops.js';

test('repository settings are bounded and the token stays write-only',()=>{
 assert.deepEqual(configInput({url:' https://git.test/o/r.git ',branch:'',path:'/servers/lab/',enabled:true,intervalMinutes:'15',autoApplyInstanceConfig:'yes',token:''}),{url:'https://git.test/o/r.git',branch:'main',path:'servers/lab',enabled:true,intervalMinutes:15,autoApplyInstanceConfig:false});
 for(const bad of [{url:'file:///etc'},{url:'javascript:x'},{branch:'a..b'},{path:'../x'},{path:'a/../b'},{intervalMinutes:0},{intervalMinutes:1.5},{intervalMinutes:2000}])assert.throws(()=>configInput(bad),{statusCode:400},JSON.stringify(bad));
 const view=configView({url:'https://git.test/r.git',tokenEnc:'SECRET',tokenConfigured:true,enabled:true,intervalMinutes:5,lastOk:false,lastError:'clone failed'});
 assert.equal(view.tokenConfigured,true);assert.ok(!JSON.stringify(view).includes('SECRET'));assert.equal(view.configured,true);
 assert.equal(configView(null).configured,false);
});

test('files are addressed by kind and a safe name, and gain a name line when missing',()=>{
 assert.deepEqual(fileTarget('profile','web-1'),{kind:'profile',name:'web-1'});
 for(const [k,n] of [['secret','x'],['instance','../x'],['instance','.hidden'],['instance','a/b'],['instance','x'.repeat(64)]])assert.throws(()=>fileTarget(k,n),{statusCode:400});
 assert.equal(fileContent('type: container\n','web'),'name: web\ntype: container\n');
 assert.equal(fileContent('name: web\ntype: container\n','web'),'name: web\ntype: container\n');
 assert.throws(()=>fileContent('  ','web'),{statusCode:400});assert.throws(()=>fileContent('x'.repeat(256*1024+1),'web'),{statusCode:400});
});

test('drift revisions change when the plan changes and audit keeps only GitOps rows',()=>{
 const item={id:'d1',serverId:'lab',kind:'update_instance_config',resourceName:'web',description:'Update web',diff:[{field:'cpu',oldValue:'1',newValue:'2'}],intent:{cpu:'2'},status:'pending'};
 const a=driftView(item),b=driftView({...item,intent:{cpu:'4'}});
 assert.notEqual(a.revision,b.revision);assert.equal(a.actionable,true);assert.equal(a.destructive,false);assert.deepEqual(a.diff,[{field:'cpu',current:'1',declared:'2'}]);
 assert.ok(!('intent' in a)&&!('spec' in a));
 assert.equal(driftView({...item,kind:'delete_instance'}).destructive,true);assert.equal(driftView({...item,status:'not-actionable'}).actionable,false);
 assert.deepEqual(auditView([{action:'gitops.file.update',username:'alice',timestamp:'t',outcome:'success',status:200,extra:'x'},{action:'instance.start',username:'bob'},{action:'instance.update.viaGitOps',username:'carol',outcome:'failure',status:500}]).map(r=>r.username),['alice','carol']);
});

const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,handler=()=>undefined){
 const dataDir=await mkdtemp(join(tmpdir(),'gitops-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 let role='admin';const calls=[];
 const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{
  if(path==='/api/me')return {username:'alice',role};calls.push({path,method:opts.method||'GET',body:opts.body?JSON.parse(opts.body):null});
  const r=await handler(path,opts);if(r!==undefined)return r;
  if(path==='/api/alerts')return {active:[]};if(path==='/api/servers')return [];return {ok:true};
 }};
 const app=createApp({...base,dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;
 await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 return {agent,calls,role:v=>{role=v;}};
}
const upstream=(status,error)=>Object.assign(new Error(`Upstream HTTP ${status}`),{status,upstreamMessage:error});

integration('settings save forwards only bounded fields and reads the stripped configuration back',async t=>{
 let stored={url:'',enabled:false};
 const x=await setup(t,(path,opts)=>{if(path==='/api/gitops/config/lab'){if(opts.method==='PUT')stored={...stored,...JSON.parse(opts.body),tokenConfigured:true};return {config:{...stored,token:undefined,tokenEnc:'SECRET'}};}});
 const r=(await x.agent.put('/api/workspace/gitops/servers/lab/config').send({url:'https://git.test/r.git',enabled:true,token:'glpat-TESTVALUE',intervalMinutes:5,evil:'x'}).expect(200)).body;
 assert.equal(r.url,'https://git.test/r.git');assert.equal(r.tokenConfigured,true);assert.ok(!JSON.stringify(r).includes('SECRET')&&!JSON.stringify(r).includes('glpat-TESTVALUE'));
 assert.deepEqual(x.calls.find(c=>c.method==='PUT').body,{url:'https://git.test/r.git',enabled:true,intervalMinutes:5,token:'glpat-TESTVALUE'});
 await x.agent.put('/api/workspace/gitops/servers/lab/config').send({url:'file:///etc/passwd'}).expect(400);
 x.role('operator');await x.agent.get('/api/workspace/gitops/servers/lab/config').expect(403);
});

integration('sync reports a failed fetch from the recorded run, not as a success',async t=>{
 const x=await setup(t,path=>{if(path==='/api/gitops/config/lab')return {config:{url:'https://git.test/r.git',enabled:true,lastRunAt:'2026-11-18T00:00:00Z',lastOk:false,lastError:'could not clone'}};if(path==='/api/gitops/drift')return {drift:[{id:'d-other-0001',serverId:'other',kind:'create_profile'}]};});
 const r=(await x.agent.post('/api/workspace/gitops/servers/lab/sync').send({}).expect(200)).body;
 assert.equal(r.config.lastOk,false);assert.equal(r.config.lastError,'could not clone');assert.deepEqual(r.drift,[]);
 assert.ok(x.calls.some(c=>c.path==='/api/gitops/config/lab/sync-now'&&c.method==='POST'));
});

integration('drift approval needs the reviewed revision, and a typed name to delete an instance',async t=>{
 let drift=[{id:'drift-update-01',serverId:'lab',kind:'update_instance_config',resourceName:'web',description:'Update web',diff:[],intent:{cpu:'2'}},
  {id:'drift-delete-01',serverId:'lab',kind:'delete_instance',resourceName:'old',instance:'old',description:'Delete old'},
  {id:'drift-parse-001',serverId:'lab',kind:'parse_error',resourceName:'bad.yaml',description:'bad',status:'not-actionable'}];
 const x=await setup(t,path=>{if(path==='/api/gitops/drift')return {drift};if(path.endsWith('/approve'))return {ok:true,name:'web'};});
 const list=(await x.agent.get('/api/workspace/gitops/drift').expect(200)).body,[update,del,parse]=list;
 const approves=()=>x.calls.filter(c=>c.path.endsWith('/approve')).length;
 await x.agent.post('/api/workspace/gitops/drift/drift-update-01/approve').send({expectedRevision:'stale'}).expect(409);
 drift=[{...drift[0],intent:{cpu:'8'}},drift[1],drift[2]];
 await x.agent.post('/api/workspace/gitops/drift/drift-update-01/approve').send({expectedRevision:update.revision}).expect(409);
 assert.equal(approves(),0);
 const fresh=(await x.agent.get('/api/workspace/gitops/drift').expect(200)).body[0];
 const ok=(await x.agent.post('/api/workspace/gitops/drift/drift-update-01/approve').send({expectedRevision:fresh.revision}).expect(200)).body;
 assert.equal(ok.message,'Applied: Update web');
 await x.agent.post('/api/workspace/gitops/drift/drift-delete-01/approve').send({expectedRevision:del.revision,confirmName:'nope'}).expect(400);
 await x.agent.post('/api/workspace/gitops/drift/drift-delete-01/approve').send({expectedRevision:del.revision,confirmName:'old'}).expect(200);
 await x.agent.post('/api/workspace/gitops/drift/drift-parse-001/approve').send({expectedRevision:parse.revision}).expect(409);
 await x.agent.post('/api/workspace/gitops/drift/missing-0001/approve').send({expectedRevision:'x'}).expect(404);
 assert.equal(approves(),2);
});

integration('file editor commits through Control and explains refused pushes and missing history',async t=>{
 const x=await setup(t,(path,opts)=>{
  if(path.startsWith('/api/gitops/config/lab/files'))return {files:[{kind:'instance',name:'web',path:'servers/lab/instances/web.yaml'},{kind:'secret',name:'x',path:'p'},{kind:'profile',name:'../x',path:'p'}]};
  if(path.startsWith('/api/gitops/config/lab/file?'))return opts.method==='DELETE'?{ok:true}:{path:'servers/lab/instances/web.yaml',content:'name: web\n',exists:true};
  if(path==='/api/gitops/config/lab/file'){const b=JSON.parse(opts.body);if(b.name==='locked')throw upstream(401,'push was rejected — this repo requires an access token with write permission; add one in the GitOps repo config');return {ok:true,path:`servers/lab/instances/${b.name}.yaml`};}
  if(path==='/api/gitops/config/lab/file/revert')throw upstream(409,'this file has no previous version to revert to');
 });
 assert.deepEqual((await x.agent.get('/api/workspace/gitops/servers/lab/files').expect(200)).body,[{kind:'instance',name:'web',path:'servers/lab/instances/web.yaml'}]);
 assert.equal((await x.agent.get('/api/workspace/gitops/servers/lab/file?kind=instance&name=web').expect(200)).body.content,'name: web\n');
 await x.agent.put('/api/workspace/gitops/servers/lab/file').send({kind:'instance',name:'db',content:'type: container\n'}).expect(200);
 assert.equal(x.calls.find(c=>c.method==='PUT').body.content,'name: db\ntype: container\n');
 const refused=(await x.agent.put('/api/workspace/gitops/servers/lab/file').send({kind:'instance',name:'locked',content:'type: container\n'}).expect(502)).body;
 assert.match(refused.error,/write permission/);
 assert.match((await x.agent.post('/api/workspace/gitops/servers/lab/file/revert').send({kind:'instance',name:'web'}).expect(409)).body.error,/no previous version/);
 await x.agent.delete('/api/workspace/gitops/servers/lab/file?kind=instance&name=web').send({confirmName:'wrong'}).expect(400);
 await x.agent.delete('/api/workspace/gitops/servers/lab/file?kind=instance&name=web').send({confirmName:'web'}).expect(200);
 assert.ok(x.calls.some(c=>c.method==='DELETE'&&c.path==='/api/gitops/config/lab/file?kind=instance&name=web'));
 const big=(await x.agent.put('/api/workspace/gitops/servers/lab/file').send({kind:'instance',name:'big',content:'x'.repeat(100*1024)}).expect(200)).body;assert.equal(big.ok,true);
});

integration('the audit tab asks Control for this connection only and keeps GitOps rows',async t=>{
 const x=await setup(t,path=>{if(path.startsWith('/api/operations/audit'))return [{action:'gitops.file.update',username:'alice',resource:'web',outcome:'success',status:200,timestamp:'2026-11-18T00:00:00Z'},{action:'instance.start',username:'bob'}];});
 const rows=(await x.agent.get('/api/workspace/gitops/servers/lab/audit').expect(200)).body;
 assert.deepEqual(rows.map(r=>r.action),['gitops.file.update']);assert.ok(x.calls.some(c=>c.path==='/api/operations/audit?limit=200&serverId=lab'));
});
