import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import request from 'supertest';
import {integration} from './_integration.js';
import {createApp} from '../app.js';
import {createDisplayKeys} from '../lib/displayKeys.js';

async function dir(t){const d=await mkdtemp(join(tmpdir(),'display-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;}

test('display keys are stored hashed, shown once, validated and revocable',async t=>{
 const d=await dir(t);let now=Date.parse('2026-11-20T10:00:00Z');const keys=createDisplayKeys(d,{clock:()=>now});
 const a=await keys.create('Lab TV','alice');
 assert.match(a.key,/^[A-Za-z0-9_-]{43}$/);assert.equal(a.name,'Lab TV');
 const stored=await readFile(join(d,'display-keys.json'),'utf8');assert.ok(!stored.includes(a.key),'the key itself is never stored');
 assert.equal((await keys.list())[0].key,undefined);
 assert.equal((await keys.verify(a.key)).id,a.id);assert.equal(await keys.verify(a.key+'x'),null);assert.equal(await keys.verify(''),null);
 await assert.rejects(keys.create('lab tv','alice'),/already exists/);await assert.rejects(keys.create('<x>','alice'),/Display name/);
 await keys.touch(a.id);const first=(await keys.list())[0].lastUsedAt;assert.ok(first);
 now+=60000;await keys.touch(a.id);assert.equal((await keys.list())[0].lastUsedAt,first,'last use is saved at most every 10 minutes');
 assert.equal(await keys.revoke(a.id),true);assert.equal(await keys.verify(a.key),null);assert.equal(await keys.revoke(a.id),false);
});

function control(roles){return {login:async(u)=>{if(!roles[u])throw Object.assign(new Error('no'),{status:401});return {username:u,role:roles[u]};},request:async()=>{}};}
async function setup(t,{displayRole='viewer'}={}){
 const dataDir=await dir(t),calls=[];
 const roles={alice:'admin',wall:displayRole};
 const factory=()=>{let who=null;return {login:async(u,p)=>{if(!roles[u]||p!=='pw')throw Object.assign(new Error('no'),{status:401});who=u;return {username:u,role:roles[u]};},request:async(path,opts={})=>{calls.push(`${who} ${opts.method||'GET'} ${path}`);if(path==='/api/me')return {username:who,role:roles[who]};if(path==='/api/servers')return [];if(path==='/api/alerts')return {active:[]};return [];}};};
 const config={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{},dataDir,displayUsername:'wall',displayPassword:'pw'};
 const make=()=>{const app=createApp(config,{clientFactory:factory});return app;};
 const app=make();await app.locals.native.ready;
 const admin=request.agent(app);await admin.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 return {app,make,admin,calls};
}

integration('an administrator creates a display link; the screen sees only the wall data, read-only',async t=>{
 const x=await setup(t);
 const list=(await x.admin.get('/api/workspace/display-keys').expect(200)).body;assert.equal(list.configured,true);assert.deepEqual(list.keys,[]);
 const k=(await x.admin.post('/api/workspace/display-keys').send({name:'Lab TV'}).expect(201)).body;
 const screen=request.agent(x.app);
 await screen.post('/api/display/session').send({key:'wrong-key-wrong-key-wrong-key'}).expect(401);
 assert.deepEqual((await screen.post('/api/display/session').send({key:k.key}).expect(200)).body,{name:'Lab TV'});
 const me=(await screen.get('/api/auth/me').expect(200)).body;assert.deepEqual(me.display,{name:'Lab TV'});assert.equal(me.role,'viewer');assert.equal(me.username,'wall');
 const d=(await screen.get('/api/dashboard').expect(200)).body;assert.equal(d.readOnly,true);
 assert.ok(x.calls.some(c=>c.startsWith('wall GET /api/servers')),'the wall data is read with the display account');
 for(const [m,p] of [['get','/api/workspace/connections'],['get','/api/workspace/display-keys'],['post','/api/workspace/settings'],['get','/api/workspace/hosts']])await screen[m](p).send({}).expect(403);
 assert.ok((await x.admin.get('/api/workspace/display-keys').expect(200)).body.keys[0].lastUsedAt);
 // Survives a Dashboard restart: a new app instance with the same data accepts the cookie.
 const restarted=x.make();await restarted.locals.native.ready;
 const again=request.agent(restarted);again.jar.setCookies(screen.jar.getCookies({domain:'127.0.0.1',path:'/',secure:false,script:false}));
 assert.equal((await again.get('/api/auth/me').expect(200)).body.display.name,'Lab TV');
 // Revoking signs the screen out.
 await x.admin.delete('/api/workspace/display-keys/'+k.id).expect(200);
 assert.match((await screen.get('/api/dashboard').expect(401)).body.error,/revoked/);
});

integration('an administrator account cannot be used as the display account, and setup is required',async t=>{
 const x=await setup(t,{displayRole:'admin'});
 const k=(await x.admin.post('/api/workspace/display-keys').send({name:'TV'}).expect(201)).body;
 const screen=request.agent(x.app);await screen.post('/api/display/session').send({key:k.key}).expect(200);
 assert.match((await screen.get('/api/dashboard').expect(503)).body.error,/must not be an administrator/);
 const dataDir=await dir(t),bare=createApp({sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{},dataDir},{clientFactory:()=>control({alice:'admin'})});await bare.locals.native.ready;
 await request(bare).post('/api/display/session').send({key:'x'.repeat(43)}).expect(503);
});
