import test from 'node:test';import assert from 'node:assert/strict';import express from 'express';import request from 'supertest';import {createProtectionRouter} from '../lib/protection.js';
test('database discovery forwards through the existing verified source binding and strips injected authority',async()=>{
 const source={id:'src',name:'Lab',type:'incus',apiUrl:'https://cluster:8443',fingerprint:'aabb'};let sent;
 const app=express();app.use(express.json());app.use((req,res,next)=>{req.dashboard={control:{request:async()=>[{id:'server',apiUrl:source.apiUrl,fingerprint:'aa:bb'}]}};next();});app.use(createProtectionRouter({getBackups:()=>({request:async()=>({sources:[source]})}),volumeRequest:async(identity,action,body)=>{sent={action,body};return {added:1,skipped:0};}}));
 const b={sourceId:'src',serverId:'server',targetId:'s3',code:'forged',expectedSource:{apiUrl:'attacker'},secret:'do-not-forward'};
 await request(app).post('/volumes/database-discover').send({...b,serverId:'wrong'}).expect(409);assert.equal(sent,undefined);
 const out=await request(app).post('/volumes/database-discover').send(b).expect(200);assert.equal(out.body.added,1);assert.equal(sent.action,'database-discover');assert.equal(sent.body.targetId,'s3');assert.equal(sent.body.code,undefined);assert.equal(sent.body.secret,undefined);assert.equal(sent.body.expectedSource.apiUrl,source.apiUrl);
});
