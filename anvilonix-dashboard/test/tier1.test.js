import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {updatesView} from '../lib/updates.js';
const SID='01d55581-84db-4916-91e2-ffc21905c80c';
const rawUpdates={latestIncusVersion:{version:'6.9',checkedAt:'2026-10-26T00:00:00Z',secret:'x'},daemon:{[SID]:{checkedAt:'t',version:'6.8',members:{'incus-lab02':'6.8','bad name':'6.8'},outdated:true,mismatched:false,extra:'x'}},images:{[SID]:{web:{checkedAt:'t',currentSerial:'a',latestSerial:'b',outdated:true,path:'/x'}}},guestUpdates:{[SID]:{web:{checkedAt:'t',pending:4,available:true,os:'apt',output:'secret'},db:{checkedAt:'t',pending:null,available:false,os:''}}}};
test('the update projection keeps only known fields and drops invalid names',()=>{
  const v=updatesView(rawUpdates),text=JSON.stringify(v);
  assert.deepEqual(v.latest,{version:'6.9',checkedAt:'2026-10-26T00:00:00Z'});assert.deepEqual(v.daemon[SID].members,[{name:'incus-lab02',version:'6.8'}]);
  assert.deepEqual(v.guests[SID].web,{checkedAt:'t',pending:4,available:true,os:'apt'});assert.equal(v.guests[SID].db.pending,null);
  assert.ok(!text.includes('secret')&&!text.includes('/x')&&!text.includes('extra'));assert.deepEqual(updatesView(null),{latest:null,daemon:{},images:{},guests:{}});
});
async function setup(t,{role='admin'}={}){
  const dataDir=await mkdtemp(join(tmpdir(),'tier1-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  let current=role,password='old-password-long';const calls=[];let ackStatus=200;
  const control={login:async()=>({username:'alice',role:current}),request:async(p,o={})=>{
    if(p==='/api/me')return {username:'alice',role:current};calls.push({p,m:o.method||'GET',b:o.body});
    if(p==='/api/updates'||p==='/api/updates/rescan')return rawUpdates;
    if(p.startsWith('/api/alerts/')&&p.endsWith('/ack')){if(ackStatus===404)throw Object.assign(new Error('x'),{status:404});return {ok:true};}
    if(p.endsWith('/check-updates')){if(p.includes('/stopped/'))throw Object.assign(new Error('x'),{status:400,upstreamMessage:'instance is not running'});return {checkedAt:'now',pending:2,available:true,os:'apt',raw:'secret'};}
    if(p==='/api/me/password'){const b=JSON.parse(o.body);if(b.currentPassword!==password)throw Object.assign(new Error('x'),{status:400,upstreamMessage:'current password incorrect'});password=b.newPassword;return {ok:true};}
    if(p==='/api/servers')return [{id:SID,name:'Lab'}];if(p==='/api/alerts')return {active:[]};return [];}};
  const app=createApp({sessionSecret:'t'.repeat(48),controlUrl:'https://control.test',dataDir,apps:{}},{clientFactory:()=>control});
  await app.locals.native.ready;const agent=request.agent(app);await agent.post('/api/auth/login').send({username:'alice',password:'x'}).expect(200);
  return {agent,calls,dataDir,password:()=>password,ack:s=>ackStatus=s,role:v=>current=v};
}
integration('acknowledging forwards the exact alert key once, encoded, and maps a vanished alert',async t=>{
  const x=await setup(t),key=`${SID}:member-storage-pressure:incus-lab02/local`;
  for(const bad of [undefined,'','x'.repeat(301),'a\nb'])await x.agent.post('/api/workspace/alerts/ack').send({key:bad}).expect(400);
  await x.agent.post('/api/workspace/alerts/ack').send({key}).expect(200);
  assert.deepEqual(x.calls.filter(c=>c.p.includes('/ack')).map(c=>[c.m,c.p]),[['POST',`/api/alerts/${encodeURIComponent(key)}/ack`]]);
  x.ack(404);assert.match((await x.agent.post('/api/workspace/alerts/ack').send({key}).expect(404)).body.error,/no longer active/);
});
integration('updates appear in the administrator snapshot only, and rescan and guest checks are projected',async t=>{
  const a=await setup(t),d=(await a.agent.get('/api/dashboard').expect(200)).body;
  assert.equal(d.updates.status,'connected');assert.equal(d.updates.data.latest.version,'6.9');assert.ok(!JSON.stringify(d.updates).includes('secret'));
  const r=await a.agent.post('/api/workspace/updates/rescan').send({}).expect(200);assert.equal(r.body.daemon[SID].outdated,true);
  const g=await a.agent.post(`/api/workspace/servers/${SID}/instances/web/check-updates`).send({}).expect(200);assert.deepEqual(g.body,{checkedAt:'now',pending:2,available:true,os:'apt'});
  assert.match((await a.agent.post(`/api/workspace/servers/${SID}/instances/stopped/check-updates`).send({}).expect(400)).body.error,/not running/);
  const v=await setup(t,{role:'viewer'}),vd=(await v.agent.get('/api/dashboard').expect(200)).body;assert.equal(vd.updates,undefined);assert.equal(v.calls.some(c=>c.p==='/api/updates'),false);
});
integration('every role can change its own password, with strength rules, a failure limit and nothing stored',async t=>{
  const x=await setup(t,{role:'viewer'}),put=b=>x.agent.put('/api/auth/password').send(b);
  for(const bad of [{newPassword:'new-password-long'},{currentPassword:'old-password-long',newPassword:'short'},{currentPassword:'old-password-long',newPassword:'x'.repeat(129)},{currentPassword:'old-password-long',newPassword:'line\nbreak-password'},{currentPassword:'old-password-long',newPassword:'old-password-long'}])await put(bad).expect(400);
  assert.equal(x.calls.some(c=>c.p==='/api/me/password'),false);
  await put({currentPassword:'old-password-long',newPassword:'new-password-long'}).expect(200);assert.equal(x.password(),'new-password-long');
  for(let n=0;n<5;n++)assert.equal((await put({currentPassword:'wrong-password!!',newPassword:'another-password-x'}).expect(400)).body.error,'Current password is incorrect');
  await put({currentPassword:'new-password-long',newPassword:'another-password-x'}).expect(429);assert.equal(x.password(),'new-password-long');
  const stored=(await Promise.all((await readdir(x.dataDir)).map(f=>readFile(join(x.dataDir,f),'latin1')))).join('');assert.ok(!stored.includes('new-password-long')&&!stored.includes('old-password-long'));
  assert.equal((await x.agent.get('/api/auth/me').expect(200)).body.role,'viewer');
});
