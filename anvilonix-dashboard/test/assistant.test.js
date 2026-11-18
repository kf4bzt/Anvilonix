import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {chatMessages} from '../lib/assistant.js';
import {renderMarkdown,readEvents} from '../public/workspace/assistant-ui.js';

test('chat input keeps only user and assistant text and must end with the user',()=>{
 assert.deepEqual(chatMessages([{role:'system',content:'x'},{role:'assistant',content:'hi',pendingAction:{id:'p'}},{role:'user',content:'list instances',extra:1}]),[{role:'assistant',content:'hi'},{role:'user',content:'list instances'}]);
 for(const bad of [[],null,[{role:'assistant',content:'x'}],[{role:'user',content:'x'.repeat(200001)}],Array(201).fill({role:'user',content:'x'})])assert.throws(()=>chatMessages(bad),{statusCode:400});
});

test('markdown is escaped before formatting, so model output cannot inject markup',()=>{
 const html=renderMarkdown('**bold** <img src=x onerror=alert(1)> `<b>`\n\n- item <script>\n\n| a | b |\n|---|---|\n| <i>1</i> | 2 |\n\n```\n<svg onload=x>\n```');
 assert.ok(!/<(img|script|svg|i|b)\b/.test(html),html);
 assert.match(html,/<strong>bold<\/strong>/);assert.match(html,/<code>&lt;b&gt;<\/code>/);assert.match(html,/<li>item &lt;script&gt;<\/li>/);assert.match(html,/<td>&lt;i&gt;1&lt;\/i&gt;<\/td>/);assert.match(html,/<pre><code>&lt;svg onload=x&gt;<\/code><\/pre>/);
});

test('SSE frames are parsed across chunk boundaries and malformed frames are skipped',async()=>{
 const enc=new TextEncoder(),chunks=['data: {"type":"tok','en","text":"Hel"}\n\ndata: nope\n\n','data: {"type":"done","reply":"Hello"}\n\n'];
 const body=new ReadableStream({start(c){for(const x of chunks)c.enqueue(enc.encode(x));c.close();}});
 const events=[];for await(const e of readEvents(body))events.push(e);
 assert.deepEqual(events,[{type:'token',text:'Hel'},{type:'done',reply:'Hello'}]);
});

const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
const sse=(frames,{status=200}={})=>new Response(new ReadableStream({start(c){const e=new TextEncoder();for(const f of frames)c.enqueue(e.encode(`data: ${JSON.stringify(f)}\n\n`));c.close();}}),{status,headers:{'content-type':'text/event-stream'}});
async function setup(t,{stream,request:handler}={}){
 const dataDir=await mkdtemp(join(tmpdir(),'jarvis-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 let role='admin';const calls=[];
 const control={login:async()=>({username:'alice',role}),
  stream:async(path,opts)=>{calls.push({path,body:JSON.parse(opts.body)});return stream?stream(opts):sse([{type:'token',text:'Hi'},{type:'done',reply:'Hi there'}]);},
  request:async(path,opts={})=>{if(path==='/api/me')return {username:'alice',role};calls.push({path,method:opts.method||'GET',body:opts.body?JSON.parse(opts.body):null});if(handler){const r=await handler(path,opts);if(r!==undefined)return r;}if(path==='/api/alerts')return {active:[]};if(path==='/api/servers')return [];return {ok:true};}};
 const app=createApp({...base,dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;
 await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 return {agent,app,calls,role:v=>{role=v;}};
}

integration('the chat stream is relayed from Control with only validated messages',async t=>{
 const x=await setup(t);
 const res=await x.agent.post('/api/workspace/assistant/chat/stream').send({messages:[{role:'user',content:'hello',secret:'PRIVATE'}]}).buffer(true).parse((r,cb)=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>cb(null,d));}).expect(200);
 assert.equal(res.headers['content-type'],'text/event-stream');assert.match(res.body,/"type":"done","reply":"Hi there"/);
 assert.deepEqual(x.calls[0],{path:'/api/assistant/chat/stream',body:{messages:[{role:'user',content:'hello'}]}});
 await x.agent.post('/api/workspace/assistant/chat/stream').send({messages:[]}).expect(400);
});

integration('a large conversation is accepted up to the chat body limit',async t=>{
 const x=await setup(t);
 await x.agent.post('/api/workspace/assistant/chat/stream').send({messages:[{role:'user',content:'x'.repeat(60000)}]}).expect(200);
});

integration('Control refusals keep their wording and status',async t=>{
 const x=await setup(t,{stream:async()=>new Response(JSON.stringify({error:'chat requires an assistant provider to be configured'}),{status:501,headers:{'content-type':'application/json'}})});
 const r=await x.agent.post('/api/workspace/assistant/chat/stream').send({messages:[{role:'user',content:'hi'}]}).expect(501);
 assert.match(r.body.error,/assistant provider/);
});

integration('approvals forward only the recreate confirmation and keep Control expiry messages',async t=>{
 const x=await setup(t,{request:async path=>{if(path.endsWith('/gone-proposal-000000/approve'))throw Object.assign(new Error('Upstream HTTP 404'),{status:404,upstreamMessage:'this proposal has expired or was already resolved'});}});
 await x.agent.post('/api/workspace/assistant/actions/abcdefghijklmnop1234/approve').send({confirmRecreate:true,spec:{evil:1}}).expect(200);
 assert.deepEqual(x.calls.at(-1),{path:'/api/assistant/actions/abcdefghijklmnop1234/approve',method:'POST',body:{confirmRecreate:true}});
 await x.agent.post('/api/workspace/assistant/actions/abcdefghijklmnop1234/reject').send({}).expect(200);
 assert.deepEqual(x.calls.at(-1).body,{});
 const gone=await x.agent.post('/api/workspace/assistant/actions/gone-proposal-000000/approve').send({}).expect(404);assert.match(gone.body.error,/expired/);
 await x.agent.post('/api/workspace/assistant/actions/short/approve').send({}).expect(400);
 await x.agent.post('/api/workspace/assistant/actions/abcdefghijklmnop1234/execute').send({}).expect(400);
});

integration('settings forward only known fields and require an administrator',async t=>{
 const x=await setup(t);
 await x.agent.put('/api/workspace/assistant/config').send({provider:'anthropic',model:'m',apiKey:'k',credentialEnc:'forged',disabledActions:['x']}).expect(200);
 assert.deepEqual(x.calls.at(-1).body,{provider:'anthropic',baseUrl:'',model:'m',apiKey:'k'});
 await x.agent.put('/api/workspace/assistant/policy').send({disabledActions:['delete_instance',5]}).expect(200);
 assert.deepEqual(x.calls.at(-1).body,{disabledActions:['delete_instance']});
 x.role('viewer');await x.agent.get('/api/workspace/assistant/config').expect(403);
});
