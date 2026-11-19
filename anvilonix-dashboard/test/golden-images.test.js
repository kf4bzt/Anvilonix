import {integration} from './_integration.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {validateTemplate,buildDeploySpec} from '../lib/modules/deploy/templateSchema.js';

const UUID='11111111-2222-3333-4444-555555555555',FP='f'.repeat(64);
const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,{aliasTaken=false,windows=false,publishFails=false}={}){
 const dataDir=await mkdtemp(join(tmpdir(),'golden-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 let role='admin';const calls=[];const images=[{alias:'web-image',fingerprint:FP,type:'container',description:'Web',source:'web',sourceUuid:UUID,publishedBy:'alice',prepared:true,size:1024,uploadedAt:'2026-11-19T10:00:00Z',secret:'PRIVATE'}];
 const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{
  if(path==='/api/me')return {username:'alice',role};calls.push({path,method:opts.method||'GET',body:opts.body?JSON.parse(opts.body):undefined,timeoutMs:opts.timeoutMs});
  if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)},{id:'other',name:'Other',apiUrl:'https://10.0.0.2:8443',fingerprint:'b'.repeat(64)}];
  if(path==='/api/servers/lab/instances/web/publish-image/preview')return {instance:{name:'web',uuid:UUID,type:'container',status:'Running',location:'lab02',os:'Debian',release:'bookworm'},alias:JSON.parse(opts.body).alias,aliasTaken,rootSize:'20GiB',windows,settings:{type:'container',profiles:['default'],cpu:2,memory:'2GiB',network:'incusbr0',ports:[{host:8080,container:80}]}};
  if(path==='/api/servers/lab/instances/web/publish-image'){if(publishFails)throw Object.assign(new Error('Upstream'),{status:409,upstreamMessage:'An image named web-image already exists. Choose another name.'});return {alias:'web-image',fingerprint:FP,prepared:true,report:['Took snapshot.','Cleared the machine ID; each copy creates its own on first boot.'],leftovers:[]};}
  if(path==='/api/servers/lab/images/published')return images;
  if(path===`/api/servers/lab/images/${FP}`&&opts.method==='DELETE'){images.length=0;return {ok:true};}
  if(path==='/api/servers/lab/instances')return [];
  if(path==='/api/alerts')return {active:[]};return [];
 }};
 const app=createApp({...base,dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;
 await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 return {agent,calls,role:v=>{role=v;}};
}
async function settled(agent){for(let n=0;n<200;n++){const [j]=(await agent.get('/api/workspace/operations').expect(200)).body;if(j&&!['queued','running'].includes(j.status))return j;await new Promise(r=>setTimeout(r,10));}throw new Error('operation did not finish');}
const P='/api/workspace/servers/lab/instances/web/publish-image';

integration('an administrator reviews, confirms and publishes an image and saves a template that deploys only to its connection',async t=>{
 const x=await setup(t);
 await x.agent.post(P+'/preview').send({alias:'Bad Name'}).expect(400);
 const r=(await x.agent.post(P+'/preview').send({alias:'web-image'}).expect(200)).body;
 assert.equal(r.instance.name,'web');assert.equal(r.aliasTaken,false);assert.equal(r.templateId,'web-image');assert.equal(r.rootSize,'20GiB');assert.equal(r.instance.uuid,undefined,'the UUID stays server-side');
 await x.agent.post(P).send({reviewId:r.reviewId,confirmName:'nope',requestId:'publish-request-0001'}).expect(400);
 await x.agent.post(P).send({reviewId:r.reviewId,confirmName:'web',requestId:'publish-request-0001',template:{id:'Bad',name:'x'}}).expect(400);
 await x.agent.post(P).send({reviewId:r.reviewId,confirmName:'web',requestId:'publish-request-0001',description:'Web server',template:{id:'web-copy',name:'Web copy'}}).expect(202);
 const job=await settled(x.agent);assert.equal(job.status,'succeeded',job.message);assert.equal(job.kind,'publish-image');
 assert.match(job.message,/^Published image web-image\. Saved the template Web copy\. Took snapshot\. Cleared the machine ID/);
 const sent=x.calls.find(c=>c.path==='/api/servers/lab/instances/web/publish-image');
 assert.deepEqual(sent.body,{alias:'web-image',uuid:UUID,description:'Web server',prepare:true});assert.equal(sent.timeoutMs,3600000);
 const tpl=(await x.agent.get('/api/workspace/templates').expect(200)).body.find(t=>t.id==='web-copy');
 assert.equal(tpl.imageSource,'local');assert.equal(tpl.sourceServerId,'lab');assert.equal(tpl.sourceInstance,'web');assert.equal(tpl.image,'web-image');assert.equal(tpl.cpu,2);assert.equal(tpl.memory,'2GiB');assert.equal(tpl.disk,'20GiB');assert.deepEqual(tpl.ports,[{host:8080,container:80}]);
 const exported=(await x.agent.get('/api/workspace/templates/web-copy/export').expect(200)).body;assert.equal(exported.origin.fingerprint,FP);assert.ok(exported.origin.publishedAt);
 // Deploy: only on the origin connection, with a local image source.
 await x.agent.post('/api/workspace/deploy/preview').send({templateId:'web-copy',serverId:'other',instanceName:'web2'}).expect(409);
 const spec=(await x.agent.post('/api/workspace/deploy/preview').send({templateId:'web-copy',serverId:'lab',instanceName:'web2'}).expect(200)).body.spec;
 assert.equal(spec.image,'web-image');assert.equal(spec.imageSource,'local');
 await x.agent.post('/api/workspace/deploy').send({templateId:'web-copy',serverId:'other',instanceName:'web2',confirmName:'web2',requestId:'deploy-request-00001'}).expect(409);
 // The review cannot be replayed with another request ID.
 await x.agent.post(P).send({reviewId:r.reviewId,confirmName:'web',requestId:'publish-request-0002'}).expect(409);
});

integration('a taken name or a Windows guest with preparation is refused, and Control\'s reason is shown on failure',async t=>{
 const taken=await setup(t,{aliasTaken:true});const r=(await taken.agent.post(P+'/preview').send({alias:'web-image'}).expect(200)).body;assert.equal(r.aliasTaken,true);
 await taken.agent.post(P).send({reviewId:r.reviewId,confirmName:'web',requestId:'publish-request-0003'}).expect(409);
 const win=await setup(t,{windows:true});const w=(await win.agent.post(P+'/preview').send({alias:'web-image'}).expect(200)).body;
 await win.agent.post(P).send({reviewId:w.reviewId,confirmName:'web',requestId:'publish-request-0004'}).expect(400);
 await win.agent.post(P).send({reviewId:w.reviewId,confirmName:'web',requestId:'publish-request-0004',prepare:false}).expect(202);
 const failing=await setup(t,{publishFails:true});const f=(await failing.agent.post(P+'/preview').send({alias:'web-image'}).expect(200)).body;
 await failing.agent.post(P).send({reviewId:f.reviewId,confirmName:'web',requestId:'publish-request-0005',template:{id:'web-copy',name:'Web copy'}}).expect(202);
 const job=await settled(failing.agent);assert.equal(job.status,'needs-attention');assert.match(job.message,/already exists/);
 assert.ok(!(await failing.agent.get('/api/workspace/templates').expect(200)).body.some(t=>t.id==='web-copy'),'no template without an image');
});

integration('published images list their templates and are deleted only with the exact name, administrators only',async t=>{
 const x=await setup(t);
 const rows=(await x.agent.get('/api/workspace/servers/lab/images/published').expect(200)).body;
 assert.equal(rows.length,1);assert.equal(rows[0].alias,'web-image');assert.deepEqual(rows[0].templates,[]);assert.ok(!JSON.stringify(rows).includes('PRIVATE'));
 await x.agent.delete(`/api/workspace/servers/lab/images/published/${FP}`).send({confirmName:'web'}).expect(400);
 await x.agent.delete(`/api/workspace/servers/lab/images/published/${'0'.repeat(64)}`).send({confirmName:'web-image'}).expect(404);
 await x.agent.delete(`/api/workspace/servers/lab/images/published/${FP}`).send({confirmName:'web-image'}).expect(200);
 assert.ok(x.calls.some(c=>c.path===`/api/servers/lab/images/${FP}`&&c.method==='DELETE'));
 const [event]=(await x.agent.get('/api/workspace/operations').expect(200)).body;assert.equal(event.kind,'delete-image');
 x.role('viewer');await x.agent.get('/api/workspace/servers/lab/images/published').expect(403);await x.agent.post(P+'/preview').send({alias:'x'}).expect(403);
});

test('template schema: a local image needs an origin and a local name; remote templates cannot carry one',()=>{
 const t={id:'web-copy',name:'Web copy',description:'d',category:'Golden images',difficulty:'beginner',spec:{image:'web-image',imageSource:'local'},origin:{serverId:'lab',instance:'web'}};
 assert.equal(validateTemplate(t).spec.imageSource,'local');
 assert.throws(()=>validateTemplate({...t,origin:undefined}),/origin must be an object/);
 assert.throws(()=>validateTemplate({...t,spec:{image:'images:debian/12',imageSource:'local'}}),/Invalid local image name/);
 assert.throws(()=>validateTemplate({...t,spec:{image:'debian/12'}}),/origin is only used with a local image/);
 assert.throws(()=>validateTemplate({...t,spec:{image:'web-image',imageSource:'remote'}}),/imageSource must be local/);
 assert.equal(buildDeploySpec(t,'web2').imageSource,'local');
 assert.equal(buildDeploySpec({...t,spec:{image:'debian/12'},origin:undefined},'web2').imageSource,undefined);
});
