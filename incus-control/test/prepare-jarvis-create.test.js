import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareJarvisCreate} from '../lib/prepareJarvisCreate.js';
import {validateToolCall} from '../lib/assistantDirective.js';
const client={getProfile:async()=>({devices:{root:{type:'disk',path:'/',pool:'local'}}}),getStoragePool:async()=>({status:'Created'}),getNetwork:async()=>({name:'br0',type:'bridge',managed:false})};
const input={name:'npm-proxy01',type:'virtual-machine',image:'ubuntu/noble/cloud',cpu:'2',memory:'2GiB',pool:'unraid-test',disk:'30GiB',network:'br0'};
test('Jarvis preserves and builds the requested proxy VM storage and network',async()=>{
 const directive=validateToolCall('create_instance',{server:'lab',spec:input});
 const spec=await prepareJarvisCreate(client,directive.spec);
 assert.deepEqual(spec.devices.root,{type:'disk',path:'/',pool:'unraid-test',size:'30GiB'});
 assert.deepEqual(spec.devices.eth0,{type:'nic',name:'eth0',nictype:'bridged',parent:'br0'});
 assert.equal(spec.config['limits.memory'],'2GiB');
});
test('legacy root device missing path gets / without changing input',async()=>{
 const body={name:'test',image:'ubuntu/noble/cloud',devices:[{name:'root',type:'disk',values:{pool:'unraid-test',size:'30GiB'}}]};
 const spec=await prepareJarvisCreate(client,body);assert.equal(spec.devices.root.path,'/');assert.equal(body.devices[0].values.path,undefined);
});
test('renamed inherited root is preserved; pending pools and malformed extra disks fail',async()=>{
 const renamed={...client,getProfile:async()=>({devices:{disk0:{type:'disk',path:'/',pool:'local'}}})};
 const spec=await prepareJarvisCreate(renamed,input);assert.equal(spec.devices.root,undefined);assert.equal(spec.devices.disk0.pool,'unraid-test');
 await assert.rejects(prepareJarvisCreate({...client,getStoragePool:async()=>({status:'Pending'})},input),/Pending/);
 await assert.rejects(prepareJarvisCreate(client,{...input,devices:[{name:'data',type:'disk',values:{pool:'unraid-test'}}]}),/needs a path/);
});
