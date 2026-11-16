import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotExpiryOptions,snapshotExpiryPreview,applySnapshotExpiry} from '../lib/snapshotExpiry.js';
const now=Date.parse('2030-01-01T00:00:00.000Z'),future='2030-03-01T00:00:00.000Z';
function fixture(){
  const instance={name:'web',status:'Running',config:{'volatile.uuid':'original'}},snapshot={name:'web/snap0',created_at:'2029-01-01T00:00:00Z',expires_at:'2030-02-01T00:00:00Z',stateful:false,config:{secret:'private'}},writes=[];
  let etag='"v1"';const client={getInstance:async()=>structuredClone(instance),getSnapshotWithEtag:async()=>({snapshot:structuredClone(snapshot),etag}),updateSnapshotExpiry:async(name,snap,expiry,expected)=>{assert.equal(expected,etag);writes.push({name,snap,expiry,etag});snapshot.expires_at=expiry||'0001-01-01T00:00:00Z';etag='"v2"';}};
  return {client,instance,snapshot,writes,changeEtag:()=>{etag='"changed"';}};
}
const body=r=>({snapshotName:r.snapshotName,expiresAt:r.expiresAt,expectedUuid:r.instance.uuid,revision:r.revision,confirmName:'web',confirmSnapshot:'snap0'});
test('expiry options expose safe metadata without private config or ETag',async()=>{
  const {client}=fixture(),r=await snapshotExpiryOptions(client,'web','snap0');assert.equal(r.snapshot.name,'snap0');assert.ok(!JSON.stringify(r).includes('private'));assert.equal(r.etag,undefined);
});
test('expiry dates and indefinite retention update only the selected snapshot and verify completion',async()=>{
  for(const expiresAt of [future,null]){
    const {client,writes}=fixture(),r=await snapshotExpiryPreview(client,'web',{snapshotName:'snap0',expiresAt},now);
    assert.equal(r.shortensRetention,false);await applySnapshotExpiry(client,'web',body(r),now);assert.deepEqual(writes,[{name:'web',snap:'snap0',expiry:expiresAt,etag:'"v1"'}]);
  }
});
test('earlier expiry explicitly marks shortened retention, including an indefinite snapshot',async()=>{
  const {client,snapshot}=fixture(),expiresAt='2030-01-03T00:00:00.000Z';
  assert.equal((await snapshotExpiryPreview(client,'web',{snapshotName:'snap0',expiresAt},now)).shortensRetention,true);
  snapshot.expires_at='0001-01-01T00:00:00Z';assert.equal((await snapshotExpiryPreview(client,'web',{snapshotName:'snap0',expiresAt},now)).shortensRetention,true);
});
test('invalid, past, absent and no-op expiry values cannot create a review',async()=>{
  const {client}=fixture();
  for(const expiresAt of [undefined,'','nope','2029-01-01T00:00:00.000Z','2030-02-30T00:00:00.000Z','2030-02-01T00:00:00.000Z','2030-01-01T00:00:30.000Z'])await assert.rejects(snapshotExpiryPreview(client,'web',{snapshotName:'snap0',expiresAt},now));
  for(const snapshotName of ['../snap0','bad/name','',null])await assert.rejects(snapshotExpiryOptions(client,'web',snapshotName));
});
test('replacement, changed private snapshot fields, expiry, state and ETag invalidate review',async()=>{
  for(const mutate of [f=>{f.instance.config['volatile.uuid']='new';},f=>{f.snapshot.created_at='2029-02-01T00:00:00Z';},f=>{f.snapshot.config.secret='changed';},f=>{f.snapshot.expires_at=null;},f=>{f.instance.status='Stopped';},f=>f.changeEtag()]){
    const f=fixture(),r=await snapshotExpiryPreview(f.client,'web',{snapshotName:'snap0',expiresAt:future},now);mutate(f);
    await assert.rejects(applySnapshotExpiry(f.client,'web',body(r),now),/changed/);assert.equal(f.writes.length,0);
  }
});
test('exact instance and snapshot confirmation are required',async()=>{
  const {client,writes}=fixture(),r=await snapshotExpiryPreview(client,'web',{snapshotName:'snap0',expiresAt:future},now);
  for(const patch of [{confirmName:'wrong'},{confirmSnapshot:'wrong'}])await assert.rejects(applySnapshotExpiry(client,'web',{...body(r),...patch},now),/exact/);
  assert.equal(writes.length,0);
});
test('missing conditional support and disappearing snapshots fail closed',async()=>{
  const {client}=fixture();client.getSnapshotWithEtag=async()=>({snapshot:{name:'snap0',created_at:'2029-01-01'},etag:null});await assert.rejects(snapshotExpiryOptions(client,'web','snap0'),/Conditional/);
  client.getSnapshotWithEtag=async()=>({snapshot:null,etag:'v'});await assert.rejects(snapshotExpiryOptions(client,'web','snap0'),/identity/);
});
test('concurrent conditional rejection and unconfirmed write are never retried',async()=>{
  for(const rejects of [true,false]){
    const {client}=fixture();let writes=0;const r=await snapshotExpiryPreview(client,'web',{snapshotName:'snap0',expiresAt:future},now);
    client.updateSnapshotExpiry=async()=>{writes++;if(rejects)throw Object.assign(new Error('Precondition failed'),{statusCode:412});};
    await assert.rejects(applySnapshotExpiry(client,'web',body(r),now),rejects?/Precondition/:/unconfirmed/);assert.equal(writes,1);
  }
});
test('expiry HTTP endpoints require an administrator and read back the selected update',async()=>{
  const {makeApp,loggedInAgent}=await import('./_agent.js'),{client,writes}=fixture();
  const {app}=await makeApp({users:[{username:'op',role:'operator'},{username:'val',role:'viewer'}],clientFactory:async()=>client});
  const admin=await loggedInAgent(app),server=await admin.post('/api/servers').send({name:'Test',apiUrl:'https://x:8443',fingerprint:'aa'}),url=`/api/servers/${server.body.id}/instances/web/snapshot-expiry`;
  for(const username of ['op','val']){const a=await loggedInAgent(app,'pw',username);for(const suffix of ['/options','/preview',''])await a.post(url+suffix).send({snapshotName:'snap0',expiresAt:future}).expect(403);}
  const r=await admin.post(url+'/preview').send({snapshotName:'snap0',expiresAt:future}).expect(200);assert.equal(r.headers['cache-control'],'no-store');await admin.post(url).send(body(r.body)).expect(200);assert.equal(writes.length,1);
});
