import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {infrastructureInventory, resourceDetail} from '../lib/infrastructure.js';
import {renderInfrastructureInventory, renderResourceDetail} from '../public/workspace/infrastructure-ui.js';
import {createApp} from '../app.js';
const resources={profiles:[{name:'default',description:'Default',usedBy:0,config:{password:'private'}}],networks:[{name:'br0',type:'bridge',managed:false,config:{password:'private'}}],pools:[{name:'data',driver:'btrfs',status:'Created',used:0,total:0,config:{password:'private'}}]};
const cluster={enabled:true,members:[{name:'node1',status:'Online',roles:['database'],cpuThreads:8,memoryTotal:1024,incusVersion:'6.0',password:'private'}]};
integration('inventory projects only selected fields, preserves zero and does not invent capacity',async()=>{
  const calls=[];const view=await infrastructureInventory({request:async(p,o)=>{calls.push([p,o]);return p.endsWith('/cluster')?cluster:resources;}},'lab',()=>0);
  assert.equal(view.checkedAt,'1970-01-01T00:00:00.000Z');assert.equal(view.resourcesStatus,'connected');assert.equal(view.profiles[0].usedByCount,0);assert.equal(view.pools[0].used,0);assert.equal(view.pools[0].total,null);assert.equal(view.networks[0].managed,false);assert.equal(view.members[0].cpuThreads,8);assert.ok(!JSON.stringify(view).includes('private'));assert.equal(calls.length,2);assert.ok(calls.every(([,o])=>!o.method));
});
integration('partial collection remains explicit and raw upstream errors are omitted',async()=>{
  const view=await infrastructureInventory({request:async p=>{if(p.endsWith('/resources'))throw Error('private token');return cluster;}},'lab');
  assert.equal(view.resourcesStatus,'unavailable');assert.equal(view.clusterStatus,'connected');assert.equal(view.members.length,1);assert.ok(!JSON.stringify(view).includes('private'));
  const invalid=await infrastructureInventory({request:async()=>({})},'lab');assert.equal(invalid.clusterEnabled,null);assert.equal(invalid.resourcesStatus,'unavailable');assert.equal(invalid.clusterStatus,'unavailable');
});
integration('resource detail excludes cloud-init, keys, scripts and host filesystem paths',()=>{
  const raw={name:'default',config:{'limits.cpu':'2','cloud-init.user-data':'private','user.password':'private'},devices:{root:{type:'disk',pool:'data',source:'/private/path'},eth0:{type:'nic',network:'br0','user.token':'private'}},used_by:['/1.0/instances/web?project=default'],password:'private'};
  const d=resourceDetail('profiles',raw);assert.equal(d.config['limits.cpu'],'2');assert.equal(d.devices[0].pool,'data');assert.equal(d.usedByCount,1);assert.ok(!JSON.stringify(d).includes('private'));assert.throws(()=>resourceDetail('secrets',raw));
  const pool=resourceDetail('storage-pools',{name:'data',config:{size:'1TiB',source:'/private/path','ceph.user.name':'private'}});assert.equal(pool.config.size,'1TiB');assert.ok(!JSON.stringify(pool).includes('private'));
});
integration('resource views escape names and selected values and distinguish unavailable from empty',async()=>{
  const view=await infrastructureInventory({request:async p=>p.endsWith('/cluster')?{enabled:false}:resources},'lab');view.profiles[0].description='<script>bad</script>';
  const html=renderInfrastructureInventory(view);assert.ok(html.includes('&lt;script&gt;'));assert.ok(!html.includes('<script>'));assert.ok(html.includes('0.0 GiB / Not reported'));assert.ok(html.includes('Clustering is disabled or was not reported'));
  view.resourcesStatus='unavailable';assert.ok(renderInfrastructureInventory(view).includes('does not mean the server has no resources'));
  const detail=renderResourceDetail('profiles',resourceDetail('profiles',{name:'<img>',config:{'limits.cpu':'<script>'},devices:{}}));assert.ok(detail.includes('&lt;img&gt;'));assert.ok(!detail.includes('<script>'));
});
integration('resource browser requires current administrator authorization, validates identity and never writes upstream',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'infrastructure-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));let role='admin';const calls=[];
  const control={login:async()=>({username:'alice',role}),request:async(p,o={})=>{calls.push({p,o});if(p==='/api/me')return {username:'alice',role};if(p.endsWith('/resources'))return resources;if(p.endsWith('/cluster'))return cluster;if(p.endsWith('/profiles/default'))return {name:'default',config:{'limits.cpu':'2',password:'private'}};if(p.endsWith('/profiles/changed'))return {name:'replacement'};return [];}};
  const app=createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control.test',dataDir,apps:{}},{clientFactory:()=>control});const agent=request.agent(app);
  const url='/api/workspace/servers/lab/resource-inventory';await agent.get(url).expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  const response=await agent.get(url).expect(200);assert.equal(response.body.profiles.length,1);const detail=await agent.get(url+'/profiles/default').expect(200);assert.ok(!JSON.stringify(detail.body).includes('private'));
  await agent.get(url+'/profiles/changed').expect(409);await agent.get(url+'/secrets/default').expect(404);await agent.post(url+'/profiles/default').send({}).expect(404);
  role='viewer';await agent.get(url).expect(403);assert.ok(calls.every(({o})=>!o.method));
});
