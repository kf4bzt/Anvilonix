import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeUI} from '../public/workspace/native-ui.js';

const instance = {serverId:'lab',serverName:'Lab',name:'first'};
const response = {status:'Running',limits:{cpu:'2',memory:'1GiB',effectiveCpu:'2',effectiveMemory:'1GiB'},profiles:['default'],devices:[],description:'Current description'};
function setup(t,snapshot={}) {
  const previous = globalThis.document, pending = [], errors = {hidden:true,textContent:''};
  const closeButton = {}, cancelButton = {addEventListener(){}}, primaryButton = {};
  const form = {querySelector:s=>s==='[data-cancel]'?cancelButton:primaryButton};
  const listeners = new Map(), controls = new Map();
  const dialog = {
    id:'',open:false,innerHTML:'',opened:0,
    querySelectorAll(){return [];},
    setAttribute(){},addEventListener(name,fn){listeners.set(name,fn);},
    querySelector(selector){return selector==='[aria-label="Close workflow"]'?closeButton:selector==='.form-error'?errors:selector==='form'?form:selector==='[data-database-form]'?null:(controls.get(selector)||controls.set(selector,{}).get(selector));},
    showModal(){this.open=true;this.opened++;},
    close(){this.open=false;listeners.get('close')?.();},
  };
  globalThis.document = {createElement:()=>dialog,body:{append(){}}};
  t.after(()=>{globalThis.document=previous;});
  const ui=nativeUI({api:(url,opts)=>new Promise((resolve,reject)=>pending.push({url,opts,resolve,reject})),getSnapshot:()=>snapshot,refresh:async()=>{},notice(){}});
  return {ui,dialog,pending,errors,controls,close:()=>closeButton.onclick()};
}
for (const method of ['resources','details']) {
  test(`${method}: closing while the read is pending prevents a late reopen`,async t=>{
    const x=setup(t),work=x.ui[method](instance);
    assert.equal(x.pending.length,1);assert.equal(x.dialog.open,true);
    x.close();const oldHTML=x.dialog.innerHTML;
    x.pending[0].resolve(response);await work;
    assert.equal(x.dialog.open,false);assert.equal(x.dialog.opened,1);assert.equal(x.dialog.innerHTML,oldHTML);
  });
  test(`${method}: a newer instance read wins even if the older response arrives last`,async t=>{
    const x=setup(t),old=x.ui[method](instance),current=x.ui[method]({...instance,name:'second'});
    x.pending[1].resolve({...response,description:'Second instance'});await current;
    const currentHTML=x.dialog.innerHTML;
    assert.ok(currentHTML.includes('second'));assert.ok(currentHTML.includes('Second instance'));
    x.pending[0].resolve({...response,description:'Outdated instance'});await old;
    assert.equal(x.dialog.innerHTML,currentHTML);
    if(method==='resources')assert.equal(typeof x.dialog.querySelector('form').onsubmit,'function');
  });
  test(`${method}: a failed old read cannot put an error on a different workflow`,async t=>{
    const x=setup(t),old=x.ui[method](instance),other=method==='resources'?'details':'resources';
    const current=x.ui[other]({...instance,name:'second'});
    x.pending[1].resolve(response);await current;const currentHTML=x.dialog.innerHTML;
    x.pending[0].reject(Error('Old request failed'));await old;
    assert.equal(x.dialog.innerHTML,currentHTML);assert.equal(x.errors.hidden,true);assert.equal(x.errors.textContent,'');
  });
  test(`${method}: a current failure remains visible and a closed failure stays silent`,async t=>{
    const x=setup(t),first=x.ui[method](instance);
    x.pending[0].reject(Error('Current read unavailable'));await first;
    assert.equal(x.errors.hidden,false);assert.equal(x.errors.textContent,'Current read unavailable');
    const next=x.ui[method](instance);x.close();const oldError=x.errors.textContent;
    x.pending[1].reject(Error('Closed request failed'));await next;
    assert.equal(x.dialog.open,false);assert.equal(x.errors.textContent,oldError);
  });
}

test('closing volume inventory while its read is pending prevents a late workflow reopen',async t=>{const x=setup(t,{backups:{data:{sources:[{id:'src',name:'Lab',serverId:'lab',mapping:'matched'}],targets:[]}}}),work=x.ui.volumeBackups();assert.equal(x.pending[0].url,'/api/workspace/protection/volumes/list');x.close();const html=x.dialog.innerHTML;x.pending[0].resolve({volumes:[],archives:[],jobs:[],exports:[]});await work;assert.equal(x.dialog.open,false);assert.equal(x.dialog.innerHTML,html);assert.equal(x.errors.hidden,true);});

 test('volume inventory renders source options and completed archives without a runtime error',async t=>{const x=setup(t,{backups:{data:{sources:[{id:'src',name:'Lab <one>',serverId:'lab',mapping:'matched'}],targets:[]}}}),work=x.ui.volumeBackups();x.pending[0].resolve({volumes:[{name:'data',pool:'btrfs',member:'node',instance:'app',path:'/data'}],archives:[{id:'a',status:'completed',resource:{name:'data',pool:'btrfs',member:'node'},bytes:1024**3}],jobs:[],exports:[]});await work;assert.equal(x.errors.hidden,true,x.errors.textContent);assert.match(x.dialog.innerHTML,/<option value="src" selected>Lab &lt;one&gt;<\/option>/);assert.match(x.dialog.innerHTML,/Review backup/);assert.match(x.dialog.innerHTML,/Review recovery/);assert.match(x.dialog.innerHTML,/1.00 GiB/);});

test('recovery checklist renders data gaps, independent capture warnings and recovery links without write controls',async t=>{
 const snapshot={backups:{data:{sources:[{id:'src',serverId:'lab',mapping:'matched'}]}}},x=setup(t,snapshot),work=x.ui.recoveryChecklist('src','web');assert.equal(x.pending[0].url,'/api/workspace/protection/volumes/recovery-plan');
 x.pending[0].resolve({instance:{name:'web',status:'Running',type:'virtual-machine',member:'node'},checkedAt:'2026-10-20',system:{pool:'pool',candidates:[]},volumes:[{name:'data <disk>',device:'disk1',pool:'pool',member:'node',path:'/data',dependent:false,sharedUses:1,candidates:[],issue:null}],unmanaged:[],warnings:['No coordinated capture']});await work;
 assert.equal(x.errors.hidden,true,x.errors.textContent);assert.match(x.dialog.innerHTML,/No matching verified S3 system-disk record/);assert.match(x.dialog.innerHTML,/Independent disk: requires its own data archive/);assert.match(x.dialog.innerHTML,/data &lt;disk&gt;/);assert.match(x.dialog.innerHTML,/No coordinated capture/);assert.match(x.dialog.innerHTML,/Instance recovery points/);assert.doesNotMatch(x.dialog.innerHTML,/type="submit"|<form/);
});
test('a closed recovery checklist cannot reopen when its inventory read completes',async t=>{const x=setup(t,{backups:{data:{sources:[{id:'src',serverId:'lab',mapping:'matched'}]}}}),work=x.ui.recoveryChecklist('src','web');x.close();const html=x.dialog.innerHTML;x.pending[0].resolve({});await work;assert.equal(x.dialog.open,false);assert.equal(x.dialog.innerHTML,html);});

test('recovery checklist renders verified volume records and historical import tests with escaped names',async t=>{const x=setup(t,{backups:{data:{sources:[{id:'src',serverId:'lab',mapping:'matched'}]}}}),work=x.ui.recoveryChecklist('src','web');x.pending[0].resolve({instance:{name:'web',status:'Running',type:'virtual-machine',member:'node'},checkedAt:'2026-10-20',system:{pool:'pool',candidates:[]},volumes:[{name:'data',device:'disk1',pool:'pool',member:'node',path:'/data',dependent:false,sharedUses:2,candidates:[{kind:'volume',name:'copy <one>',targetName:'Storage & Co',bytes:1024**3,scope:'full',includeSnapshots:true,createdAt:'2026-10-19',verifiedAt:'2026-10-19',importTestAt:'2026-10-20'}]}],unmanaged:[],warnings:[]});await work;assert.equal(x.errors.hidden,true,x.errors.textContent);assert.match(x.dialog.innerHTML,/copy &lt;one&gt;/);assert.match(x.dialog.innerHTML,/Storage &amp; Co/);assert.match(x.dialog.innerHTML,/Custom data volume/);assert.match(x.dialog.innerHTML,/Volume import test recorded/);assert.match(x.dialog.innerHTML,/Shared volume/);});

test('S3 recovery points offer explicit device-isolated recovery only when supported',async t=>{
 const data={sources:[{id:'src',name:'Lab',serverId:'lab'}],recoveryDestinationSelection:true,isolatedSystemRestore:true},x=setup(t,{backups:{data}}),work=x.ui.recoveryPoints('src','web');x.pending[0].resolve({total:2,nextOffset:null,points:[{name:'remote <copy>',location:'s3',targetId:'s3',bytes:7},{name:'local',location:'local',bytes:7}]});x.pending[1].resolve([{sourceId:'src',instance:'web',backupName:'remote <copy>',status:'completed',outcome:'passed',startedAt:'2026-11-16T02:00:00Z',finishedAt:'2026-11-16T02:04:00Z'}]);await work;assert.equal(x.errors.hidden,true,x.errors.textContent);assert.match(x.dialog.innerHTML,/Drill passed/);assert.match(x.dialog.innerHTML,/data-drill-backup="remote &lt;copy&gt;"/);assert.equal((x.dialog.innerHTML.match(/Restore not verified/g)||[]).length,1);assert.match(x.dialog.innerHTML,/data-isolated-backup="remote &lt;copy&gt;"/);assert.doesNotMatch(x.dialog.innerHTML,/data-isolated-backup="local"/);assert.match(x.dialog.innerHTML,/Restore as new/);
});

test('assembly review renders legacy identity gaps and never offers an attachment or start action',async t=>{const x=setup(t,{backups:{data:{sources:[{id:'src',serverId:'lab'}]}}}),work=x.ui.recoveryAssembly('job','src');assert.equal(x.pending[0].url,'/api/workspace/protection/volumes/assembly-review');x.pending[0].resolve({checkedAt:'2026-10-20',reviewOnly:true,system:{name:'copy <one>',status:'Stopped',checks:{isolated:true}},archive:{name:'root',createdAt:'2026-10-20'},inventoryKnown:true,volumes:[{device:'data',candidates:[{name:'data-copy',originalVolume:'data',path:'/data',createdAt:'2026-10-19',sharedConsumers:1,restored:[{name:'old-copy',pool:'pool',member:'node',checks:{identity:false,unattached:true},issue:'Older import has no marker.'}]}]}],warnings:['Independent captures']});await work;assert.equal(x.errors.hidden,true,x.errors.textContent);assert.match(x.dialog.innerHTML,/copy &lt;one&gt;/);assert.match(x.dialog.innerHTML,/Older import has no marker/);assert.match(x.dialog.innerHTML,/Unconfirmed/);assert.doesNotMatch(x.dialog.innerHTML,/<form|data-attach|data-start/);});
test('closing an assembly review prevents a late response from reopening the dialog',async t=>{const x=setup(t,{backups:{data:{sources:[{id:'src',serverId:'lab'}]}}}),work=x.ui.recoveryAssembly('job','src');x.close();const html=x.dialog.innerHTML;x.pending[0].resolve({});await work;assert.equal(x.dialog.open,false);assert.equal(x.dialog.innerHTML,html);});

test('attachment review shows server-derived path, acknowledgement and exact system confirmation without editable device fields',async t=>{const x=setup(t,{backups:{data:{sources:[{id:'src',serverId:'lab'}]}}}),work=x.ui.attachRecoveredDisk('root','src','volume','data');assert.equal(x.pending[0].url,'/api/workspace/protection/volumes/attach-preview');x.pending[0].resolve({system:'copy',volume:'data-copy',pool:'pool',member:'node',device:'data',path:'/mnt/data',systemCapturedAt:'2026-10-20',dataCapturedAt:'2026-10-19',warnings:['Independent captures'],revision:'r'});await work;assert.equal(x.errors.hidden,true,x.errors.textContent);assert.match(x.dialog.innerHTML,/Attach read-only data/);assert.match(x.dialog.innerHTML,/acknowledgeIndependentData/);assert.match(x.dialog.innerHTML,/Confirm recovered system name/);assert.match(x.dialog.innerHTML,/network stays disabled/);assert.doesNotMatch(x.dialog.innerHTML,/name="path"|name="readonly"|name="source"/);});
test('a closed attachment review cannot reopen after its metadata response arrives',async t=>{const x=setup(t,{backups:{data:{sources:[{id:'src',serverId:'lab'}]}}}),work=x.ui.attachRecoveredDisk('root','src','volume','data');x.close();const html=x.dialog.innerHTML;x.pending[0].resolve({});await work;assert.equal(x.dialog.innerHTML,html);assert.equal(x.dialog.open,false);});


test('database archive guidance separates export integrity from usable application recovery',async t=>{
 const snapshot={backups:{data:{sources:[{id:'src',name:'Lab',serverId:'lab',mapping:'matched'}],targets:[]}}};
 const x=setup(t,snapshot),work=x.ui.databaseBackups();assert.equal(x.pending[0].url,'/api/workspace/protection/volumes/database-list');
 x.pending[0].resolve({instances:[],exports:[],archives:[{instance:'notes <one>',database:'db',status:'completed',bytes:1024,postgresVersion:'17',createdAt:'2026-10-22',key:'private/<dump>',sha256:'hash'}]});await work;
 assert.equal(x.errors.hidden,true,x.errors.textContent);assert.match(x.dialog.innerHTML,/notes &lt;one&gt;/);assert.match(x.dialog.innerHTML,/private\/&lt;dump&gt;/);
 assert.match(x.dialog.innerHTML,/Discover S3 database archives/);assert.match(x.dialog.innerHTML,/<summary>Recovery checklist<\/summary>/);assert.match(x.dialog.innerHTML,/empty test database/);assert.match(x.dialog.innerHTML,/encryption passwords or keys/);assert.match(x.dialog.innerHTML,/does not validate decryption of this database archive/);assert.match(x.dialog.innerHTML,/does not record a recovery pass/);assert.match(x.dialog.innerHTML,/Application restore untested/);
 assert.equal(x.pending.length,1);
});
test('an incomplete database export never presents its dump as ready for a recovery test',async t=>{
 const x=setup(t,{backups:{data:{sources:[{id:'src',name:'Lab',serverId:'lab',mapping:'matched'}],targets:[]}}}),work=x.ui.databaseBackups();
 x.pending[0].resolve({instances:[],exports:[],archives:[{instance:'notes',database:'db',status:'needs-review'}]});await work;
 assert.equal(x.errors.hidden,true,x.errors.textContent);assert.doesNotMatch(x.dialog.innerHTML,/<summary>Recovery checklist|<label>S3 object/);assert.match(x.dialog.innerHTML,/Inspect incomplete exports/);
});

test('database discovery opens an explicit destination review without dispatching or claiming full verification',async t=>{
 const x=setup(t,{backups:{data:{sources:[{id:'src',name:'Lab',serverId:'lab',mapping:'matched'}],targets:[{id:'target',name:'S3 <lab>',type:'s3'}]}}}),work=x.ui.databaseBackups();x.pending[0].resolve({instances:[],exports:[],archives:[{instance:'app',database:'db',status:'completed',discovered:true,originalSourceId:'old <source>'}]});await work;
 assert.match(x.dialog.innerHTML,/original source old &lt;source&gt;/);x.controls.get('[data-database-discover]').onclick();assert.match(x.dialog.innerHTML,/Discover database archives/);assert.match(x.dialog.innerHTML,/S3 &lt;lab&gt;/);assert.match(x.dialog.innerHTML,/does not download and rehash/);assert.match(x.dialog.innerHTML,/20,000 objects and 1,000 manifests/);assert.equal(x.pending.length,1);
});

test('Create backup starts from the instance schedule (docker-host: system disk only, S3 only)',async t=>{
  const backups={data:{directS3:true,sources:[{id:'src',serverId:'lab',mapping:'matched'}],targets:[{id:'f56',name:'RustFS',type:'s3'},{id:'nas',name:'NAS',type:'smb'}],
    schedules:[{sourceId:'src',instance:'first',scope:'system',includeSnapshots:false,destinationMode:'s3',targetId:'f56',archiveLimitGiB:200}]}};
  const x=setup(t,{backups});x.ui.backup(instance);
  const h=x.dialog.innerHTML;
  assert.match(h,/Preset from this instance/);
  assert.match(h,/<option value="system" selected>System disk only/);
  assert.doesNotMatch(h,/<option value="full" selected>/);
  assert.match(h,/<option value="false" selected>Current instance only/);
  assert.match(h,/<option value="s3:f56" selected>S3 only — RustFS/);
  assert.match(h,/name="archiveLimitGiB" value="200"/);
});

test('Create backup without a schedule keeps the old defaults; a schedule naming a missing target falls back to local',async t=>{
  const base={directS3:true,sources:[{id:'src',serverId:'lab',mapping:'matched'}],targets:[{id:'f56',name:'RustFS',type:'s3'}]};
  let x=setup(t,{backups:{data:{...base,schedules:[]}}});x.ui.backup(instance);
  assert.doesNotMatch(x.dialog.innerHTML,/Preset from/);
  for(const v of ['full','true','local'])assert.match(x.dialog.innerHTML,new RegExp(`<option value="${v}" selected>`));
  assert.equal((x.dialog.innerHTML.match(/ selected>/g)||[]).length,3);
  x=setup(t,{backups:{data:{...base,schedules:[{sourceId:'src',instance:'first',scope:'system',destinationMode:'s3',targetId:'gone'}]}}});x.ui.backup(instance);
  assert.match(x.dialog.innerHTML,/<option value="local" selected>/);
  assert.match(x.dialog.innerHTML,/name="archiveLimitGiB" value=""/);
});


test('an interrupted run is inspected first, then recorded as reviewed with the inspected revision',async t=>{
  const run={id:'0499db6c-1971-4dbf-8111-da0f132ce8b1',interrupted:true,status:'running',serverId:'lab',sourceId:'src',instance:'docker-host',sourceName:'incus-lab'};
  const x=setup(t,{backups:{data:{runs:[run]}}});
  const previous=globalThis.FormData;t.after(()=>{globalThis.FormData=previous;});
  globalThis.FormData=class{get(k){return {confirmName:'docker-host',note:'incus operation list empty on incus-lab02'}[k];}};
  const work=x.ui.reviewRun(run.id);
  assert.match(x.dialog.innerHTML,/Checking the source/);
  assert.equal(x.pending[0].url,'/api/workspace/protection/backups/inspect-run');
  assert.deepEqual(JSON.parse(x.pending[0].opts.body),{serverId:'lab',sourceId:'src',instance:'docker-host',runId:run.id});
  x.pending[0].resolve({id:run.id,recordedStatus:'running',startedAt:'2026-10-02T14:36:12.196Z',revision:'rev-1'});await work;
  assert.match(x.dialog.innerHTML,/Record review/);
  assert.match(x.dialog.innerHTML,/outcome stays unknown, nothing is retried or deleted/);
  const form=x.dialog.querySelector('form');form.querySelector=()=>({disabled:false,isConnected:true,addEventListener(){}});
  const submitted=form.onsubmit({preventDefault(){}});
  await new Promise(r=>setImmediate(r));
  assert.equal(x.pending[1].url,'/api/workspace/protection/backups/review-run');
  const body=JSON.parse(x.pending[1].opts.body);
  assert.equal(body.revision,'rev-1');assert.equal(body.confirmName,'docker-host');assert.equal(body.runId,run.id);
  assert.match(body.requestId,/^[-a-f0-9]{36}$/);
  x.pending[1].resolve({reviewed:true});await submitted;
});

test('a run that is no longer interrupted is not offered for review',async t=>{
  const x=setup(t,{backups:{data:{runs:[{id:'r1',interrupted:false,status:'success',serverId:'lab'}]}}});
  await x.ui.reviewRun('r1');
  assert.match(x.dialog.innerHTML,/no longer an unconfirmed interrupted run/);
  assert.equal(x.pending.length,0);
});

test('a needs-review run is inspected, then cancelled with the inspected revision; the lock it held is shown',async t=>{
  const run={id:'0499db6c-1971-4dbf-8111-da0f132ce8b2',interrupted:false,status:'needs-review',serverId:'lab',sourceId:'src',instance:'docker-host',sourceName:'incus-lab'};
  const x=setup(t,{backups:{data:{runs:[run]}}});
  const previous=globalThis.FormData;t.after(()=>{globalThis.FormData=previous;});
  globalThis.FormData=class{get(k){return {confirmName:'docker-host',note:'incus operation list is empty; export never finished'}[k];}};
  const work=x.ui.cancelRun(run.id);
  assert.match(x.dialog.innerHTML,/Checking the source/);
  assert.equal(x.pending[0].url,'/api/workspace/protection/backups/inspect-cancel');
  assert.deepEqual(JSON.parse(x.pending[0].opts.body),{serverId:'lab',sourceId:'src',instance:'docker-host',runId:run.id});
  x.pending[0].resolve({id:run.id,recordedStatus:'needs-review',interrupted:false,startedAt:'2026-11-20T02:00:00.000Z',safetyReason:'Export outcome needs inspection; further exports are blocked',revision:'rev-c',lock:{state:'this-instance',startedAt:'2026-11-20T02:00:05.000Z'}});await work;
  assert.match(x.dialog.innerHTML,/Cancelling releases it, so queued and scheduled backups can run again/);
  assert.match(x.dialog.innerHTML,/Nothing is deleted or retried/);
  assert.match(x.dialog.innerHTML,/data-cancel>Keep run</);
  const form=x.dialog.querySelector('form');form.querySelector=()=>({disabled:false,isConnected:true,addEventListener(){}});
  const submitted=form.onsubmit({preventDefault(){}});
  await new Promise(r=>setImmediate(r));
  assert.equal(x.pending[1].url,'/api/workspace/protection/backups/cancel-run');
  const body=JSON.parse(x.pending[1].opts.body);
  assert.deepEqual([body.revision,body.confirmName,body.runId],['rev-c','docker-host',run.id]);
  assert.match(body.requestId,/^[-a-f0-9]{36}$/);
  x.pending[1].resolve({status:'cancelled',lockReleased:true});await submitted;
});

test('a run that no longer needs review is not offered for cancelling',async t=>{
  const x=setup(t,{backups:{data:{runs:[{id:'r1',status:'cancelled',serverId:'lab'}]}}});
  await x.ui.cancelRun('r1');
  assert.match(x.dialog.innerHTML,/can no longer be cancelled here/);
  assert.equal(x.pending.length,0);
});
