import http from 'node:http';
import {createRemoteJWKSet,jwtVerify,customFetch} from 'jose';
import {validateProfiles} from './profiles.mjs';
export {validateProfiles} from './profiles.mjs';
async function boundedFetch(url,options){
 const r=await fetch(url,{...options,redirect:'error'});
 if(!r.ok||Number(r.headers.get('content-length')||0)>65536)throw Error('Access key endpoint unavailable');
 const reader=r.body.getReader(),chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536)throw Error('Access key response too large');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
 return new Response(Buffer.concat(chunks),{status:r.status,headers:{'Content-Type':'application/json'}});
}
const remote=p=>createRemoteJWKSet(new URL(p.issuer+'/cdn-cgi/access/certs'),{timeoutDuration:3000,cooldownDuration:30000,cacheMaxAge:600000,[customFetch]:boundedFetch});
export function createVerifier(profiles,{keySetFactory=remote,clock=()=>new Date()}={}){
 const policies=validateProfiles(profiles).map(p=>({...p,keys:keySetFactory(p)}));
 return async(id,hostname,token)=>{
  const p=policies.find(p=>p.id===id&&p.hostname===hostname);
  if(!p||typeof token!=='string'||token.length<20||token.length>16384)return false;
  try{
   const {payload}=await jwtVerify(token,p.keys,{issuer:p.issuer,audience:p.audience,algorithms:['RS256'],requiredClaims:['iss','aud','exp','iat'],currentDate:clock(),clockTolerance:0});
   return typeof payload.iat==='number'&&payload.iat<=Math.floor(clock().getTime()/1000)+30&&payload.exp>payload.iat;
  }catch{return false;}
 };
}
export function createAccessServer(profiles,options={}){
 const verify=createVerifier(profiles,options);let active=0;
 return http.createServer({maxHeaderSize:24576,requestTimeout:5000,headersTimeout:5000},async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(req.method==='GET'&&req.url==='/healthz'){res.writeHead(200);res.end('ok');return;}
  const m=/^\/verify\/([a-z][a-z0-9-]{0,39})$/.exec(req.url||'');
  if(req.method!=='GET'||!m||active>=32){res.writeHead(active>=32?503:404);res.end('Access denied');return;}
  active++;
  try{
   // Caddy supplies the fixed route host. Unverified identity headers are ignored.
   const allowed=await verify(m[1],req.headers['x-forwarded-host'],req.headers['cf-access-jwt-assertion']);
   res.writeHead(allowed?204:401);res.end(allowed?undefined:'Cloudflare Access authentication required');
  }catch{res.writeHead(503);res.end('Access verification unavailable');}finally{active--;}
 });
}
