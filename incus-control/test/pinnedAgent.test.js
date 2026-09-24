import test from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import {EventEmitter} from 'node:events';
import {createPinnedAgent} from '../lib/incusTransport.js';
for(const match of [true,false])test(`HTTP receives socket only after pin validation (match=${match})`,t=>{
 const socket=new EventEmitter();socket.destroy=()=>{socket.destroyed=true;};socket.getPeerCertificate=()=>({fingerprint256:match?'AA:BB':'00:00'});
 t.mock.method(tls,'connect',()=>socket);
 let result;
 const agent=createPinnedAgent('aabb');
 assert.equal(agent.createConnection({},(error,accepted)=>{result={error,accepted};}),undefined);
 assert.equal(result,undefined);
 socket.emit('secureConnect');
 if(match){assert.equal(result.accepted,socket);assert.equal(result.error,null);}
 else{assert.match(result.error.message,/fingerprint mismatch/);assert.equal(result.accepted,undefined);assert.equal(socket.destroyed,true);}
});
