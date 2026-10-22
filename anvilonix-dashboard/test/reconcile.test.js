import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,handler,clock=Date.now,seed={}){const dataDir=await mkdtemp(join(tmpdir(),'native-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));for(const[file,rows]of Object.entries(seed))await writeFile(join(dataDir,file),JSON.stringify(rows));let role='admin';const calls=[];const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{if(path==='/api/me')return {username:'alice',role};calls.push({path,opts});if(handler){const r=await handler(path,opts);if(r!==undefined)return r;}if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)}];if(path==='/api/alerts')return {active:[]};return [];}};const app=createApp({...base,dataDir},{clientFactory:()=>control,clock}),agent=request.agent(app);await app.locals.native.ready;await agent.post('/api/auth/login').send({username:'alice',password:'private'}).expect(200);return {agent,app,calls,dataDir,role:v=>{role=v;}};}
async function finished(agent){for(let n=0;n<100;n++){const r=await agent.get('/api/workspace/operations').expect(200);if(r.body[0]&&!['running','queued'].includes(r.body[0].status))return r.body[0];await new Promise(r=>setTimeout(r,10));}assert.fail('Operation did not finish');}

const conn={apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)};
const job=(id,kind,intent,over={})=>({id,requestId:'req-'+id+'-xxxxxxxxxx',digest:'d',kind,serverId:'lab',instanceName:'web',username:'alice',status:'needs-attention',deployedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),message:'Application restarted. Check the target before retrying; work was not replayed.',connection:conn,intent,...over});
function world({instances=[],pools={},networks={},uuids={},calls=[]}={}){return async(p,o={})=>{
  calls.push(`${o.method||'GET'} ${p}`);
  if(p==='/api/servers/lab/instances')return instances.map(([name,status])=>({name,status}));
  let m=p.match(/^\/api\/servers\/lab\/instances\/([^/]+)$/);if(m)return {name:m[1],config:{'volatile.uuid':uuids[m[1]]}};
  m=p.match(/^\/api\/servers\/lab\/(storage-pools|networks)\/([^/]+)$/);if(m){const row=(m[1]==='networks'?networks:pools)[m[2]];if(!row)throw Object.assign(new Error('nf'),{status:404});return row;}
};}
async function ops(agent){return (await agent.get('/api/workspace/operations').expect(200)).body;}
async function settle(agent){await agent.get('/api/dashboard').expect(200);for(let n=0;n<40;n++){await new Promise(r=>setTimeout(r,15));}}
integration('a visible effect resolves the job once, and nothing is replayed',async t=>{
  const calls=[],{agent}=await setup(t,world({calls,instances:[['web-old','Stopped']],uuids:{'web-old':'u1'}}),Date.now,{'operations.json':[job('a','rename-instance',{newName:'web-old',expectedUuid:'u1'})]});
  await settle(agent);const [j]=await ops(agent);assert.equal(j.status,'succeeded');assert.equal(j.reconciled,true);assert.match(j.message,/named web-old.*not replayed/);
  assert.deepEqual(calls.filter(c=>!c.startsWith('GET ')),[]);await settle(agent);
  assert.equal(calls.filter(c=>c==='GET /api/servers/lab/instances/web-old').length,1);
});
integration('an effect that is not seen is only noted, never marked failed or succeeded',async t=>{
  const {agent}=await setup(t,world({instances:[['web','Stopped']],uuids:{web:'u1'}}),Date.now,{'operations.json':[job('a','rename-instance',{newName:'web-old',expectedUuid:'u1'})]});
  await settle(agent);const [j]=await ops(agent);assert.equal(j.status,'needs-attention');assert.equal(j.observation,'no-effect-seen');assert.match(j.message,/still has its original name.*may not have been applied/);
});
integration('jobs that cannot be checked safely are left alone',async t=>{
  const old=new Date(Date.now()-8*86400000).toISOString(),calls=[];
  const {agent}=await setup(t,world({calls,instances:[['web-old','Stopped']],uuids:{'web-old':'other'}}),Date.now,{'operations.json':[
    job('replaced','rename-instance',{newName:'web-old',expectedUuid:'u1'}),
    job('nointent','rename-instance',undefined,{intent:undefined}),job('deploy','deploy',{x:1}),
    job('old','rename-instance',{newName:'web-old',expectedUuid:'other'},{finishedAt:old,deployedAt:old}),
    job('moved','rename-instance',{newName:'web-old',expectedUuid:'other'},{connection:{apiUrl:'https://elsewhere:8443',fingerprint:'b'.repeat(64)}}),
    job('failed','rename-instance',{newName:'web-old',expectedUuid:'other'},{status:'failed'}),
  ]});
  await settle(agent);const rows=await ops(agent);assert.deepEqual(rows.map(r=>r.status).sort(),['failed','needs-attention','needs-attention','needs-attention','needs-attention','needs-attention']);assert.ok(rows.every(r=>!r.reconciled&&!r.observation));
});
integration('deleted instances, power changes, pools and networks are each checked against the right fact',async t=>{
  const {agent}=await setup(t,world({instances:[['web','Stopped'],['db','Running']],uuids:{db:'u-db'},pools:{fast:{status:'Created',config:{size:'60GiB'}},made:{status:'Created',config:{}}},networks:{br1:{status:'Created',type:'bridge'},keep:{status:'Created',type:'bridge'}}}),Date.now,{'operations.json':[
    job('del','delete-instance',{expectedUuid:'u-gone'},{instanceName:'gone'}),job('delkept','delete-instance',{expectedUuid:'u-db'},{instanceName:'db'}),
    job('stop','stop',{action:'stop'}),job('start','start',{action:'start'}),job('restart','restart',{action:'restart'}),
    job('mk','create-pool',{name:'made'}),job('mkno','create-pool',{name:'nopool'}),job('grow','grow-pool',{name:'fast',size:'60GiB',currentSize:'30GiB'}),
    job('rmpool','delete-pool',{name:'fast'}),job('br','create-bridge',{name:'br1'}),job('rmnet','delete-network',{name:'keep'}),
  ]});
  await settle(agent);const by=Object.fromEntries((await ops(agent)).map(r=>[r.id,r.status+(r.observation?'*':'')]));
  assert.deepEqual(by,{del:'succeeded',delkept:'needs-attention*',stop:'succeeded',start:'needs-attention*',restart:'needs-attention',mk:'succeeded',mkno:'needs-attention*',grow:'succeeded',rmpool:'needs-attention*',br:'succeeded',rmnet:'needs-attention*'});
});
integration('read-only roles never trigger reconciliation',async t=>{
  const calls=[],x=await setup(t,world({calls,instances:[['web-old','Stopped']],uuids:{'web-old':'u1'}}),Date.now,{'operations.json':[job('a','rename-instance',{newName:'web-old',expectedUuid:'u1'})]});
  x.role('viewer');await x.agent.get('/api/dashboard').expect(200);await new Promise(r=>setTimeout(r,100));assert.equal(calls.some(c=>c.includes('/instances/web-old')),false);
});
