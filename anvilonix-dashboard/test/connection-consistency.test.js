import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {createApp} from '../app.js';
import {connectionConsistency} from '../lib/protection.js';
const s=(id,url,fp)=>({id,name:id.toUpperCase(),apiUrl:url,fingerprint:fp});
test('every Control connection gets exactly one consistency state and orphans are reported',()=>{
  const servers=[s('a','https://a:8443','AA:BB'),s('b','https://b:8443','CC'),s('c','https://c:8443','DD'),s('d','https://d:8443','EE'),s('e','https://e:8443','FF'),s('e2','https://e:8443/','FF'),s('bad','http://x','00'),s('amb','https://f:8443','11')];
  const sources=[{...s('sa','https://a:8443/','aabb'),type:'incus'},{...s('sb','https://b:8443','ZZ'),type:'incus'},{...s('sd1','https://d:8443','EE'),type:'incus'},{...s('sd2','https://d:8443','ee'),type:'incus'},{...s('se','https://e:8443','FF'),type:'incus'},{...s('f1','https://f:8443','11'),type:'incus'},{...s('f2','https://f:8443','11'),type:'incus'},{...s('lost','https://gone:8443','99'),type:'incus'},{id:'dock',type:'docker',name:'Docker'}];
  const r=connectionConsistency(servers,sources),by=Object.fromEntries(r.connections.map(c=>[c.id,c.state]));
  assert.deepEqual(by,{a:'matched',b:'fingerprint-mismatch',c:'no-source',d:'ambiguous',e:'duplicate-connection',e2:'duplicate-connection',bad:'invalid-endpoint',amb:'ambiguous'});
  assert.deepEqual(r.orphans.map(o=>[o.id,o.reason]),[['sb','fingerprint-mismatch'],['lost','no-connection']]);
});
integration('connection check needs a session and returns names and endpoints without credentials',async t=>{
  const control={login:async()=>({username:'alice',role:'admin'}),request:async p=>p==='/api/me'?{username:'alice',role:'admin'}:p==='/api/servers'?[{id:'a',name:'Lab',apiUrl:'https://a:8443',fingerprint:'AA'}]:[]};
  const factory=url=>url.includes('backups')?{request:async()=>({sources:[{id:'sa',name:'Lab src',type:'incus',apiUrl:'https://a:8443',fingerprint:'aa',credEnc:'secret',clientKey:'secret'}]})}:control;
  const app=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{},backupsUrl:'https://backups',backupsToken:'ro'},{clientFactory:factory}),agent=request.agent(app),path='/api/workspace/protection/connection-consistency';
  await agent.get(path).expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  const r=await agent.get(path).expect(200);assert.equal(r.body.connections[0].state,'matched');assert.deepEqual(r.body.connections[0].sources,[{id:'sa',name:'Lab src'}]);assert.ok(!JSON.stringify(r.body).includes('secret'));
});
