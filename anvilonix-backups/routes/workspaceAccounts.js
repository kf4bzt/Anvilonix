import {Router} from 'express';
import {randomBytes} from 'node:crypto';
import {hashPassword} from '../auth/auth.js';
import {USERNAME_RE} from '../lib/userStore.js';
const ROLES=['viewer','operator','admin'];
const fail=(message,statusCode)=>{throw Object.assign(new Error(message),{statusCode});};
// Creates a missing local account, or aligns its role, so workspace sign-in from Dashboard
// works. The role comes from Dashboard (which read it from Control); the password is random
// and discarded, so the account is single-sign-on only until an administrator resets it here.
const passwordOk=p=>{if(typeof p!=='string'||p.length<12||p.length>128||/[\0\r\n]/.test(p))fail('Password must be 12 to 128 characters with no line breaks',400);return p;};
// Single-use workspace code + a local administrator account are required for every action.
// provision: create a missing account (random discarded password, single-sign-on only) or align its role.
// set-password / delete: act on an existing local account. Nothing here touches Control.
export function workspaceAccounts({getUserStore,log=console.info,env=process.env,fetcher=fetch}) {
 const router=Router();
 router.post('/api/workspace-accounts/:action',async(req,res)=>{
  try{
   const {action}=req.params;if(!['provision','set-password','delete'].includes(action))return res.sendStatus(404);
   const {SSO_SECRET:secret,SSO_APP_ID:app,SSO_DASHBOARD_INTERNAL_URL:internal,SSO_DASHBOARD_URL:dashboard}=env,{code,username,role}=req.body||{};
   if(!secret||!app||!(internal||dashboard))fail('Shared sign-in is not configured',503);
   if(typeof code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(code))fail('Workspace authorization required',401);
   const reply=await fetcher(new URL('/internal/sso/redeem',internal||dashboard),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app,code}),redirect:'error',signal:AbortSignal.timeout(5000)});
   if(!reply.ok)fail('Workspace authorization expired',401);
   const identity=await reply.json();if(identity.role!=='admin'||identity.scope!=='account-management'||typeof identity.username!=='string')fail('Workspace authorization rejected',403);
   const store=getUserStore(),actor=await store.getByUsername(identity.username);if(actor?.role!=='admin')fail('A local administrator account is required',403);
   if(typeof username!=='string'||username.length>64||!USERNAME_RE.test(username))fail('Invalid username',400);
   const current=await store.getByUsername(username);
   if(action==='set-password'){
    if(!current)fail('That account does not exist here',404);
    await store.update(current.id,{passwordHash:await hashPassword(passwordOk(req.body.password))});
    log(JSON.stringify({audit:'account-password-reset',actor:actor.username,username:current.username}));return res.json({username:current.username,result:'password-set'});
   }
   if(action==='delete'){
    if(!current)fail('That account does not exist here',404);
    if(current.username===actor.username)fail('You cannot delete your own account here',409);
    if(current.role==='admin'&&(await store.list()).filter(u=>u.role==='admin').length<=1)fail('That is the last local administrator',409);
    await store.remove(current.id);log(JSON.stringify({audit:'account-deleted',actor:actor.username,username:current.username,role:current.role}));return res.json({username:current.username,result:'deleted'});
   }
   if(!ROLES.includes(role))fail('Invalid role',400);
   if(!current){await store.add({username,passwordHash:await hashPassword(randomBytes(32).toString('base64url')),role});log(JSON.stringify({audit:'account-created',actor:actor.username,username,role}));return res.json({username,role,result:'created'});}
   if(current.role===role)return res.json({username:current.username,role,result:'unchanged'});
   if(current.username===actor.username)fail('You cannot change your own role here',409);
   if(current.role==='admin'&&(await store.list()).filter(u=>u.role==='admin').length<=1)fail('That is the last local administrator',409);
   await store.update(current.id,{role});log(JSON.stringify({audit:'account-role-changed',actor:actor.username,username:current.username,from:current.role,role}));
   res.json({username:current.username,role,result:'role-updated'});
  }catch(e){res.status(e.statusCode||502).json({error:e.statusCode?e.message:'Account management unavailable'});}
 });
 return router;
}
