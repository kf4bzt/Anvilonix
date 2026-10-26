import test from 'node:test';
import assert from 'node:assert/strict';
import {bridgeSpec,bridgeContext,bridgePreview,createReviewedBridge} from '../lib/bridgeNetworks.js';
import {makeApp,loggedInAgent} from './_agent.js';
const input={name:'incusbr1',description:'Lab bridge',ipv4:'none',nat:false,dhcp:false,mtu:1500};
function fixture(){const calls=[];const client={listNetworks:async()=>[{name:'br0',config:{'ipv4.address':'192.168.1.1/24',password:'private'}}],getCluster:async()=>({enabled:true}),listClusterMembers:async()=>[{server_name:'node2',status:'Online'},{server_name:'node1',status:'Online'}],createNetwork:async(...args)=>calls.push(args),getNetwork:async name=>({name,type:'bridge',managed:true,status:'Created'})};return {client,calls};}
test('bridge validation requires explicit private gateway, DHCP/NAT intent and bounded interface settings',()=>{
 assert.equal(bridgeSpec(input).ipv4,'none');for(const ipv4 of ['10.20.30.1/24','172.16.1.1/24','172.31.1.1/24','192.168.20.1/24'])assert.equal(bridgeSpec({...input,ipv4,nat:true,dhcp:true}).ipv4,ipv4);
 for(const patch of [{name:'../../bad'},{name:'this-name-is-too-long'},{ipv4:'auto'},{ipv4:'8.8.8.1/24'},{ipv4:'172.15.1.1/24'},{ipv4:'10.20.30.0/24'},{ipv4:'10.20.30.255/24'},{ipv4:'10.20.30.1/32'},{nat:true},{dhcp:true},{mtu:12},{nat:'false'}])assert.throws(()=>bridgeSpec({...input,...patch}));
});
test('bridge preview rejects duplicate names, overlapping subnets and offline/incomplete membership',async()=>{
 const {client}=fixture();await assert.rejects(bridgePreview(client,{...input,name:'br0'}),/already uses/);await assert.rejects(bridgePreview(client,{...input,ipv4:'192.168.1.254/24'}),/overlaps/);
 client.listClusterMembers=async()=>[{name:'node1',status:'Offline'}];await assert.rejects(bridgePreview(client,input),/online/);client.getCluster=async()=>{throw Error('unavailable');};await assert.rejects(bridgeContext(client),/unavailable/);
});
test('cluster creation uses pending definitions before finalization and verifies Created',async()=>{
 const {client,calls}=fixture(),review=await bridgePreview(client,input);assert.deepEqual(review.members,['node1','node2']);assert.ok(!JSON.stringify(review).includes('private'));
 const result=await createReviewedBridge(client,{...input,revision:review.revision,confirmName:input.name});assert.equal(result.status,'Created');assert.equal(calls.length,3);assert.equal(calls[0][1],'node1');assert.deepEqual(calls[0][0].config,{});assert.equal(calls[1][1],'node2');assert.equal(calls[2][1],undefined);assert.equal(calls[2][0].config['ipv6.address'],'none');
});
test('uncertain or partial network creation never deletes or retries an existing resource',async()=>{
 const {client,calls}=fixture();let deletes=0;client.deleteNetwork=async()=>deletes++;client.createNetwork=async(...args)=>{calls.push(args);if(calls.length===2)throw Error('connection lost');};const r=await bridgePreview(client,input);await assert.rejects(createReviewedBridge(client,{...input,revision:r.revision,confirmName:input.name}),/unconfirmed/);assert.equal(calls.length,2);assert.equal(deletes,0);
});
test('changed inventory and incorrect confirmation cause no writes; standalone gets one create',async()=>{
 const {client,calls}=fixture(),r=await bridgePreview(client,input);await assert.rejects(createReviewedBridge(client,{...input,revision:r.revision,confirmName:'wrong'}),/exact/);client.listClusterMembers=async()=>[{name:'new-member',status:'Online'}];await assert.rejects(createReviewedBridge(client,{...input,revision:r.revision,confirmName:input.name}),/changed/);assert.equal(calls.length,0);
 client.getCluster=async()=>({enabled:false});const standalone=await bridgePreview(client,input);await createReviewedBridge(client,{...input,revision:standalone.revision,confirmName:input.name});assert.equal(calls.length,1);
});
test('bridge endpoints require admin and previews never create resources',async()=>{
 const {client,calls}=fixture();const {app}=await makeApp({users:[{username:'op',role:'operator'}],clientFactory:async()=>client});const admin=await loggedInAgent(app),op=await loggedInAgent(app,'pw','op');const id=(await admin.post('/api/servers').send({name:'lab',apiUrl:'https://h:8443',fingerprint:'F'})).body.id,url=`/api/servers/${id}/network-bridges`;
 await op.get(url+'/options').expect(403);await op.post(url+'/preview').send(input).expect(403);await admin.get(url+'/options').expect(200);await admin.post(url+'/preview').send(input).expect(200);assert.equal(calls.length,0);
});
test('the bridge route serializes creation on a connection and releases the guard after completion',{timeout:10000},async()=>{
 const {client}=fixture();client.getCluster=async()=>({enabled:false});let release,started;const began=new Promise(r=>started=r);let creates=0;client.createNetwork=async()=>{creates++;started();await new Promise(r=>release=r);};
 const {app}=await makeApp({clientFactory:async()=>client}),admin=await loggedInAgent(app);const id=(await admin.post('/api/servers').send({name:'lab',apiUrl:'https://h:8443',fingerprint:'F'})).body.id,url=`/api/servers/${id}/network-bridges`;const review=(await admin.post(url+'/preview').send(input)).body;
 const payload={...input,revision:review.revision,confirmName:input.name},first=admin.post(url).send(payload).then(r=>r);await began;await admin.post(url).send(payload).expect(409);assert.equal(creates,1);release();assert.equal((await first).status,201);client.createNetwork=async()=>{creates++;};const next={...input,name:'nextbr'},nextReview=(await admin.post(url+'/preview').send(next).expect(200)).body;await admin.post(url).send({...next,revision:nextReview.revision,confirmName:'nextbr'}).expect(201);assert.equal(creates,2);
});
