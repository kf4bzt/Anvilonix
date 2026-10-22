import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {createApp} from '../app.js';
import {compareIdentity} from '../lib/identity.js';
const users=[{username:'Alice',role:'admin',passwordHash:'x'},{username:'bob',role:'operator'},{username:'carol',role:'viewer'}];
test('comparison matches usernames case-insensitively and reports role gaps and extra accounts',()=>{
  const r=compareIdentity(users.map(u=>({username:u.username,role:u.role})),{deploy:{status:'ok',users:[{username:'alice',role:'admin'},{username:'bob',role:'viewer'},{username:'zed',role:'admin'}]},backups:{status:'forbidden',message:'no'}});
  assert.deepEqual(r.rows.map(x=>x.apps.deploy.state),['match','role-differs','missing']);assert.equal(r.rows[0].apps.backups.state,'unknown');
  assert.deepEqual(r.apps.deploy.extraUsers,[{username:'zed',role:'admin'}]);assert.equal(r.apps.backups.status,'forbidden');
});
integration('identity audit needs a session, mints identity-audit codes and never returns hashes',async t=>{
  const forwarded=[];let deployDown=false;
  const control={login:async()=>({username:'alice',role:'admin'}),request:async p=>p==='/api/me'?{username:'alice',role:'admin'}:p==='/api/users'?users:[]};
  const factory=url=>url.includes('deploy')?{request:async(p,o)=>{forwarded.push({p,body:JSON.parse(o.body)});if(deployDown)throw Object.assign(new Error('x'),{status:403});return {users:[{username:'alice',role:'admin'}]};}}:url.includes('backups')?{request:async()=>{throw Object.assign(new Error('x'),{status:502});}}:control;
  const app=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{deploy:{secret:'d'.repeat(48)},backups:{secret:'b'.repeat(48)}},deployUrl:'https://deploy',backupsUrl:'https://backups'},{clientFactory:factory});
  const agent=request.agent(app);await agent.get('/api/workspace/identity').expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  const r=await agent.get('/api/workspace/identity').expect(200);
  assert.ok(!JSON.stringify(r.body).includes('passwordHash'));assert.equal(forwarded[0].p,'/api/workspace-identity/users');assert.match(forwarded[0].body.code,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(r.body.rows[0].apps.deploy.state,'match');assert.equal(r.body.rows[1].apps.deploy.state,'missing');assert.equal(r.body.apps.backups.status,'unavailable');
  deployDown=true;assert.equal((await agent.get('/api/workspace/identity').expect(200)).body.apps.deploy.status,'forbidden');
  const bare=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{}},{clientFactory:()=>control}),a2=request.agent(bare);await a2.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  assert.equal((await a2.get('/api/workspace/identity').expect(200)).body.apps.deploy.status,'not-configured');
});
