import {Router} from 'express';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocketServer} from 'ws';
const cookie=req=>(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith('anvilonix-dashboard=')||s.startsWith('anvilonix-dashboard.sig=')).sort().join(';');
const same=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
const token=()=>randomBytes(32).toString('base64url');
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
export function createGraphicalGateway({audit,clock=Date.now,checkIntervalMs=15000,maxDurationMs=20*60000}={}) {
  const router=Router(),grants=new Map(),tickets=new Map();
  async function identity(s){if(s.revoked||s.expires<=clock())throw new Error('Session ended');const me=await s.control.request('/api/me');if(me.role!=='admin'||me.username!==s.user.username)throw new Error('Permission changed');}
  async function end(g){if(g.ended)return;g.ended=true;grants.delete(g.id);for(const[k,v]of tickets)if(v.g===g)tickets.delete(k);for(const ws of g.channels)if(ws.readyState<2)ws.close(1000);if(g.upstream)await g.session.control.request(`/api/spice/${g.upstream}`,{method:'DELETE'}).catch(()=>{});await g.finish?.();}
  const sweep=setInterval(()=>{for(const[k,v]of tickets)if(v.expires<=clock())tickets.delete(k);for(const g of grants.values()){if(g.checking)continue;g.checking=true;(async()=>{try{if(g.expires<=clock())throw new Error('Expired');await identity(g.session);}catch{await end(g);}finally{g.checking=false;}})().catch(()=>{});}},checkIntervalMs);sweep.unref();
  const own=(req,res)=>{const g=grants.get(req.params.id);if(!g||g.session!==req.dashboard||g.ended||g.expires<=clock()){res.status(404).json({error:'Graphical session unavailable'});return;}return g;};
  router.post('/servers/:serverId/instances/:name/graphical',async(req,res,next)=>{
    let g;try{const {serverId,name}=req.params;if(!valid(serverId)||!valid(name))return res.status(400).json({error:'Invalid instance'});const session=req.dashboard;if(grants.size>=16||[...grants.values()].filter(g=>g.session===session).length>=2)return res.status(429).json({error:'Too many graphical sessions'});
      g={id:token(),session,serverId,name,cookie:cookie(req),origin:`${req.protocol}://${req.get('host')}`,channels:new Set(),expires:clock()+maxDurationMs};grants.set(g.id,g);
      const i=await session.control.request(`/api/servers/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(name)}`);if(i.type!=='virtual-machine'||i.status!=='Running'){await end(g);return res.status(409).json({error:'Graphical console is available for running virtual machines'});}const uuid=i.config?.['volatile.uuid'];if(!uuid)throw new Error('VM identity unavailable');
      const upstream=await session.control.request('/api/spice',{method:'POST',body:JSON.stringify({serverId,name,uuid})});if(!/^[A-Za-z0-9_-]{43}$/.test(upstream.id))throw new Error('Invalid console grant');g.upstream=upstream.id;
      if(g.ended){await session.control.request(`/api/spice/${upstream.id}`,{method:'DELETE'}).catch(()=>{});throw new Error('Session ended');}g.finish=await audit?.(session,serverId,name,'graphical');res.json({id:g.id,expiresIn:Math.floor(maxDurationMs/1000)});
    }catch(e){if(g)await end(g);next(e);}
  });
  router.post('/graphical/:id/tickets',(req,res)=>{const g=own(req,res);if(!g)return;for(const[k,v]of tickets)if(v.expires<=clock())tickets.delete(k);if(g.channels.size+[...tickets.values()].filter(v=>v.g===g).length>=12||tickets.size>=200)return res.status(429).json({error:'Graphical channel capacity reached'});const key=token();tickets.set(key,{g,expires:clock()+30000});res.json({ticket:key});});
  router.delete('/graphical/:id',async(req,res,next)=>{const g=own(req,res);if(!g)return;try{await end(g);res.json({ok:true});}catch(e){next(e);}});
  function attach(server){const wss=new WebSocketServer({noServer:true,maxPayload:65536,perMessageDeflate:false});server.on('upgrade',(req,socket,head)=>{let u;try{u=new URL(req.url,'http://localhost');}catch{return;}if(u.pathname!=='/workspace/spice')return;const key=u.searchParams.get('ticket'),v=tickets.get(key),g=v?.g;if(!v||v.expires<=clock()||g.ended||g.expires<=clock()||g.session.revoked||g.session.expires<=clock()||req.headers.origin!==g.origin||!g.cookie||!same(cookie(req),g.cookie)){socket.destroy();return;}tickets.delete(key);wss.handleUpgrade(req,socket,head,ws=>bridge(ws,g));});server.on('close',()=>{clearInterval(sweep);for(const g of grants.values())end(g).catch(()=>{});wss.close();});return wss;}
  async function bridge(browser,g){g.channels.add(browser);let up,closed=false,bytes=0;const queue=[];const close=()=>{if(closed)return;closed=true;g.channels.delete(browser);for(const ws of [browser,up])if(ws?.readyState<2)ws.close(1000);};browser.on('close',close);browser.on('error',close);browser.on('message',(d,b)=>{if(!b)return close();if(up?.readyState===1){if(up.bufferedAmount>1024*1024)return close();up.send(d,{binary:true});}else{bytes+=d.length;if(bytes>65536)return close();queue.push(d);}});
    try{await identity(g.session);if(closed||g.ended)return close();up=await g.session.control.graphicalSocket(g.upstream);up.on('error',close);up.on('close',close);if(closed||g.ended){up.close();return;}up.on('message',d=>{if(browser.bufferedAmount>16*1024*1024)return close();if(browser.readyState===1)browser.send(d,{binary:true});});for(const d of queue)up.send(d,{binary:true});queue.length=0;}catch{close();}
  }
  return {router,attach};
}
