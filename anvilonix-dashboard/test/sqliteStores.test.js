import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {createStores} from '../lib/modules/deploy/deploymentStore.js';
const hasSqlite=(()=>{try{createRequire(import.meta.url)('node:sqlite');return true;}catch{return false;}})();
const sqlite=hasSqlite?test:test.skip;
const exists=p=>access(p).then(()=>true,()=>false);
sqlite('JSON history is imported once, kept as .migrated, and never overwrites existing rows',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'stores-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'operations.json'),JSON.stringify([{id:'a',status:'running'},{id:'b',status:'done'}]));
  let s=createStores(dir,'sqlite');assert.deepEqual((await s.jobs.list()).map(r=>r.id).sort(),['a','b']);
  assert.equal(await exists(join(dir,'operations.json')),false);assert.equal(await exists(join(dir,'operations.json.migrated')),true);
  await s.jobs.update('a',{status:'needs-attention'});
  await writeFile(join(dir,'operations.json'),JSON.stringify([{id:'z',status:'stale'}]));
  s=createStores(dir,'sqlite');assert.equal((await s.jobs.get('a')).status,'needs-attention');assert.equal(await s.jobs.get('z'),null);
});
sqlite('a corrupt JSON file is refused, not erased',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'stores-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'deployments.json'),'{not json');
  assert.throws(()=>createStores(dir,'sqlite'));assert.equal(await exists(join(dir,'deployments.json')),true);
});
sqlite('stores keep the JSON store semantics: guarded updates, removal, duplicate ids and ordering',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'stores-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const {deployments:d,jobs:j}=createStores(dir,'sqlite');
  await d.add({id:'1',status:'queued',deployedAt:'2026-01-01'});await d.add({id:'2',status:'queued',deployedAt:'2026-02-01'});
  assert.deepEqual((await d.list()).map(r=>r.id),['2','1']);
  assert.equal(await d.update('1',{status:'x'},{statuses:['running']}),null);assert.equal((await d.get('1')).status,'queued');
  assert.equal((await d.update('1',{status:'running'},{statuses:['queued']})).status,'running');assert.equal(await d.update('nope',{}),null);
  await assert.rejects(()=>d.add({id:'1'}));assert.equal(await d.remove('1'),true);assert.equal(await d.remove('1'),false);
  assert.equal((await j.list()).length,0);
});

test('the default is the JSON stores, so the nightly state backup keeps seeing only JSON files',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'stores-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const s=createStores(dir,undefined);await s.jobs.add({id:'a'});assert.equal(await exists(join(dir,'workspace.db')),false);assert.equal(await exists(join(dir,'operations.json')),true);
});
