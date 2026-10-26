import {Router} from 'express';
// Read-only: lists usernames and roles (never hashes) for the Dashboard identity audit.
// Needs a single-use workspace code AND a local administrator account for that user.
export function workspaceIdentity({listUsers,findUser,env=process.env,fetcher=fetch}) {
 const router=Router(),fail=(message,statusCode)=>{throw Object.assign(new Error(message),{statusCode});};
 router.post('/api/workspace-identity/users',async(req,res)=>{
  try{
   const {SSO_SECRET:secret,SSO_APP_ID:app,SSO_DASHBOARD_INTERNAL_URL:internal,SSO_DASHBOARD_URL:dashboard}=env,code=req.body?.code;
   if(!secret||!app||!(internal||dashboard))fail('Shared sign-in is not configured',503);
   if(typeof code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(code))fail('Workspace authorization required',401);
   const reply=await fetcher(new URL('/internal/sso/redeem',internal||dashboard),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app,code}),redirect:'error',signal:AbortSignal.timeout(5000)});
   if(!reply.ok)fail('Workspace authorization expired',401);
   const identity=await reply.json();if(identity.scope!=='identity-audit'||typeof identity.username!=='string')fail('Workspace authorization rejected',403);
   const me=await findUser(identity.username);if(me?.role!=='admin')fail('A local administrator account is required',403);
   const users=(await listUsers()).slice(0,500).map(u=>({username:u.username,role:u.role}));
   res.json({users,truncated:users.length>=500});
  }catch(e){res.status(e.statusCode||502).json({error:e.statusCode?e.message:'Identity listing unavailable'});}
 });
 return router;
}
