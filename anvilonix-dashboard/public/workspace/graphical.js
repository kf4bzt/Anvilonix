import {SpiceMainConn} from '/vendor/spice-html5/src/main.js';
let current;
import {ticketSocket} from './graphicalSocket.js';
export async function openGraphical({api,instance,endpoint}) {
  if(current?.open)return;
  const d=document.createElement('dialog');d.id='graphical-dialog';d.setAttribute('aria-labelledby','graphical-title');
  d.innerHTML='<div class="drawer-top"><div><p class="eyebrow">ANVILONIX / GRAPHICAL CONSOLE</p><h2 id="graphical-title"></h2><p class="muted">SPICE hardware console · click the screen to use the guest keyboard and mouse.</p></div><button class="icon-button" aria-label="Close graphical console">×</button></div><div class="graphical-toolbar"><span class="status-pill" id="graphical-status" role="status">Connecting…</span><div class="actions"><button class="secondary" id="graphical-size">Actual size</button><button class="secondary" id="graphical-fullscreen">Fullscreen</button></div></div><div id="graphical-viewport"><div id="graphical-screen"></div></div><p class="muted">Sessions end after 20 minutes. Closing disconnects the console and leaves the VM running. Audio, clipboard and file transfer are unavailable in this release.</p>';
  d.querySelector('h2').textContent=instance.name;document.body.append(d);d.showModal();current=d;
  let id,sc,closed=false,fit=true;const viewport=d.querySelector('#graphical-viewport'),screen=d.querySelector('#graphical-screen');
  const fitDisplay=()=>{const c=screen.querySelector('canvas');if(!c||!c.width||!c.height||closed)return;const scale=fit?Math.min(1,viewport.clientWidth/c.width,(document.fullscreenElement?innerHeight-240:innerHeight*.6)/c.height):1;screen.style.width=c.width+'px';screen.style.height=c.height+'px';screen.style.transformOrigin='top left';screen.style.transform=`scale(${scale})`;viewport.style.height=(fit?c.height*scale:Math.min(c.height,innerHeight*.6))+'px';viewport.style.overflow=fit?'hidden':'auto';};
  const resizeObserver=new ResizeObserver(fitDisplay);resizeObserver.observe(viewport);const surfaceObserver=new MutationObserver(()=>{const c=screen.querySelector('canvas');if(c)resizeObserver.observe(c);fitDisplay();});surfaceObserver.observe(screen,{childList:true});d.querySelector('#graphical-size').onclick=()=>{fit=!fit;d.querySelector('#graphical-size').textContent=fit?'Actual size':'Fit to window';fitDisplay();};
  const sockets=new Set(),status=d.querySelector('#graphical-status');
  const stop=()=>{try{sc?.stop();}catch{}for(const socket of [...sockets])socket.close();if(id){api(`/api/workspace/graphical/${id}`,{method:'DELETE'}).catch(()=>{});id=null;}};
  const cleanup=()=>{closed=true;resizeObserver.disconnect();surfaceObserver.disconnect();stop();window.removeEventListener('pagehide',stop);d.remove();if(current===d)current=null;};
  d.addEventListener('close',cleanup,{once:true});d.querySelector('.icon-button').onclick=()=>d.close();window.addEventListener('pagehide',stop);
  d.querySelector('#graphical-fullscreen').onclick=()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});else d.requestFullscreen?.().catch(()=>{});};
  try {
    const g=await api(endpoint,{method:'POST',body:'{}'});id=g.id;if(closed){stop();return;}
    const u=new URL('/workspace/spice',location.origin);u.protocol=location.protocol==='https:'?'wss:':'ws:';
    sc=new SpiceMainConn({uri:u.href,screen_id:'graphical-screen',password:'',websocket_factory:uri=>ticketSocket({api,id,uri,sockets}),onsuccess:()=>{if(!closed)status.textContent='Connected · SPICE';},onerror:()=>{if(!closed){status.textContent='Disconnected. Close and reopen to reconnect.';stop();}}});
  }catch(e){if(!closed){status.textContent=e.message;stop();}}
}
