import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {readFileSync} from 'node:fs';
import {createApp} from '../app.js';

const config={sessionSecret:'s'.repeat(48),controlUrl:'https://control.test',apps:{}};
const upstreamError=(status,upstreamMessage)=>Object.assign(new Error(`Upstream HTTP ${status}`),{status,upstreamMessage});
function control({required=true,create}={}){
  const calls=[];
  return {calls,login:async(username)=>({username,role:'admin'}),request:async(path,options={})=>{
    calls.push({path,options});
    if(path==='/api/setup/status'){if(required instanceof Error)throw required;return {required};}
    if(path==='/api/setup/admin')return create(JSON.parse(options.body));
    if(path==='/api/me')return {username:'owner',role:'admin'};
    throw upstreamError(404);
  }};
}

integration('setup status reflects Control and treats an older Control as already set up',async()=>{
  assert.deepEqual((await request(createApp(config,{clientFactory:()=>control()})).get('/api/auth/setup').expect(200)).body,{required:true});
  assert.deepEqual((await request(createApp(config,{clientFactory:()=>control({required:false})})).get('/api/auth/setup').expect(200)).body,{required:false});
  assert.deepEqual((await request(createApp(config,{clientFactory:()=>control({required:upstreamError(404)})})).get('/api/auth/setup').expect(200)).body,{required:false});
  await request(createApp(config,{clientFactory:()=>control({required:upstreamError(500)})})).get('/api/auth/setup').expect(502);
});

integration('setup forwards only the token and credentials, then the new administrator can sign in',async()=>{
  const upstream=control({create:body=>({username:body.username,role:'admin',passwordHash:'never-returned'})});
  const agent=request.agent(createApp(config,{clientFactory:()=>upstream}));
  const created=await agent.post('/api/auth/setup').send({token:'t'.repeat(32),username:'owner',password:'correct horse battery',extra:'ignored'}).expect(201);
  assert.deepEqual(created.body,{username:'owner',role:'admin'});
  assert.deepEqual(JSON.parse(upstream.calls.find(c=>c.path==='/api/setup/admin').options.body),{token:'t'.repeat(32),username:'owner',password:'correct horse battery'});
  await agent.post('/api/auth/login').send({username:'owner',password:'correct horse battery'}).expect(200);
});

integration('setup relays Control refusals and rejects malformed input before calling Control',async()=>{
  const refused=control({create:()=>{throw upstreamError(409,'Setup is already complete. Sign in instead.');}});
  const r=await request(createApp(config,{clientFactory:()=>refused})).post('/api/auth/setup').send({token:'t',username:'owner',password:'correct horse battery'}).expect(409);
  assert.equal(r.body.error,'Setup is already complete. Sign in instead.');
  const untouched=control({create:()=>assert.fail('Control must not be called')});
  const app=createApp(config,{clientFactory:()=>untouched});
  await request(app).post('/api/auth/setup').send({username:'owner',password:'correct horse battery'}).expect(400);
  await request(app).post('/api/auth/setup').send({token:'t'.repeat(300),username:'owner',password:'correct horse battery'}).expect(400);
  await request(app).post('/api/auth/setup').set('origin','https://evil.test').send({token:'t',username:'owner',password:'correct horse battery'}).expect(403);
});

integration('repeated wrong setup tokens are throttled by the Dashboard',async()=>{
  const app=createApp(config,{clientFactory:()=>control({create:()=>{throw upstreamError(403,'Setup token is incorrect.');}})});
  for(let i=0;i<8;i++)await request(app).post('/api/auth/setup').send({token:'wrong',username:'owner',password:'correct horse battery'}).expect(403);
  await request(app).post('/api/auth/setup').send({token:'wrong',username:'owner',password:'correct horse battery'}).expect(429);
});

integration('the sign-in page includes the first-run form',()=>{
  const html=readFileSync(new URL('../public/workspace/index.html',import.meta.url),'utf8');
  for(const field of ['name="token"','name="username"','name="password"','name="confirm"','autocomplete="new-password"'])assert.ok(html.includes(field),field);
  assert.match(html,/<form id="setup-form" hidden>/);
});
