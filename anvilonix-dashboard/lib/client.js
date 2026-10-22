import { WebSocket } from 'ws';
export function createClient(baseUrl, { loginPath = '/login', authorization } = {}) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Use an HTTP(S) origin without embedded credentials');
  const cookies = new Map();
  async function request(path, options = {}) {
    const response = await fetch(new URL(path, url), {
      ...options, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs || 12000),
      headers: { 'Content-Type': 'application/json', ...(authorization ? { authorization } : {}), ...(cookies.size ? {cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join('; ')} : {}) },
    });
    for (const h of response.headers.getSetCookie()) {
      const pair = h.split(';')[0], i = pair.indexOf('=');
      if (i > 0) cookies.set(pair.slice(0,i),pair.slice(i+1));
    }
    if (!response.ok) {let upstreamMessage;try{const d=await response.json();if(typeof d.error==='string'&&d.error.length<=512)upstreamMessage=d.error;}catch{}throw Object.assign(new Error(`Upstream HTTP ${response.status}`), {status: response.status,upstreamMessage});}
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
  async function graphicalSocket(id) {
    const {ticket}=await request(`/api/spice/${id}/tickets`,{method:'POST',body:'{}'});
    if(typeof ticket!=='string'||ticket.length>256)throw new Error('Invalid graphical ticket');
    const u=new URL('/spice',url);u.protocol=url.protocol==='https:'?'wss:':'ws:';u.searchParams.set('ticket',ticket);
    return new Promise((resolve,reject)=>{const ws=new WebSocket(u,'binary',{headers:{cookie:[...cookies].map(([k,v])=>`${k}=${v}`).join('; '),origin:url.origin},handshakeTimeout:12000,maxPayload:16*1024*1024,perMessageDeflate:false});ws.once('open',()=>resolve(ws));ws.on('error',()=>{ws.terminate();reject(new Error('Graphical console unavailable'));});});
  }
  return { request, consoleSocket, graphicalSocket, login: (username,password) => request(loginPath, {method:'POST',body:JSON.stringify({username,password})}) };
}
