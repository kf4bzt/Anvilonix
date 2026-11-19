import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,stat} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkspaceSettings,validLabName} from '../lib/workspaceSettings.js';

test('the lab name is validated, saved atomically with private permissions and read back',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ws-settings-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const s=createWorkspaceSettings(dir);
 assert.deepEqual(await s.get(),{labName:''});
 assert.deepEqual(await s.update({labName:"  Tim's Sec Lab "}),{labName:"Tim's Sec Lab"});
 assert.equal(JSON.parse(await readFile(join(dir,'workspace-settings.json'),'utf8')).labName,"Tim's Sec Lab");
 assert.equal((await stat(join(dir,'workspace-settings.json'))).mode&0o777,0o600);
 assert.deepEqual(await createWorkspaceSettings(dir).get(),{labName:"Tim's Sec Lab"});
 assert.deepEqual(await s.update({labName:''}),{labName:''});
 for(const bad of ['<script>','x'.repeat(41),' ','a\nb',42])assert.throws(()=>validLabName(bad),/Lab name/);
});

test('every Dashboard release has a "What\'s new" entry',()=>{
 const version=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
 const log=JSON.parse(readFileSync(new URL('../public/workspace/changelog.json',import.meta.url),'utf8'));
 const entry=log.find(e=>e.version===version);
 assert.ok(entry,`public/workspace/changelog.json needs an entry for ${version}`);
 assert.ok(entry.items.length>0&&entry.items.every(i=>typeof i==='string'&&i.length<=300));
 assert.deepEqual(log.map(e=>e.version),[...log.map(e=>e.version)].sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})),'newest first');
});

import request from 'supertest';
import {integration} from './_integration.js';
import {createApp} from '../app.js';
integration('everyone signed in sees the lab name with the overview; only administrators change it',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'ws-app-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 let role='admin';
 const control={login:async()=>({username:'alice',role}),request:async(path)=>{if(path==='/api/me')return {username:'alice',role};if(path==='/api/servers')return [];if(path==='/api/alerts')return {active:[]};return [];}};
 const app=createApp({sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{},dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;
 await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 await agent.put('/api/workspace/settings').send({labName:'<x>'}).expect(400);
 assert.deepEqual((await agent.put('/api/workspace/settings').send({labName:'Home lab'}).expect(200)).body,{labName:'Home lab'});
 const d=(await agent.get('/api/dashboard').expect(200)).body;assert.equal(d.workspace.labName,'Home lab');assert.match(d.version,/^\d+\.\d+\.\d+/);
 role='viewer';
 await agent.put('/api/workspace/settings').send({labName:'Mine'}).expect(403);
 const v=(await agent.get('/api/dashboard').expect(200)).body;assert.equal(v.readOnly,true);assert.equal(v.workspace.labName,'Home lab');
});
