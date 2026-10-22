import {Router} from 'express';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const cookie=req=>(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith('anvilonix-dashboard=')||s.startsWith('anvilonix-dashboard.sig=')).sort().join(';');
const same=(a,b)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
// Opaque one-use tickets keep upstream cookies and tickets exclusively server-side.
export function createConsoleGateway({audit,clock=Date.now,maxDurationMs=20*60*1000,checkIntervalMs=15000}={}) {
  const pending=new Map(),active=new Map(),router=Router();
  const clean=()=>{for(const[k,v]of pending)if(v.expires<=clock()||v.session.revoked||v.session.expires<=clock())pending.delete(k);};
  async function identity(session){if(session.revoked||session.expires<=clock())throw new Error('Session ended');const me=await session.control.request('/api/me');if(me.role!=='admin'||me.username!==session.user.username)throw new Error('Permission changed');}
  router.post('/servers/:serverId/instances/:name/terminal',async(req,res,next)=>{
    try{
      clean();const{serverId,name}=req.params;if(!valid(serverId)||!valid(name))return res.status(400).json({error:'Invalid instance identifier'});
      const s=req.dashboard;if(pending.size>=100||[...pending.values()].filter(v=>v.session===s).length>=2)return res.status(429).json({error:'Too many pending terminal connections'});
      const i=await s.control.request(`/api/servers/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(name)}`);if(i.status!=='Running')return res.status(409).json({error:'Start the instance before opening a terminal'});
      const ticket=randomBytes(32).toString('base64url');pending.set(ticket,{session:s,serverId,name,cookie:cookie(req),origin:`${req.protocol}://${req.get('host')}`,expires:clock()+30000});res.json({ticket,expiresIn:30});
    }catch(e){next(e);}
  });
  function attach(server){
    const wss=new WebSocketServer({noServer:true,maxPayload:65536,perMessageDeflate:false});
    server.on('upgrade',(req,socket,head)=>{
      let u;try{u=new URL(req.url,'http://localhost');}catch{socket.destroy();return;}
      if(u.pathname!=='/workspace/terminal')return;
      clean();const key=u.searchParams.get('ticket'),bound=pending.get(key);
      if(!bound||req.headers.origin!==bound.origin||!bound.cookie||!same(cookie(req),bound.cookie)||bound.session.revoked||bound.session.expires<=clock()){socket.destroy();return;}
      pending.delete(key);
      if(active.size>=16||[...active.values()].filter(v=>v===bound.session).length>=2){socket.destroy();return;}
      wss.handleUpgrade(req,socket,head,ws=>{active.set(ws,bound.session);bridge(ws,bound);});
    });
    server.on('close',()=>{for(const ws of active.keys())ws.terminate();wss.close();});
    return wss;
  }
  async function bridge(browser,bound){
    let upstream,timer,deadline,finish,ended=false,checking=false,pendingBytes=0;const queue=[];
    const close=()=>{if(ended)return;ended=true;clearInterval(timer);clearTimeout(deadline);active.delete(browser);queue.length=0;for(const ws of [browser,upstream])if(ws&&ws.readyState<2)ws.close(1000);if(finish)Promise.resolve(finish()).catch(()=>{});};
    browser.on('error',close);browser.on('close',close);
    function forward(data,binary){
      if(ended)return;
      if(!binary){let m;try{m=JSON.parse(data.toString());}catch{return;}if(!Number.isInteger(m?.resize?.cols)||!Number.isInteger(m?.resize?.rows)||m.resize.cols<2||m.resize.cols>500||m.resize.rows<1||m.resize.rows>300)return;data=Buffer.from(JSON.stringify({resize:m.resize}));}
      if(!upstream||upstream.readyState!==WebSocket.OPEN){pendingBytes+=data.length;if(pendingBytes>65536)return close();queue.push([data,binary]);return;}
      if(upstream.bufferedAmount>1024*1024)return close();upstream.send(data,{binary});
    }
    browser.on('message',forward);

    try{
      await identity(bound.session);if(ended)return;
      finish=await audit?.(bound.session,bound.serverId,bound.name);if(ended){await finish?.();return;}
      upstream=await bound.session.control.consoleSocket(bound.serverId,bound.name);if(ended){upstream.close();return;}
      upstream.on('error',close);upstream.on('close',close);
      upstream.on('message',(data,binary)=>{if(browser.readyState===WebSocket.OPEN){if(browser.bufferedAmount>1024*1024)return close();browser.send(data,{binary});}});
      for(const [data,binary] of queue.splice(0))forward(data,binary);pendingBytes=0;
      // A lost Dashboard session or revoked Control role also terminates an open shell.
      timer=setInterval(async()=>{if(checking)return;checking=true;try{await identity(bound.session);for(const ws of [browser,upstream])if(ws?.readyState===WebSocket.OPEN)ws.ping();}catch{close();}finally{checking=false;}},checkIntervalMs);timer.unref();
      deadline=setTimeout(close,maxDurationMs);deadline.unref();
    }catch{if(browser.readyState===WebSocket.OPEN)browser.close(1011,'Terminal unavailable. Check guest agent and Control connection.');close();}
  }
  return {router,attach};
}
