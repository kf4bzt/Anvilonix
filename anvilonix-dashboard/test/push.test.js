import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {integration} from './_integration.js';
import {createApp} from '../app.js';
import {deviceName,unsupportedReason} from '../public/workspace/push-ui.js';

test('the device name is guessed from the browser, and a browser without push is told why',()=>{
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36'),'Android phone');
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)'),'iPhone');
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'),'Windows PC');
  assert.equal(deviceName(''),'This device');
  const full={isSecureContext:true,navigator:{serviceWorker:{}},PushManager:function(){},Notification:function(){}};
  assert.equal(unsupportedReason(full),null);
  assert.match(unsupportedReason({...full,isSecureContext:false}),/over HTTPS/);
  assert.match(unsupportedReason({...full,PushManager:undefined,userAgent:'(iPhone; CPU iPhone OS 18_1)'}),/Add to Home Screen/);
  assert.match(unsupportedReason({...full,PushManager:undefined,userAgent:'Firefox'}),/cannot receive push/);
});

integration('push routes: forwarded to Control as the signed-in person, only the listed fields, errors explained',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'push-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const log=[];let status=null;
  const c={login:async()=>({username:'alice',role:'admin'}),request:async(p,o={})=>{log.push([o.method||'GET',p,o.body?JSON.parse(o.body):null]);
    if(p==='/api/me')return {username:'alice',role:'admin'};
    if(status)throw Object.assign(new Error('x'),{status,upstreamMessage:status===409?'At most 10 devices per person; remove one first':status===502?'Push service answered HTTP 410':undefined});
    if(p==='/api/push')return {publicKey:'K',devices:[]};
    return {ok:true};}};
  const agent=request.agent(createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',dataDir,apps:{}},{clientFactory:()=>c}));
  await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  assert.equal((await agent.get('/api/workspace/push').expect(200)).body.publicKey,'K');
  await agent.post('/api/workspace/push/devices').send({endpoint:'https://fcm.googleapis.com/x'}).expect(400);
  await agent.post('/api/workspace/push/devices').send({endpoint:'https://fcm.googleapis.com/x',keys:{p256dh:'P',auth:'A',extra:'dropped'},label:'Pixel',minSeverity:'warning',username:'mallory'}).expect(201);
  // Only the listed fields go through (no username: Control uses the signed-in person). Over
  // plain HTTP there is no https origin to give as the VAPID contact.
  assert.deepEqual(log.at(-1),['POST','/api/push/devices',{endpoint:'https://fcm.googleapis.com/x',keys:{p256dh:'P',auth:'A'},label:'Pixel',minSeverity:'warning'}]);
  await agent.delete('/api/workspace/push/devices/../../api/tokens').expect(404);
  await agent.delete('/api/workspace/push/devices/nothex').expect(400);
  await agent.delete('/api/workspace/push/devices/0123456789abcdef').expect(200);
  assert.deepEqual(log.at(-1).slice(0,2),['DELETE','/api/push/devices/0123456789abcdef']);
  await agent.post('/api/workspace/push/devices/0123456789abcdef/test').expect(200);
  status=404;assert.match((await agent.get('/api/workspace/push').expect(409)).body.error,/Update Incus Control to 0\.2\.0-alpha\.72/);
  status=403;assert.match((await agent.get('/api/workspace/push').expect(403)).body.error,/operator or admin/);
  status=409;assert.match((await agent.post('/api/workspace/push/devices').send({endpoint:'e',keys:{p256dh:'P',auth:'A'}}).expect(409)).body.error,/At most 10 devices/);
  status=502;assert.match((await agent.post('/api/workspace/push/devices/0123456789abcdef/test').expect(502)).body.error,/Test not delivered: Push service answered HTTP 410/);
});
