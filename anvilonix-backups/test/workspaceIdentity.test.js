import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import {workspaceIdentity} from '../routes/workspaceIdentity.js';
function setup({scope='identity-audit',ok=true,users=[{username:'alice',role:'admin',hash:'secret'},{username:'bob',role:'viewer',hash:'secret'}]}={}){
  const app=express();app.use(express.json());
  app.use(workspaceIdentity({listUsers:async()=>users,findUser:async u=>users.find(x=>x.username===u),env:{SSO_APP_ID:'backups',SSO_SECRET:'s'.repeat(48),SSO_DASHBOARD_INTERNAL_URL:'http://dashboard'},fetcher:async()=>({ok,json:async()=>({username:'alice',role:'admin',scope})})}));
  return request(app).post('/api/workspace-identity/users');
}
const code='c'.repeat(43);
test('identity listing needs a valid identity-audit code and a local administrator',async()=>{
  await setup().send({}).expect(401);await setup().send({code:'short'}).expect(401);await setup({ok:false}).send({code}).expect(401);
  await setup({scope:'schedule-management'}).send({code}).expect(403);
  await setup({users:[{username:'alice',role:'viewer'}]}).send({code}).expect(403);await setup({users:[]}).send({code}).expect(403);
});
test('identity listing returns usernames and roles only',async()=>{
  const r=await setup().send({code}).expect(200);assert.deepEqual(r.body.users,[{username:'alice',role:'admin'},{username:'bob',role:'viewer'}]);assert.ok(!JSON.stringify(r.body).includes('secret'));
});
