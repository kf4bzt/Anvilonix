import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {integration} from './_integration.js';
import {secondFactor,qrRows,statusView,codesView} from '../lib/twoFactor.js';
import {createApp} from '../app.js';

test('the second factor is a 6-digit code or a recovery code, nothing else',()=>{
  assert.deepEqual(secondFactor({code:'123 456'}),{code:'123456'});
  assert.deepEqual(secondFactor({recoveryCode:' abcde-fghij '}),{recoveryCode:'abcde-fghij'});
  assert.deepEqual(secondFactor({}),{});
  for(const bad of [{code:'12345'},{code:'12a456'},{recoveryCode:'ABCDE-FGHI1'},{recoveryCode:'x'.repeat(40)}])assert.throws(()=>secondFactor(bad),e=>e.statusCode===400);
});

test('setup QR rows come only from an otpauth link; responses are narrowed',()=>{
  const rows=qrRows('otpauth://totp/Anvilonix%3Aalice?secret=JBSWY3DPEHPK3PXP&issuer=Anvilonix');
  assert.ok(rows.length>=21&&rows.every(r=>r.length===rows.length&&/^[01]+$/.test(r)));
  assert.equal(rows[0].slice(0,7),'1111111'); // finder pattern
  assert.throws(()=>qrRows('https://evil.test/'),e=>e.statusCode===502);
  assert.deepEqual(statusView({available:true,enabled:true,enabledAt:'2026-11-20T10:00:00Z',recoveryCodesLeft:4,secretEnc:'x'}),{available:true,enabled:true,enabledAt:'2026-11-20T10:00:00Z',recoveryCodesLeft:4});
  assert.deepEqual(codesView(['ABCDE-FGHIJ','<b>','abcde-fghij']),['ABCDE-FGHIJ']);
});

function app(){
  const logins=[];
  const control={login:async(username,password,second={})=>{logins.push(second);if(password!=='pw')throw Object.assign(new Error('u'),{status:401,upstreamMessage:'invalid username or password'});
      if(!second.code&&!second.recoveryCode)throw Object.assign(new Error('u'),{status:401,upstreamMessage:'two-factor code required'});
      if(second.code!=='123456')throw Object.assign(new Error('u'),{status:401,upstreamMessage:'invalid two-factor code'});
      return {username:'alice',role:'admin'};},
    request:async(p,o={})=>{if(p==='/api/me')return {username:'alice',role:'admin'};if(p==='/api/me/2fa/setup')return {secret:'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',uri:'otpauth://totp/Anvilonix%3Aalice?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'};
      if(p==='/api/me/2fa/enable'){const b=JSON.parse(o.body);if(b.code!=='123456')throw Object.assign(new Error('x'),{status:400,upstreamMessage:'that code does not match'});return {ok:true,recoveryCodes:['ABCDE-FGHIJ'],secret:'leak?'};}
      if(p==='/api/me/2fa')return {available:true,enabled:false};return [];}};
  return {logins,app:createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',apps:{}},{clientFactory:()=>control})};
}

integration('sign-in passes the code to Control; asking for it is not a failed attempt, a wrong code is',async()=>{
  const {app:a,logins}=app();
  for(let i=0;i<10;i++){const r=await request(a).post('/api/auth/login').send({username:'alice',password:'pw'});assert.equal(r.status,401);assert.equal(r.body.twoFactorRequired,true);}
  const wrong=await request(a).post('/api/auth/login').send({username:'alice',password:'pw',code:'000000'});
  assert.deepEqual([wrong.status,wrong.body.twoFactorRequired],[401,true]);
  assert.equal((await request(a).post('/api/auth/login').send({username:'alice',password:'pw',code:'12'})).status,400);
  const ok=request.agent(a);
  assert.equal((await ok.post('/api/auth/login').send({username:'alice',password:'pw',code:'123456'})).status,200);
  assert.deepEqual(logins.at(-1),{code:'123456'});
  for(let i=0;i<8;i++)await request(a).post('/api/auth/login').send({username:'alice',password:'pw',code:'000000'});
  assert.equal((await request(a).post('/api/auth/login').send({username:'alice',password:'pw',code:'123456'})).status,429);
});

integration('account routes: setup returns the key and QR rows, enable returns only recovery codes',async()=>{
  const {app:a}=app(),agent=request.agent(a);
  await agent.post('/api/auth/login').send({username:'alice',password:'pw',code:'123456'}).expect(200);
  assert.deepEqual((await agent.get('/api/auth/2fa').expect(200)).body,{available:true,enabled:false,enabledAt:null,recoveryCodesLeft:null});
  const setup=(await agent.post('/api/auth/2fa/setup').send({currentPassword:'pw'}).expect(200)).body;
  assert.equal(setup.secret,'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');assert.ok(Array.isArray(setup.qr));assert.equal(setup.uri,undefined);
  assert.equal((await agent.post('/api/auth/2fa/enable').send({code:'000000'}).expect(400)).body.error,'That code does not match.');
  assert.deepEqual((await agent.post('/api/auth/2fa/enable').send({code:'123456'}).expect(200)).body,{recoveryCodes:['ABCDE-FGHIJ']});
  await request(a).get('/api/auth/2fa').expect(401);
});
