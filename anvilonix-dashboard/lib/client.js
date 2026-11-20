import { WebSocket } from 'ws';
// cookies: a saved [[name, value], ...] to continue a Control session (remembered sign-ins).
export function createClient(baseUrl, { loginPath = '/login', authorization, cookies: saved = [] } = {}) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Use an HTTP(S) origin without embedded credentials');
  const cookies = new Map(Array.isArray(saved) ? saved.filter(c => Array.isArray(c) && c.length === 2 && c.every(v => typeof v === 'string')) : []);
  async function request(path, options = {}) {
    const response = await fetch(new URL(path, url), {
      ...options, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs || 12000),
      headers: { 'Content-Type': 'application/json', ...(authorization ? { authorization } : {}), ...(cookies.size ? {cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join('; ')} : {}) },
    });
    for (const h of response.headers.getSetCookie()) {
      const pair = h.split(';')[0], i = pair.indexOf('=');
      if (i > 0) cookies.set(pair.slice(0,i),pair.slice(i+1));
    }
    if (!response.ok) {let upstreamMessage,upstreamReason;try{const d=await response.json();if(typeof d.error==='string'&&d.error.length<=512)upstreamMessage=d.error;if(typeof d.reason==='string'&&/^[a-z-]{1,64}$/.test(d.reason))upstreamReason=d.reason;}catch{}throw Object.assign(new Error(`Upstream HTTP ${response.status}`), {status: response.status,upstreamMessage,upstreamReason});}
    const text = await response.text();
    if (text.length > 8 * 1024 * 1024) throw new Error('Upstream response exceeds limit');
    return JSON.parse(text);
  }
  async function consoleSocket(serverId,name) {
    const {ticket}=await request(`/api/servers/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(name)}/console`,{method:'POST',body:'{}'});
    if(typeof ticket!=='string'||ticket.length>256)throw new Error('Invalid upstream console ticket');
    const wsUrl=new URL('/console',url);wsUrl.protocol=url.protocol==='https:'?'wss:':'ws:';wsUrl.searchParams.set('ticket',ticket);
    return new Promise((resolve,reject)=>{const ws=new WebSocket(wsUrl,{headers:{cookie:[...cookies].map(([k,v])=>`${k}=${v}`).join('; '),origin:url.origin},handshakeTimeout:12000,maxPayload:1024*1024,perMessageDeflate:false});ws.once('open',()=>resolve(ws));ws.on('error',()=>{ws.terminate();reject(new Error('Upstream console unavailable'));});});
  }
  async function logFollowSocket(serverId,name) {
    const {ticket}=await request(`/api/servers/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(name)}/logs/follow`,{method:'POST',body:'{}'});
    if(typeof ticket!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(ticket))throw new Error('Invalid upstream log ticket');
    const target=new URL('/logs-follow',url);target.protocol=url.protocol==='https:'?'wss:':'ws:';target.searchParams.set('ticket',ticket);
    // Return the connecting socket so the gateway installs its output listener before
    // the first data frame. Closing during ticket acquisition is handled by the gateway.
    const ws=new WebSocket(target,{headers:{cookie:[...cookies].map(([k,v])=>`${k}=${v}`).join('; '),origin:url.origin},handshakeTimeout:12000,maxPayload:65536,perMessageDeflate:false});
    ws.on('error',()=>{});
    return ws;
  }
  async function graphicalSocket(id) {
    const {ticket}=await request(`/api/spice/${id}/tickets`,{method:'POST',body:'{}'});
    if(typeof ticket!=='string'||ticket.length>256)throw new Error('Invalid graphical ticket');
    const u=new URL('/spice',url);u.protocol=url.protocol==='https:'?'wss:':'ws:';u.searchParams.set('ticket',ticket);
    return new Promise((resolve,reject)=>{const ws=new WebSocket(u,'binary',{headers:{cookie:[...cookies].map(([k,v])=>`${k}=${v}`).join('; '),origin:url.origin},handshakeTimeout:12000,maxPayload:16*1024*1024,perMessageDeflate:false});ws.once('open',()=>resolve(ws));ws.on('error',()=>{ws.terminate();reject(new Error('Graphical console unavailable'));});});
  }
  // Raw streaming request (Server-Sent Events): same cookies and origin rules as request(),
  // but the Response is returned unread so the caller can relay it as it arrives.
  async function stream(path, options = {}) {
    return fetch(new URL(path, url), {
      ...options, redirect: 'error',
      headers: { 'Content-Type': 'application/json', accept: 'text/event-stream', ...(authorization ? { authorization } : {}), ...(cookies.size ? {cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join('; ')} : {}) },
    });
  }
  return { cookies: () => [...cookies], request, stream, consoleSocket, graphicalSocket, logFollowSocket, login: (username,password,second={}) => request(loginPath, {method:'POST',body:JSON.stringify({username,password,...second})}) };
}
