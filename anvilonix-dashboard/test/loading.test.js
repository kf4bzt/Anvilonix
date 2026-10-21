import test from 'node:test';
import assert from 'node:assert/strict';
import {requestJSON,withDeadline} from '../public/workspace/request.js';
import {loadTerminalAssets} from '../public/workspace/terminalAssets.js';
test('read timeouts abort stalled requests and report a retryable failure',async()=>{
 let calls=0;const fake=async(p,{signal})=>{calls++;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));};
 await assert.rejects(requestJSON('/api/auth/me',{timeoutMs:10},fake),e=>e.timeout&&/timed out/.test(e.message));assert.equal(calls,1);
});
test('mutation timeouts are never retried and warn that completion is uncertain',async()=>{
 let calls=0;await assert.rejects(requestJSON('/api/workspace/action',{method:'POST',timeoutMs:10},async(p,{signal})=>{calls++;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted'))));}),e=>e.timeout&&/Completion is unconfirmed/.test(e.message));assert.equal(calls,1);
});
test('session errors retain HTTP status and invalid proxy responses do not leak HTML',async()=>{
 await assert.rejects(requestJSON('/api/auth/me',{},async()=>({ok:false,status:401,json:async()=>({error:'Sign in required'})})),e=>e.status===401&&e.message==='Sign in required');
 await assert.rejects(requestJSON('/api/dashboard',{},async()=>({ok:false,status:502,json:async()=>{throw Error('private proxy HTML');}})),e=>/unreadable response/.test(e.message)&&!e.message.includes('private'));
});
test('stalled optional module has a deadline and cannot resolve its caller after timeout',async()=>{
 let resolve;const module=new Promise(r=>resolve=r);await assert.rejects(withDeadline(module,10,'Console files timed out'),/Console files timed out/);resolve({});assert.equal(await withDeadline(Promise.resolve('ready'),100,'failed'),'ready');
});
test('terminal assets load on demand in dependency order and concurrent requests share a load',async()=>{
 const appended=[],win={};const doc={createElement:tag=>({tag,remove(){}}),head:{append(el){appended.push(el);setImmediate(()=>{if(el.src?.endsWith('/xterm.js'))win.Terminal={};if(el.src?.endsWith('/xterm-addon-fit.js'))win.FitAddon={};el.onload();});}}};
 const first=loadTerminalAssets({doc,win}),second=loadTerminalAssets({doc,win});assert.equal(first,second);await first;assert.deepEqual(appended.map(e=>e.src||e.href),['/vendor/xterm/xterm.css','/vendor/xterm/xterm.js','/vendor/xterm/xterm-addon-fit.js']);await loadTerminalAssets({doc,win});assert.equal(appended.length,3);
});
