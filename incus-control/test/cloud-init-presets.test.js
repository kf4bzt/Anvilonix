import test from 'node:test';
import assert from 'node:assert/strict';
import * as yaml from 'js-yaml';
import { cloudInitPreset } from '../shared/cloudInitPresets.js';
import { buildCreateSpec } from '../lib/createInstanceSpec.js';
test('account presets quote passwords and use distribution-specific groups',()=>{
 for(const family of ['debian','rhel']) {
 const password='quoted: "secret"\n#data';
 const data=yaml.load(cloudInitPreset({family,username:'testuser',password}));
 assert.equal(data.users[1].plain_text_passwd,password);
 assert.deepEqual(data.users[1].groups,[family==='rhel'?'wheel':'sudo']);
 assert.equal(data.users[1].lock_passwd,false);assert.equal(data.ssh_pwauth,false);
 }
});
test('key-only accounts and invalid inputs',()=>{
 const data=yaml.load(cloudInitPreset({family:'rhel',username:'testuser',sshKey:'ssh-ed25519 AAAA test'}));
 assert.equal(data.users[1].lock_passwd,true);assert.equal(data.users[1].plain_text_passwd,undefined);
 assert.throws(()=>cloudInitPreset({family:'rhel',username:'root',password:'x'}));
 assert.throws(()=>cloudInitPreset({family:'rhel',username:'testuser'}));
});
test('cloud-init VM disk is added only when needed and preserves device collisions',()=>{
 const body={name:'test',type:'virtual-machine',image:'rockylinux/9/cloud',cloudInitUserData:'#cloud-config\n'};
 assert.deepEqual(buildCreateSpec(body).devices['cloud-init'],{type:'disk',source:'cloud-init:config'});
 assert.equal(buildCreateSpec({...body,type:'container'}).devices,undefined);
 assert.equal(buildCreateSpec({...body,cloudInitUserData:undefined}).devices['cloud-init'],undefined);
 const spec=buildCreateSpec({...body,devices:[{name:'cloud-init',type:'disk',values:{source:'/tmp/data',path:'/data'}}]});
 assert.equal(spec.devices['cloud-init'].source,'/tmp/data');assert.equal(spec.devices['cloud-init-1'].source,'cloud-init:config');
});
