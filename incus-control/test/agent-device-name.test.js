import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCreateSpec} from '../lib/createInstanceSpec.js';
test('VM agent disk uses the name expected by guest CD-ROM discovery',()=>{
 const body={name:'test',type:'virtual-machine',image:'rockylinux/9/cloud'};
 assert.deepEqual(buildCreateSpec(body).devices.agent,{type:'disk',source:'agent:config'});
 const renamed=buildCreateSpec({...body,devices:[{name:'config',type:'disk',values:{source:'agent:config'}}]});
 assert.equal(renamed.devices.config,undefined);assert.equal(renamed.devices.agent.source,'agent:config');
 assert.throws(()=>buildCreateSpec({...body,devices:[{name:'agent',type:'disk',values:{source:'/data',path:'/data'}}]}),/reserved/);
});
