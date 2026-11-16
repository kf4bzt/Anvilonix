import test from 'node:test';
import assert from 'node:assert/strict';
import {imageCleanupOptions,imageCleanupPreview,applyImageCleanup} from '../lib/reviewedImagePrune.js';
const fp=n=>String(n).repeat(64),img=n=>({fingerprint:fp(n),cached:true,size:1024,uploaded_at:'2026-01-01T00:00:00Z',aliases:[],properties:{description:'Cached Linux'}});
function fixture(){
  const state={images:[img(1),img(2)],instances:[],operations:{},writes:[]};
  const client={listImages:async()=>structuredClone(state.images),listMonitoringInstances:async()=>structuredClone(state.instances),listOperations:async()=>structuredClone(state.operations),deleteImage:async f=>{state.writes.push(f);state.images=state.images.filter(i=>i.fingerprint!==f);}};
  return {state,client};
}
const intent=r=>({revision:r.revision,fingerprints:r.candidates.map(i=>i.fingerprint)});
test('inventory protects aliased, non-cached, referenced and unverifiable images',async()=>{
 const {state,client}=fixture();state.images=[img(1),{...img(2),aliases:[{name:'keep'}]},{...img(3),cached:false},img(4),{...img(5),aliases:null},{...img(6),size:null},{...img(7),uploaded_at:''}];
 state.instances=[{name:'other-project',project:'other',status:'Stopped',config:{'volatile.uuid':'uuid','volatile.base_image':fp(4),'secret':'do-not-expose'}}];
 const r=await imageCleanupOptions(client);assert.deepEqual(r.candidates.map(i=>i.fingerprint),[fp(1)]);assert.equal(r.estimatedBytes,1024);assert.ok(!JSON.stringify(r).includes('do-not-expose'));assert.equal(r.images.filter(i=>!i.eligible).length,6);
});
test('reviewed cleanup deletes exactly the reviewed candidates and verifies removal',async()=>{
 const {state,client}=fixture(),r=await imageCleanupPreview(client);assert.deepEqual(await applyImageCleanup(client,intent(r)),{ok:true,removed:2,estimatedBytes:2048});assert.deepEqual(state.writes,[fp(1),fp(2)]);assert.equal(state.images.length,0);
});
test('changed inventory, instance references, aliases or reviewed fingerprints prevent deletion',async()=>{
 for(const mutate of [s=>s.images.push(img(3)),s=>s.images[0].aliases.push({name:'keep'}),s=>{s.images[0].last_used_at='2026-01-02';},s=>s.instances.push({name:'web',status:'Running',config:{'volatile.uuid':'uuid','volatile.base_image':fp(1)}})]){
  const {state,client}=fixture(),r=await imageCleanupPreview(client);mutate(state);await assert.rejects(applyImageCleanup(client,intent(r)),/changed/);assert.equal(state.writes.length,0);
 }
 const {state,client}=fixture(),r=await imageCleanupPreview(client);await assert.rejects(applyImageCleanup(client,{...intent(r),fingerprints:[fp(1)]}),/changed/);assert.equal(state.writes.length,0);
});
test('incomplete inventories, identities and active operations fail closed',async()=>{
 for(const mutate of [s=>{s.images=null;},s=>{s.instances=null;},s=>{s.operations=null;},s=>{s.operations={running:[{status_code:103}]};},s=>{s.operations={running:[{}]};},s=>{s.images[0].fingerprint='short';},s=>{s.instances=[{name:'web',config:{},status:'Running'}];},s=>s.images.push(img(1))]){
  const {state,client}=fixture();mutate(state);await assert.rejects(imageCleanupPreview(client));assert.equal(state.writes.length,0);
 }
});
test('empty candidate sets cannot create a deletion review',async()=>{
 const {state,client}=fixture();state.images=[];assert.equal((await imageCleanupOptions(client)).images.length,0);await assert.rejects(imageCleanupPreview(client),/No eligible/);
});
test('a newly protected image stops a partial batch without deleting the rest',async()=>{
 const {state,client}=fixture(),r=await imageCleanupPreview(client),remove=client.deleteImage;
 client.deleteImage=async f=>{await remove(f);state.images[0].aliases.push({name:'new-alias'});};
 await assert.rejects(applyImageCleanup(client,intent(r)),/unconfirmed/);assert.deepEqual(state.writes,[fp(1)]);assert.deepEqual(state.images.map(i=>i.fingerprint),[fp(2)]);
});
test('a failed deletion is never retried and leaves remaining images alone',async()=>{
 const {state,client}=fixture(),r=await imageCleanupPreview(client);client.deleteImage=async f=>{state.writes.push(f);throw Error('private transport details');};
 await assert.rejects(applyImageCleanup(client,intent(r)),e=>/unconfirmed/.test(e.message)&&!e.message.includes('private'));assert.deepEqual(state.writes,[fp(1)]);assert.equal(state.images.length,2);
});
test('a silent or uncertain upstream deletion does not claim success',async()=>{
 const {state,client}=fixture(),r=await imageCleanupPreview(client);client.deleteImage=async f=>state.writes.push(f);await assert.rejects(applyImageCleanup(client,intent(r)),/unconfirmed/);assert.deepEqual(state.writes,[fp(1)]);
});
test('image cleanup endpoints enforce admin access and connection confirmation',async()=>{
 const {makeApp,loggedInAgent}=await import('./_agent.js'),{client,state}=fixture();const {app}=await makeApp({users:[{username:'op',role:'operator'},{username:'val',role:'viewer'}],clientFactory:async()=>client});
 const admin=await loggedInAgent(app),server=await admin.post('/api/servers').send({name:'Lab',apiUrl:'https://x:8443',fingerprint:'aa'}),url=`/api/servers/${server.body.id}/image-cleanup`;
 for(const user of ['op','val']){const a=await loggedInAgent(app,'pw',user);await a.get(url+'/options').expect(403);await a.post(url+'/preview').send({}).expect(403);await a.post(url).send({}).expect(403);}
 const r=await admin.post(url+'/preview').send({}).expect(200);assert.equal(r.headers['cache-control'],'no-store');await admin.post(url).send({...intent(r.body),confirmServerId:'wrong'}).expect(400);assert.equal(state.writes.length,0);await admin.post(url).send({...intent(r.body),confirmServerId:server.body.id}).expect(200);assert.equal(state.writes.length,2);
});
