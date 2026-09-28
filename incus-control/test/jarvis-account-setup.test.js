import test from 'node:test';
import assert from 'node:assert/strict';
import * as yaml from 'js-yaml';
import {applyJarvisAccountSetup} from '../lib/jarvisAccountSetup.js';
import {makeApp,loggedInAgent} from './_agent.js';
const account={family:'debian',username:'labuser',password:'test-only-password'};
const ticket={kind:'create_instance',spec:{name:'test',type:'virtual-machine',source:{protocol:'simplestreams',alias:'ubuntu/noble/cloud'},devices:{agent:{type:'disk',source:'agent:config'}}}};
test('account setup preserves ticket and adds VM cloud-init media',()=>{
 const spec=applyJarvisAccountSetup(ticket,account);
 assert.equal(yaml.load(spec.config['cloud-init.user-data']).users[1].name,'labuser');
 assert.equal(spec.devices['cloud-init'].source,'cloud-init:config');assert.equal(ticket.spec.config,undefined);
 const container=applyJarvisAccountSetup({...ticket,spec:{...ticket.spec,type:'container',devices:{}}},account);
 assert.deepEqual(container.devices,{});
});
test('rejects incompatible images, other actions and conflicting user data',()=>{
 assert.throws(()=>applyJarvisAccountSetup({...ticket,kind:'create_backup'},account));
 assert.throws(()=>applyJarvisAccountSetup({...ticket,spec:{...ticket.spec,source:{protocol:'simplestreams',alias:'ubuntu/noble'}}},account),/cloud image/);
 assert.throws(()=>applyJarvisAccountSetup({...ticket,spec:{...ticket.spec,config:{'cloud-init.user-data':'existing'}}},account),/already includes/);
});
test('approval receives account privately; validation retains ticket and approval is one-use',async()=>{
 const calls=[];const chats=[];
 const {app}=await makeApp({buildSnapshot:async()=> 'fleet',clientFactory:async()=>({createInstance:async spec=>{calls.push(spec);}}),resolveAssistant:async()=>({enabled:true,chat:async args=>{chats.push(args);return {role:'assistant',content:[{type:'tool_use',id:'create',name:'create_instance',input:{server:'lab',spec:{name:'test',type:'virtual-machine',image:'ubuntu/noble/cloud'}}}]};}})});
 const admin=await loggedInAgent(app);await admin.post('/api/servers').send({name:'lab',apiUrl:'https://x:8443',fingerprint:'aa'});
 const proposal=await admin.post('/api/assistant/chat').send({messages:[{role:'user',content:'Create an Ubuntu cloud VM'}]});
 assert.equal(proposal.body.pendingAction.accountSetup,true);
 const path=`/api/assistant/actions/${proposal.body.pendingAction.id}/approve`;
 const bad=await admin.post(path).send({accountSetup:{...account,username:'root'}});assert.equal(bad.status,400);assert.equal(bad.body.proposalRetained,true);assert.equal(calls.length,0);
 const result=await admin.post(path).send({accountSetup:account});assert.equal(result.status,201);assert.equal(calls.length,1);
 assert.ok(calls[0].config['cloud-init.user-data'].includes(account.password));
 assert.ok(!JSON.stringify(chats).includes(account.password));assert.ok(!JSON.stringify(result.body).includes(account.password));
 assert.equal((await admin.post(path).send({accountSetup:account})).status,404);
});
