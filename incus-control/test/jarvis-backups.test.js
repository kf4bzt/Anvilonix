import test from 'node:test';
import assert from 'node:assert/strict';
import {makeApp,loggedInAgent} from './_agent.js';
import {validateToolCall} from '../lib/assistantDirective.js';
const tool = {role:'assistant',content:[{type:'tool_use',id:'backup-tool',name:'create_backup',input:{server:'lab',instance:'vm1'}}]};
async function setup(extra={}) {
 const calls=[];
 const {app}=await makeApp({
  users:[{username:'viewer',role:'viewer'}],
  resolveAssistant:async()=>({enabled:true,chat:async()=>tool}),buildSnapshot:async()=> 'fleet',
  clientFactory:async()=>({getInstance:async()=>({name:'vm1',type:'virtual-machine'})}),
  anvilonixUrl:'http://backups',anvilonixStatusToken:'read-token',anvilonixTriggerToken:'write-token',
  fetchAnvilonixStatus:async()=>({sources:[{id:'source1',type:'incus',apiUrl:'https://x:8443',fingerprint:'aa'}]}),
  triggerAnvilonixBackup:async args=>{calls.push(args);return {ok:true,status:'running',runId:'run1'};},...extra,
 });
 const admin=await loggedInAgent(app);
 await admin.post('/api/servers').send({name:'lab',apiUrl:'https://x:8443',fingerprint:'aa'});
 const res=await admin.post('/api/assistant/chat').send({messages:[{role:'user',content:'Back up vm1'}]});
 assert.equal(res.status,200);assert.ok(res.body.pendingAction,res.body.reply);
 return {app,admin,calls,id:res.body.pendingAction.id};
}
test('backup proposal performs no write; approval starts exactly one exported backup',async()=>{
 const {admin,calls,id}=await setup();assert.equal(calls.length,0);
 const res=await admin.post(`/api/assistant/actions/${id}/approve`);
 assert.equal(res.status,202);assert.equal(res.body.status,'running');assert.equal(res.body.runId,'run1');
 assert.equal(calls.length,1);assert.equal(calls[0].sourceId,'source1');assert.equal(calls[0].token,'write-token');
 assert.equal((await admin.post(`/api/assistant/actions/${id}/approve`)).status,404);assert.equal(calls.length,1);
});
test('viewer cannot approve another user backup ticket',async()=>{
 const {app,admin,calls,id}=await setup();const viewer=await loggedInAgent(app,'pw','viewer');
 assert.equal((await viewer.post(`/api/assistant/actions/${id}/approve`)).status,403);assert.equal(calls.length,0);
 assert.equal((await admin.post(`/api/assistant/actions/${id}/approve`)).status,202);
});
test('missing configuration, unavailable status and unmatched source fail without triggering',async()=>{
 for(const [extra,status] of [[{anvilonixTriggerToken:''},501],[{fetchAnvilonixStatus:async()=>null},503],[{fetchAnvilonixStatus:async()=>({sources:[]})},404]]){
 const h=await setup(extra);assert.equal((await h.admin.post(`/api/assistant/actions/${h.id}/approve`)).status,status);assert.equal(h.calls.length,0);
 }
});
test('backup tool strips model supplied destinations and requires exact identity fields',()=>{
 assert.deepEqual(validateToolCall('create_backup',{server:'lab',instance:'vm1',url:'http://other',sourceId:'other'}),{tool:'create_backup',server:'lab',instance:'vm1'});
 assert.equal(validateToolCall('create_backup',{server:'lab'}),null);
});

test('policy is rechecked at approval and rejection never triggers a backup',async()=>{
 const h=await setup();await h.admin.put('/api/assistant/policy').send({disabledActions:['create_backup']}).expect(200);
 assert.equal((await h.admin.post(`/api/assistant/actions/${h.id}/approve`)).status,403);assert.equal(h.calls.length,0);
 const other=await setup();assert.equal((await other.admin.post(`/api/assistant/actions/${other.id}/reject`)).status,200);assert.equal(other.calls.length,0);
});
test('upstream failure does not report a successful backup',async()=>{
 const h=await setup({triggerAnvilonixBackup:async()=>{throw Error('secret-token');}});
 const res=await h.admin.post(`/api/assistant/actions/${h.id}/approve`);assert.equal(res.status,502);assert.ok(!JSON.stringify(res.body).includes('secret-token'));
});
