import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseMetadata,createReleaseReader} from '../lib/releases.js';
import {renderReleaseRows} from '../public/workspace/releases-ui.js';
const meta=(app,revision='a'.repeat(40),paletteSha256='b'.repeat(64))=>({schemaVersion:1,app,version:'1.2.3',revision,paletteSha256,builtAt:'2026-11-16T00:00:00Z',secret:'must-not-copy'});
test('release metadata validates identity and omits non-public fields',()=>{
 const r=releaseMetadata(meta('app'),'app');assert.equal(r.revision,'a'.repeat(40));assert.ok(!JSON.stringify(r).includes('must-not-copy'));
 assert.throws(()=>releaseMetadata(meta('other'),'app'),e=>e.code==='wrong-app');assert.throws(()=>releaseMetadata({...meta('app'),revision:'short'},'app'));assert.throws(()=>releaseMetadata({...meta('app'),paletteSha256:'bad'},'app'));
 assert.equal(releaseMetadata(meta('app',null,null),'app').revision,null);
});
test('health, missing metadata, wrong-app responses and unconfigured services are separate',async()=>{
 const reader=createReleaseReader({readLocal:()=>meta('dashboard'),targets:[{id:'dashboard',name:'Dashboard',app:'dashboard'},{id:'old',name:'Old',app:'old',request:()=>async p=>{if(p==='/healthz')return {ok:true,version:'0.1.0'};throw Error('secret failure');}},{id:'wrong',name:'Wrong',app:'wrong',request:()=>async p=>p==='/healthz'?{ok:true,app:'unexpected'}:meta('unexpected')},{id:'missing',name:'Missing',app:'missing',request:()=>null}]});
 const r=await reader.get({});assert.equal(r.apps[1].health,'ok');assert.equal(r.apps[1].metadata,'unavailable');assert.equal(r.apps[1].version,'0.1.0');assert.equal(r.apps[2].metadata,'unexpected-app');assert.equal(r.apps[2].revision,null);assert.equal(r.apps[3].health,'unconfigured');assert.ok(!JSON.stringify(r).includes('secret'));
});
test('session caches coalesce reads and refresh after TTL or explicit refresh',async()=>{
 let now=1,calls=0;const reader=createReleaseReader({clock:()=>now,targets:[{id:'app',name:'App',app:'app',request:()=>async p=>{calls++;return p==='/healthz'?{ok:true}:meta('app');}}]}),s={};
 await Promise.all([reader.get(s),reader.get(s)]);assert.equal(calls,2);await reader.get(s);assert.equal(calls,2);now+=30001;await reader.get(s);assert.equal(calls,4);await reader.get(s,{force:true});assert.equal(calls,6);await reader.get({});assert.equal(calls,8);
});
test('release comparisons are explicit and unknown metadata never becomes a match',()=>{
 const data={paletteReference:'b'.repeat(64),apps:[{id:'a',name:'<script>bad</script>',health:'ok',metadata:'available',...releaseMetadata(meta('a'),'a')},{id:'b',name:'B',health:'ok',metadata:'available',...releaseMetadata(meta('b','c'.repeat(40),'d'.repeat(64)),'b')},{id:'old',name:'Old',health:'ok',metadata:'unavailable',revision:null,paletteSha256:null}]};
 const normal=renderReleaseRows(data);assert.match(normal,/No target selected/);assert.ok(!normal.includes('Differs from target'));assert.ok(!normal.includes('<script>'));assert.match(normal,/&lt;script&gt;/);
 const selected=renderReleaseRows(data,'a'.repeat(40));assert.match(selected,/Matches target/);assert.match(selected,/Differs from target/);assert.match(selected,/Differs from Dashboard/);assert.match(selected,/Unknown/);
});
