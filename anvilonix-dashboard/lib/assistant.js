import {Router} from 'express';
// Jarvis in the Dashboard. The engine stays in Incus Control: provider keys, the system
// prompt, read tools, write policy and pending-action tickets. Every call uses the
// signed-in administrator's own Control session, so Control's rule that only the
// proposing session may approve a proposal holds unchanged. The Dashboard only bounds
// input, relays the streamed reply and adds no authority of its own.
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const ACTION_ID=/^[A-Za-z0-9_-]{16,128}$/;
const IDLE_MS=120000;

export function chatMessages(input){
 if(!Array.isArray(input)||!input.length||input.length>200)fail('Send 1–200 messages');
 let total=0;
 const messages=input.filter(m=>m&&(m.role==='user'||m.role==='assistant')&&typeof m.content==='string').map(m=>{total+=m.content.length;return {role:m.role,content:m.content};});
 if(!messages.length||messages.at(-1).role!=='user')fail('The conversation must end with your message');
 if(total>200000)fail('The conversation is too long; start a new one');
 return messages;
}
const configBody=b=>({provider:typeof b?.provider==='string'?b.provider:'',baseUrl:typeof b?.baseUrl==='string'?b.baseUrl:'',model:typeof b?.model==='string'?b.model:'',
 ...(typeof b?.apiKey==='string'&&b.apiKey?{apiKey:b.apiKey}:{}),
 ...(b?.pricePerMillionInputTokens!==undefined?{pricePerMillionInputTokens:b.pricePerMillionInputTokens}:{}),
 ...(b?.pricePerMillionOutputTokens!==undefined?{pricePerMillionOutputTokens:b.pricePerMillionOutputTokens}:{})});

// Control's own wording for refusals (not configured, disabled by policy, expired proposal).
async function reviewedRequest(session,url,options){
 try{return await session.control.request(url,options);}
 catch(e){if([400,403,404,409,429,501].includes(e.status)&&typeof e.upstreamMessage==='string'&&e.upstreamMessage.length<=1000)fail(e.upstreamMessage,e.status);throw e;}
}

export function createAssistantRouter(){
 const router=Router();
 const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
 const forward=(method,path,body)=>wrap(async(req,res)=>res.set('Cache-Control','no-store').json(await reviewedRequest(req.dashboard,path,{method,...(body?{body:JSON.stringify(body(req))}:{}),timeoutMs:60000})));

 router.get('/status',forward('GET','/api/assistant/status'));
 router.post('/explain',wrap(async(req,res)=>{
  const {text,kind}=req.body||{};if(typeof text!=='string'||!text||text.length>100000)fail('Text to explain is required');
  res.json(await reviewedRequest(req.dashboard,'/api/assistant/explain',{method:'POST',body:JSON.stringify({text,...(typeof kind==='string'?{kind:kind.slice(0,40)}:{})}),timeoutMs:120000}));
 }));
 // Relay Control's Server-Sent Events as they arrive; stop the upstream call when the
 // browser leaves or the stream goes quiet, so no orphaned model call keeps running.
 router.post('/chat/stream',async(req,res,next)=>{
  let messages;try{messages=chatMessages(req.body?.messages);}catch(e){return next(e);}
  const abort=new AbortController();let idle;
  const reset=()=>{clearTimeout(idle);idle=setTimeout(()=>abort.abort(),IDLE_MS);};
  res.on('close',()=>{clearTimeout(idle);abort.abort();});
  try{
   reset();
   const upstream=await req.dashboard.control.stream('/api/assistant/chat/stream',{method:'POST',body:JSON.stringify({messages}),signal:abort.signal});
   if(!upstream.ok){clearTimeout(idle);let error='Jarvis is unavailable';try{const j=await upstream.json();if(typeof j.error==='string')error=j.error.slice(0,500);}catch{}
    return res.status([400,401,403,404,409,429,501].includes(upstream.status)?upstream.status:502).json({error});}
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no'});
   for await(const chunk of upstream.body){reset();res.write(chunk);}
   clearTimeout(idle);res.end();
  }catch(e){
   clearTimeout(idle);
   if(res.headersSent){if(!res.writableEnded){res.write(`data: ${JSON.stringify({type:'error',message:abort.signal.aborted?'Jarvis stopped responding':'The connection to Jarvis was interrupted'})}\n\n`);res.end();}}
   else if(!abort.signal.aborted)next(Object.assign(new Error('Cannot reach Jarvis in Incus Control'),{statusCode:502,expose:true}));
  }
 });
 router.post('/actions/:id/:decision',wrap(async(req,res)=>{
  const {id,decision}=req.params;if(!ACTION_ID.test(id)||!['approve','reject'].includes(decision))fail('Invalid proposal');
  const body=decision==='approve'&&req.body?.confirmRecreate===true?{confirmRecreate:true}:{};
  res.json(await reviewedRequest(req.dashboard,`/api/assistant/actions/${encodeURIComponent(id)}/${decision}`,{method:'POST',body:JSON.stringify(body),timeoutMs:300000}));
 }));
 // Administration. Control keeps the provider key encrypted and never returns it.
 router.get('/config',forward('GET','/api/assistant/config'));
 router.put('/config',forward('PUT','/api/assistant/config',req=>configBody(req.body)));
 router.delete('/config',forward('DELETE','/api/assistant/config'));
 router.post('/config/test',forward('POST','/api/assistant/config/test',req=>configBody(req.body)));
 router.put('/policy',forward('PUT','/api/assistant/policy',req=>({disabledActions:Array.isArray(req.body?.disabledActions)?req.body.disabledActions.filter(v=>typeof v==='string').slice(0,100):[]})));
 router.get('/usage',forward('GET','/api/assistant/usage'));
 router.post('/usage/reset',forward('POST','/api/assistant/usage/reset',()=>({})));
 return router;
}
