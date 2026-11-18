import {Router} from 'express';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {requireRole} from '../auth/auth.js';
import {createHttpsTransport,createPinnedAgent} from './incusTransport.js';
const token=()=>randomBytes(32).toString('base64url');
const same=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
// A VGA operation owns one control socket and multiple SPICE data channels.
// Incus secrets and the client certificate never leave this process.
export function createSpiceGateway({getServerStore,getUserStore,loadCreds,clock=Date.now,connect,transportFactory=createHttpsTransport}={}) {
  const router=Router(),sessions=new Map(),tickets=new Map();
  const dial=connect||((url,creds,entry)=>new Promise((resolve,reject)=>{const ws=new WebSocket(url,{cert:creds.cert,key:creds.key,agent:createPinnedAgent(entry.fingerprint),handshakeTimeout:12000,maxPayload:16*1024*1024,perMessageDeflate:false});ws.once('open',()=>resolve(ws));ws.on('error',()=>{ws.terminate();reject(new Error('SPICE transport unavailable'));});}));
  function end(s){if(s.ended)return;s.ended=true;sessions.delete(s.id);for(const[k,v]of tickets)if(v.s===s)tickets.delete(k);for(const ws of [s.control,...s.channels])if(ws?.readyState<2)ws.close(1000);if(s.operation&&!s.control)s.request?.({method:'DELETE',path:s.operation}).catch(()=>{});}
  async function verify(s){const [entry,user]=await Promise.all([getServerStore().get(s.serverId),getUserStore().get(s.owner)]);if(s.ended||s.expires<=clock()||user?.role!=='admin'||entry?.apiUrl!==s.entry.apiUrl||entry?.fingerprint!==s.entry.fingerprint)throw new Error('SPICE session ended');return entry;}
  const sweep=setInterval(()=>{for(const[k,v]of tickets)if(v.expires<=clock())tickets.delete(k);for(const s of sessions.values())verify(s).catch(()=>end(s));},15000);sweep.unref();
  const own=(req,res)=>{const s=sessions.get(req.params.id);if(!s||s.owner!==req.session.userId||!same(s.cookie,req.headers.cookie)||s.expires<=clock()){res.status(404).json({error:'SPICE session unavailable'});return null;}return s;};
  router.use('/api/spice',requireRole('admin'));
  router.post('/api/spice',async(req,res,next)=>{
    let s;
    try {
      const {serverId,name,uuid}=req.body||{};if(!valid(serverId)||!valid(name)||typeof uuid!=='string'||uuid.length>64)return res.status(400).json({error:'Invalid instance'});
      if(sessions.size>=16||[...sessions.values()].filter(s=>s.owner===req.session.userId).length>=2)return res.status(429).json({error:'SPICE session capacity reached'});
      const entry=await getServerStore().get(serverId);if(!entry)return res.status(404).json({error:'Unknown server'});
      s={id:token(),owner:req.session.userId,cookie:req.headers.cookie,origin:req.get('origin')||`${req.protocol}://${req.get('host')}`,entry,serverId,name,uuid,channels:new Set(),expires:clock()+20*60000};sessions.set(s.id,s);
      const creds=await loadCreds(),request=transportFactory({apiUrl:entry.apiUrl,fingerprint:entry.fingerprint,clientCert:creds.cert,clientKey:creds.key});
      const {json:inst}=await request({method:'GET',path:`/1.0/instances/${encodeURIComponent(name)}`});
      if(inst.metadata?.type!=='virtual-machine'||inst.metadata?.status!=='Running'||inst.metadata?.config?.['volatile.uuid']!==uuid){end(s);return res.status(409).json({error:'Graphical console requires the selected running VM'});}
      s.request=request;
      const {json}=await request({method:'POST',path:`/1.0/instances/${encodeURIComponent(name)}/console`,body:{type:'vga'}});
      const operation=new URL(json.operation,entry.apiUrl);if(!/^\/1\.0\/operations\/[a-f0-9-]+$/.test(operation.pathname))throw new Error('Invalid console operation');
      s.operation=operation.pathname;
      const fds=json.metadata?.metadata?.fds;if(!fds?.control||!fds['0'])throw new Error('SPICE unavailable');
      s.url=secret=>{const u=new URL(entry.apiUrl);u.protocol='wss:';u.pathname=operation.pathname+'/websocket';u.searchParams.set('secret',secret);return u;};s.secret=fds['0'];s.creds=creds;s.request=request;
      s.control=await dial(s.url(fds.control),creds,entry);s.control.on('close',()=>end(s));s.control.on('error',()=>end(s));
      if(s.ended){s.control.close();throw new Error('SPICE session ended');}res.json({id:s.id});
    }catch(e){if(s)end(s);next(e);}
  });
  router.post('/api/spice/:id/tickets',async(req,res,next)=>{const s=own(req,res);if(!s)return;try{await verify(s);for(const[k,v]of tickets)if(v.expires<=clock())tickets.delete(k);if(s.channels.size+[...tickets.values()].filter(v=>v.s===s).length>=12||tickets.size>=200)return res.status(429).json({error:'SPICE channel capacity reached'});const key=token();tickets.set(key,{s,expires:clock()+30000});res.json({ticket:key});}catch(e){end(s);next(e);}});
  router.delete('/api/spice/:id',(req,res)=>{const s=own(req,res);if(!s)return;end(s);res.json({ok:true});});
  function attach(server){const wss=new WebSocketServer({noServer:true,maxPayload:65536,perMessageDeflate:false});server.on('upgrade',(req,socket,head)=>{let u;try{u=new URL(req.url,'http://localhost');}catch{return;}if(u.pathname!=='/spice')return;const key=u.searchParams.get('ticket'),v=tickets.get(key);if(!v||!v.s.cookie||v.expires<=clock()||v.s.ended||!same(v.s.cookie,req.headers.cookie)||req.headers.origin!==v.s.origin){socket.destroy();return;}tickets.delete(key);wss.handleUpgrade(req,socket,head,ws=>bridge(ws,v.s));});server.on('close',()=>{clearInterval(sweep);for(const s of sessions.values())end(s);wss.close();});return wss;}
  async function bridge(browser,s){let up,closed=false,bytes=0;const queue=[];s.channels.add(browser);const close=()=>{if(closed)return;closed=true;s.channels.delete(browser);for(const ws of [browser,up])if(ws?.readyState<2)ws.close(1000);};browser.on('close',close);browser.on('error',close);browser.on('message',(d,b)=>{if(!b)return close();if(up?.readyState===1){if(up.bufferedAmount>1024*1024)return close();up.send(d,{binary:true});}else{bytes+=d.length;if(bytes>65536)return close();queue.push(d);}});
    try{await verify(s);const {json}=await s.request({method:'GET',path:`/1.0/instances/${encodeURIComponent(s.name)}`});if(json.metadata?.config?.['volatile.uuid']!==s.uuid)throw new Error('Instance replaced');if(closed||s.ended)return close();up=await dial(s.url(s.secret),s.creds,s.entry);up.on('close',close);up.on('error',close);if(closed||s.ended){up.close();return;}up.on('message',d=>{if(browser.bufferedAmount>16*1024*1024)return close();if(browser.readyState===1)browser.send(d,{binary:true});});for(const d of queue)up.send(d,{binary:true});queue.length=0;}catch{close();}
  }
  return {router,attach};
}
