import {loadTerminalAssets} from './terminalAssets.js';
let current;
export async function openTerminal({api,instance,endpoint}) {
  if(current?.open)return;
  const d=document.createElement('dialog');d.id='terminal-dialog';d.setAttribute('aria-labelledby','terminal-title');
  d.innerHTML='<div class="drawer-top"><div><p class="eyebrow">ANVILONIX / TERMINAL</p><h2 id="terminal-title"></h2><p class="muted">Interactive guest shell using your Control identity. Terminal contents are not recorded.</p></div><button class="icon-button" aria-label="Close terminal">×</button></div><div id="terminal-screen"></div><p id="terminal-status" role="status">Connecting…</p>';
  d.querySelector('h2').textContent=instance.name;document.body.append(d);d.showModal();current=d;
  let ws,term,observer,closed=false,ready=false;
  const status=d.querySelector('#terminal-status');
  const resize=()=>{if(!term||closed)return;fit.fit();if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({resize:{cols:term.cols,rows:term.rows}}));};
  const cleanup=()=>{closed=true;observer?.disconnect();ws?.close();term?.dispose();d.remove();if(current===d)current=null;};
  d.addEventListener('close',cleanup,{once:true});d.querySelector('button').onclick=()=>d.close();
  let fit;
  try {
    status.textContent='Loading terminal files…';await loadTerminalAssets();if(closed)return;
    if(!window.Terminal||!window.FitAddon)throw new Error('Terminal assets unavailable. Refresh and try again.');
    term=new window.Terminal({disableStdin:true,cursorBlink:true,fontSize:14,fontFamily:'ui-monospace,monospace',theme:{background:'#05060d',foreground:'#e8edf7',cursor:'#00f0ff'},scrollback:2000});fit=new window.FitAddon.FitAddon();term.loadAddon(fit);term.open(d.querySelector('#terminal-screen'));fit.fit();
    const {ticket}=await api(endpoint,{method:'POST',body:'{}'});if(closed)return;
    const u=new URL('/workspace/terminal',location.origin);u.protocol=location.protocol==='https:'?'wss:':'ws:';u.searchParams.set('ticket',ticket);ws=new WebSocket(u);ws.binaryType='arraybuffer';
    term.onData(data=>{if(ws.readyState===WebSocket.OPEN)ws.send(new TextEncoder().encode(data));});
    ws.onopen=()=>{status.textContent='Waiting for guest shell…';resize();};
    ws.onmessage=e=>{if(!ready){ready=true;term.options.disableStdin=false;status.textContent='Connected · sessions end after 20 minutes. Close this window to disconnect.';resize();term.focus();}term.write(typeof e.data==='string'?e.data:new Uint8Array(e.data));};
    ws.onclose=()=>{if(!closed){status.textContent='Disconnected. Close and reopen to reconnect. For VMs, check the guest agent if the shell did not appear.';term.write('\r\n[connection closed]\r\n');}};
    ws.onerror=()=>{if(!closed)status.textContent='Terminal connection unavailable. Check the guest agent and proxy WebSocket support.';};
    observer=new ResizeObserver(resize);observer.observe(d.querySelector('#terminal-screen'));
  }catch(e){if(!closed)status.textContent=e.message;}
}
