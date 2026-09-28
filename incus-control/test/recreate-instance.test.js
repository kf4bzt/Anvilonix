import test from 'node:test';
import assert from 'node:assert/strict';
import { recreateInstance } from '../lib/recreateInstance.js';
import { makeApp, loggedInAgent } from './_agent.js';
const ticket = { kind:'recreate_instance', existingUuid:'original', spec:{name:'test',type:'virtual-machine',source:{protocol:'simplestreams',alias:'ubuntu/noble/cloud'}} };
function fixture() {
 const calls=[]; let state='Running';
 return {calls,client:{
  getInstance:async()=>({status:state,config:{'volatile.uuid':'original'}}),
  instanceAction:async()=>{calls.push('stop');state='Stopped';},
  deleteInstance:async()=>{calls.push('delete');},
  listInstances:async()=>{calls.push('verify');return [];},
  createInstance:async()=>{calls.push('create');},
 }};
}
test('recreation stops, deletes, verifies absence and creates in order',async()=>{
 const {client,calls}=fixture();const result=await recreateInstance(ticket,client);
 assert.deepEqual(calls,['stop','delete','verify','create']);assert.equal(result.body.recreated,true);
});
test('changed identity and protected instances are never deleted',async()=>{
 for(const config of [{'volatile.uuid':'different'},{'volatile.uuid':'original','security.protection.delete':'true'}]){
  const {client,calls}=fixture();client.getInstance=async()=>({status:'Stopped',config});
  await assert.rejects(recreateInstance(ticket,client),/No changes/);assert.deepEqual(calls,[]);
 }
});
test('failures halt subsequent steps and report partial outcomes without upstream secrets',async()=>{
 for(const [method,pattern,expected] of [
  ['instanceAction',/Deletion and replacement creation were not attempted/,[]],
  ['deleteInstance',/may have been deleted/,['stop']],
  ['listInstances',/absence could not be verified/,['stop','delete']],
  ['createInstance',/original was deleted/,['stop','delete','verify']],
 ]){
  const {client,calls}=fixture();client[method]=async()=>{throw Error('secret password');};
  await assert.rejects(recreateInstance(ticket,client),error=>pattern.test(error.message)&&!error.message.includes('secret'));
  assert.deepEqual(calls,expected);
 }
 const {client,calls}=fixture();client.listInstances=async()=>[{name:'test'}];
 await assert.rejects(recreateInstance(ticket,client),/absence/);assert.deepEqual(calls,['stop','delete']);
});
test('recreate proposal requires confirmation, accepts private account setup and cannot replay',async()=>{
 const {client,calls}=fixture();let created;
 client.createInstance=async spec=>{calls.push('create');created=spec;};
 const {app}=await makeApp({buildSnapshot:async()=> 'fleet',clientFactory:async()=>client,resolveAssistant:async()=>({enabled:true,chat:async()=>({role:'assistant',content:[{type:'tool_use',id:'rebuild',name:'recreate_instance',input:{server:'lab',spec:{name:'test',type:'virtual-machine',image:'ubuntu/noble/cloud'}}}]})})});
 const admin=await loggedInAgent(app);await admin.post('/api/servers').send({name:'lab',apiUrl:'https://x:8443',fingerprint:'aa'});
 const proposal=await admin.post('/api/assistant/chat').send({messages:[{role:'user',content:'Delete and recreate test'}]});
 assert.equal(proposal.body.pendingAction.recreate,true);assert.match(proposal.body.pendingAction.description,/ALL snapshots/);
 assert.deepEqual(calls,[]);
 const path=`/api/assistant/actions/${proposal.body.pendingAction.id}/approve`;
 const no=await admin.post(path).send({});assert.equal(no.status,400);assert.equal(no.body.proposalRetained,true);
 const result=await admin.post(path).send({confirmRecreate:true,accountSetup:{family:'debian',username:'tester',password:'private-test'}});
 assert.equal(result.status,201);assert.deepEqual(calls,['stop','delete','verify','create']);
 assert.match(created.config['cloud-init.user-data'],/private-test/);assert.ok(!JSON.stringify(result.body).includes('private-test'));
 assert.equal((await admin.post(path).send({confirmRecreate:true})).status,404);
 const propose=()=>admin.post('/api/assistant/chat').send({messages:[{role:'user',content:'Recreate test'}]});
 const next=await propose();
 await admin.put('/api/assistant/policy').send({disabledActions:['delete_instance']});
 const before=calls.length;
 const blocked=await admin.post(`/api/assistant/actions/${next.body.pendingAction.id}/approve`).send({confirmRecreate:true});
 assert.equal(blocked.status,403);assert.equal(calls.length,before);
 await admin.put('/api/assistant/policy').send({disabledActions:[]});
 const last=await propose();
 client.createInstance=async()=>{throw Error('private-test');};
 const failed=await admin.post(`/api/assistant/actions/${last.body.pendingAction.id}/approve`).send({confirmRecreate:true});
 assert.equal(failed.status,502);assert.equal(failed.body.actionPartial,true);
 assert.match(failed.body.error,/original was deleted/);assert.ok(!JSON.stringify(failed.body).includes('private-test'));

});
test('concurrent recreation of the same instance is blocked and the guard is released',async()=>{
 const {client}=fixture();let release;const gate=new Promise(resolve=>{release=resolve;});
 client.createInstance=async()=>gate;
 const first=recreateInstance(ticket,client);
 await new Promise(resolve=>setImmediate(resolve));
 await assert.rejects(recreateInstance(ticket,client),/already in progress/);
 release();await first;
 await recreateInstance(ticket,fixture().client);
});
