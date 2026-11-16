import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotPolicyOptions,snapshotPolicyPreview,applySnapshotPolicy} from '../lib/snapshotPolicy.js';
function fixture(){
  const instance={name:'web',status:'Running',config:{'volatile.uuid':'original','cloud-init.user-data':'private'},expanded_config:{'snapshots.schedule':'@weekly','snapshots.pattern':'auto-%d'},profiles:['default']};
  const writes=[];const client={getInstance:async()=>structuredClone(instance),patchInstance:async(name,body)=>{writes.push(body);Object.assign(instance.config,body.config);}};
  return {instance,client,writes};
}
test('policy options project only snapshot settings and distinguish inherited values',async()=>{
  const {client}=fixture(),view=await snapshotPolicyOptions(client,'web');
  assert.deepEqual(view.local,{schedule:'',expiry:''});assert.equal(view.effective.schedule,'@weekly');assert.ok(!JSON.stringify(view).includes('private'));
});
test('policy applies only reviewed changed keys and preserves guest configuration',async()=>{
  const {client,instance,writes}=fixture(),review=await snapshotPolicyPreview(client,'web',{schedule:'@daily',expiry:'7d'});
  await applySnapshotPolicy(client,'web',{...review.after,expectedUuid:review.instance.uuid,revision:review.revision,confirmName:'web'});
  assert.deepEqual(writes,[{config:{'snapshots.schedule':'@daily','snapshots.expiry':'7d'}}]);assert.equal(instance.config['cloud-init.user-data'],'private');
});
test('stale identity, profile settings and confirmation block mutation',async()=>{
  for(const change of [i=>{i.config['volatile.uuid']='replacement';},i=>{i.expanded_config['snapshots.schedule']='@monthly';},i=>{i.status='Stopped';}]){
    const {client,instance,writes}=fixture(),review=await snapshotPolicyPreview(client,'web',{schedule:'@daily',expiry:'7d'});change(instance);
    await assert.rejects(applySnapshotPolicy(client,'web',{...review.after,expectedUuid:review.instance.uuid,revision:review.revision,confirmName:'web'}),/changed/);assert.equal(writes.length,0);
  }
  const {client}=fixture(),r=await snapshotPolicyPreview(client,'web',{schedule:'@daily',expiry:'7d'});
  await assert.rejects(applySnapshotPolicy(client,'web',{...r.after,expectedUuid:r.instance.uuid,revision:r.revision,confirmName:'wrong'}),/exact/);
});
test('advanced existing values can be retained but new invalid settings and no-op changes fail',async()=>{
  const {client,instance}=fixture();instance.config['snapshots.schedule']='0 6 * * *';
  assert.equal((await snapshotPolicyPreview(client,'web',{schedule:'0 6 * * *',expiry:'4w'})).after.schedule,'0 6 * * *');
  for(const body of [{schedule:'bad',expiry:'7d'},{schedule:'@daily',expiry:'0d'},{schedule:'@daily',expiry:'7d;rm'},{schedule:'0 6 * * *',expiry:''}])await assert.rejects(snapshotPolicyPreview(client,'web',body));
});
test('uncertain completion is reported and never retried',async()=>{
  const {client,writes}=fixture(),review=await snapshotPolicyPreview(client,'web',{schedule:'@daily',expiry:'7d'});
  client.patchInstance=async(_,body)=>{writes.push(body);};
  await assert.rejects(applySnapshotPolicy(client,'web',{...review.after,expectedUuid:review.instance.uuid,revision:review.revision,confirmName:'web'}),/unconfirmed/);assert.equal(writes.length,1);
});

test('reviewed policy HTTP endpoints require admin and round-trip a reviewed update',async()=>{
  const {makeApp,loggedInAgent}=await import('./_agent.js');
  const {client,writes}=fixture();
  const {app}=await makeApp({users:[{username:'op',role:'operator'},{username:'val',role:'viewer'}],clientFactory:async()=>client});
  const admin=await loggedInAgent(app),server=await admin.post('/api/servers').send({name:'Policy test',apiUrl:'https://x:8443',fingerprint:'aa'});
  const url=`/api/servers/${server.body.id}/instances/web/snapshot-policy`;
  for(const user of ['op','val']){
    const agent=await loggedInAgent(app,'pw',user);
    await agent.get(url+'/options').expect(403);await agent.post(url+'/preview').send({schedule:'@daily',expiry:'7d'}).expect(403);await agent.post(url).send({}).expect(403);
  }
  const view=await admin.get(url+'/options').expect(200);assert.equal(view.headers['cache-control'],'no-store');
  const review=await admin.post(url+'/preview').send({schedule:'@daily',expiry:'7d'}).expect(200);
  await admin.post(url).send({...review.body.after,revision:review.body.revision,expectedUuid:review.body.instance.uuid,confirmName:'web'}).expect(200);
  assert.equal(writes.length,1);
});
