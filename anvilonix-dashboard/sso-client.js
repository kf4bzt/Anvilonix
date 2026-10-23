// Optional Anvilonix workspace sign-in bridge. Install identically in each app.
// Existing app users/roles remain authoritative; no user is created by this bridge.
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
const token=()=>randomBytes(32).toString('base64url');
const equal=(a,b)=>timingSafeEqual(createHash('sha256').update(String(a)).digest(),createHash('sha256').update(String(b)).digest());
export function createSsoClient({env=process.env,findUser,establishSession,clock=Date.now,fetcher=fetch}={}) {
  const {SSO_APP_ID:app,SSO_SECRET:secret,SSO_DASHBOARD_URL:dashboard,SSO_DASHBOARD_INTERNAL_URL:internal,SSO_PUBLIC_URL:publicUrl}=env;
  const states=new Map(),sessions=new Map();
  if(app||secret||dashboard||publicUrl) {
    if(!app||!secret||secret.length<32||!dashboard||!publicUrl)throw new Error('Incomplete SSO configuration');
    for(const value of [dashboard,internal||dashboard,publicUrl]) {const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new Error('SSO URLs must be HTTP(S) origins');}
  }
  const cookies=req=>Object.fromEntries((req.headers.cookie||'').split(';').map(p=>p.trim().split('=')));
  const secure=publicUrl?.startsWith('https:')?'; Secure':'';
  const cookie=(res,value,age,path='/sso')=>{const prior=res.getHeader('Set-Cookie')||[];res.setHeader('Set-Cookie',[...(Array.isArray(prior)?prior:[prior]),`${path==='/sso'?'anvilonix-sso-state':'anvilonix-monitor-sso'}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`]);};
  const prune=()=>{for(const[k,s]of states)if(s.expires<=clock())states.delete(k);for(const[k,s]of sessions)if(s.expires<=clock())sessions.delete(k);};
  return {
    identity(req){prune();return sessions.get(cookies(req)['anvilonix-monitor-sso'])?.user||null;},
    async handle(req,res) {
      if(!secret)return false;
      const path=new URL(req.url,'http://local').pathname;
      if(!['/sso/start','/sso/callback','/sso/logout'].includes(path))return false;
      prune();res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
      if(req.method!=='GET'){res.statusCode=405;res.end('Method not allowed');return true;}
      if(path==='/sso/logout'){sessions.delete(cookies(req)['anvilonix-monitor-sso']);cookie(res,'',0,'/');res.statusCode=302;res.setHeader('Location','/');res.end();return true;}
      if(path==='/sso/start'){
        if(states.size>=1000){res.statusCode=503;res.end('Sign-in capacity reached');return true;}
        const state=token();states.set(state,{expires:clock()+60000});cookie(res,state,60);
        const u=new URL('/sso/authorize',dashboard);u.searchParams.set('app',app);u.searchParams.set('state',state);res.statusCode=302;res.setHeader('Location',u.href);res.end();return true;
      }
      const query=new URL(req.url,publicUrl).searchParams,state=query.get('state'),code=query.get('code'),pending=states.get(state);
      if(!state||!pending||!equal(cookies(req)['anvilonix-sso-state']||'',state)||!code){res.statusCode=400;res.end('Invalid or expired sign-in. Launch the app again from Dashboard.');return true;}
      states.delete(state);cookie(res,'',0);
      try {
        const reply=await fetcher(new URL('/internal/sso/redeem',internal||dashboard),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app,code}),redirect:'error',signal:AbortSignal.timeout(10000)});
        if(!reply.ok)throw new Error('Code redemption rejected');
        const identity=await reply.json();
        if(typeof identity.username!=='string'||identity.role!=='admin'||identity.scope!==undefined)throw new Error('Invalid workspace identity'); // scoped codes are for server-to-server workspace actions, never a browser sign-in
        const user=findUser?await findUser(identity.username):identity;
        if(!user||!['admin','operator','viewer'].includes(user.role)){res.statusCode=403;res.end('No matching account in this app. Ask an administrator to create it before using workspace sign-in.');return true;}
        if(establishSession)await establishSession(req,user);
        else{if(sessions.size>=1000)throw new Error('Session capacity reached');const id=token();sessions.set(id,{user:{username:user.username,role:user.role},expires:clock()+8*3600000});cookie(res,id,8*3600,'/');}
        res.statusCode=302;res.setHeader('Location','/');res.end();
      }catch{res.statusCode=502;res.end('Workspace sign-in could not be completed. Return to Dashboard and try again.');}
      return true;
    },
  };
}
