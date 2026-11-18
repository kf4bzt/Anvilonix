import {Router} from 'express';
import {createHash} from 'node:crypto';
// GitOps in the Dashboard. The engine stays in Incus Control: repository settings, the
// encrypted access token, the reconciler, drift items and the commit/push file editor.
// Every call uses the signed-in administrator's own Control session. The Dashboard bounds
// input, projects responses, and adds two checks of its own before a drift item runs:
// the item must still match what the administrator reviewed, and deleting an instance
// needs its name typed back.
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const enc=encodeURIComponent;
export const KINDS=['instance','profile','network','storage-pool'];
const NAME=/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/,SERVER=/^[A-Za-z0-9._:-]{1,128}$/,DRIFT=/^[A-Za-z0-9-]{8,80}$/;
const MAX_FILE=256*1024;
const str=(v,max=500)=>typeof v==='string'?v.slice(0,max):'';

export function fileTarget(kind,name){
 if(!KINDS.includes(kind))fail('Choose an instance, profile, network or storage-pool file');
 if(typeof name!=='string'||!NAME.test(name))fail('Names use letters, digits, dot, dash or underscore (up to 63 characters)');
 return {kind,name};
}
// Same convenience as Control's editor: a file started from a template does not need its
// name typed twice. Control still checks that the YAML's name matches the file.
export function fileContent(content,name){
 if(typeof content!=='string'||!content.trim())fail('The file content is required');
 if(content.length>MAX_FILE)fail('The file is larger than 256 KiB');
 return /^name:\s*\S/m.test(content)?content:`name: ${name}\n${content}`;
}
export function configInput(b={}){
 const out={};
 if(typeof b.url==='string'){const url=b.url.trim();if(url&&!/^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/.test(url))fail('Use an HTTPS, HTTP or SSH repository URL');if(url.length>2048)fail('The repository URL is too long');out.url=url;}
 if(typeof b.branch==='string'){const branch=b.branch.trim()||'main';if(!/^[A-Za-z0-9._/-]{1,200}$/.test(branch)||branch.includes('..'))fail('Invalid branch name');out.branch=branch;}
 if(typeof b.path==='string'){const path=b.path.trim().replace(/^\/+|\/+$/g,'');if(path&&(!/^[A-Za-z0-9._/-]{1,300}$/.test(path)||path.split('/').includes('..')))fail('The path must stay inside the repository');out.path=path;}
 if(b.enabled!==undefined)out.enabled=b.enabled===true;
 if(b.intervalMinutes!==undefined){const n=Number(b.intervalMinutes);if(!Number.isInteger(n)||n<1||n>1440)fail('Sync every 1–1440 minutes');out.intervalMinutes=n;}
 if(b.autoApplyInstanceConfig!==undefined)out.autoApplyInstanceConfig=b.autoApplyInstanceConfig===true;
 if(typeof b.token==='string'&&b.token){if(b.token.length>4096)fail('The access token is too long');out.token=b.token;}
 return out;
}
export function configView(c){
 if(!c)return {configured:false,url:'',branch:'main',path:'',enabled:false,intervalMinutes:10,autoApplyInstanceConfig:false,tokenConfigured:false,lastRunAt:null,lastOk:null,lastError:null};
 return {configured:!!c.url,url:str(c.url,2048),branch:str(c.branch,200)||'main',path:str(c.path,300),enabled:c.enabled===true,intervalMinutes:Number.isFinite(c.intervalMinutes)?c.intervalMinutes:10,
  autoApplyInstanceConfig:c.autoApplyInstanceConfig===true,tokenConfigured:c.tokenConfigured===true,lastRunAt:str(c.lastRunAt,40)||null,lastOk:typeof c.lastOk==='boolean'?c.lastOk:null,lastError:str(c.lastError,1000)||null};
}
// What the administrator reviews. The revision covers every field that decides what runs,
// so a newer sync that changes the plan for the same resource cannot ride on an old click.
export function driftRevision(d){return createHash('sha256').update(JSON.stringify([d.kind,d.resourceName,d.instance,d.description,d.diff,d.spec,d.intent,d.target])).digest('hex').slice(0,32);}
export function driftView(d){
 const diff=Array.isArray(d.diff)?d.diff.slice(0,50).map(f=>({field:str(f?.field,100),current:str(f?.oldValue,2000),declared:str(f?.newValue,2000)})):[];
 return {id:str(d.id,80),serverId:str(d.serverId,128),kind:str(d.kind,60),resourceName:str(d.resourceName,200),description:str(d.description,1000),rollback:str(d.rollback,1000),
  detectedAt:str(d.detectedAt,40)||null,actionable:d.status!=='not-actionable',destructive:d.kind==='delete_instance',diff,revision:driftRevision(d)};
}
const GITOPS_ACTION=a=>typeof a==='string'&&(a.includes('.viaGitOps')||a.includes('.autoGitOps')||a.startsWith('gitops.'));
export function auditView(rows){
 return (Array.isArray(rows)?rows:[]).filter(e=>GITOPS_ACTION(e?.action)).slice(0,200).map(e=>({timestamp:str(e.timestamp,40),username:str(e.username,128),role:str(e.role,20),action:str(e.action,120),resource:str(e.resource,200),outcome:e.outcome==='failure'?'failure':'success',status:Number.isInteger(e.status)?e.status:null}));
}

// Control's own wording for refusals. A rejected push is reported by Control as 401, which
// here would read as an expired sign-in, so it comes back as 502 with Control's explanation.
async function reviewedRequest(session,url,options){
 try{return await session.control.request(url,options);}
 catch(e){
  const msg=typeof e.upstreamMessage==='string'&&e.upstreamMessage.length<=1000?e.upstreamMessage:null;
  if(e.status===401&&msg&&/push was rejected/.test(msg))fail(`The repository refused the push: ${msg}`,502);
  if([400,404,409,501].includes(e.status)&&msg)fail(msg,e.status);
  throw e;
 }
}

export function createGitopsRouter(){
 const router=Router();
 const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
 const server=req=>{const id=req.params.serverId;if(!SERVER.test(id))fail('Invalid connection');return enc(id);};
 const send=(res,body)=>res.set('Cache-Control','no-store').json(body);
 const readConfig=async(s,id)=>configView((await reviewedRequest(s,`/api/gitops/config/${id}`))?.config);
 const readDrift=async s=>{const r=await reviewedRequest(s,'/api/gitops/drift');return (Array.isArray(r?.drift)?r.drift:[]).slice(0,500);};

 router.get('/servers/:serverId/config',wrap(async(req,res)=>send(res,await readConfig(req.dashboard,server(req)))));
 router.put('/servers/:serverId/config',wrap(async(req,res)=>{
  const id=server(req),body=configInput(req.body);
  await reviewedRequest(req.dashboard,`/api/gitops/config/${id}`,{method:'PUT',body:JSON.stringify(body)});
  send(res,await readConfig(req.dashboard,id));
 }));
 // Fetches the repository and records drift. A failed fetch is recorded on the
 // configuration (lastOk/lastError) rather than thrown, so it is read back here.
 router.post('/servers/:serverId/sync',wrap(async(req,res)=>{
  const id=server(req);await reviewedRequest(req.dashboard,`/api/gitops/config/${id}/sync-now`,{method:'POST',body:'{}',timeoutMs:180000});
  send(res,{config:await readConfig(req.dashboard,id),drift:(await readDrift(req.dashboard)).filter(d=>d.serverId===req.params.serverId).map(driftView)});
 }));
 router.get('/drift',wrap(async(req,res)=>send(res,(await readDrift(req.dashboard)).map(driftView))));
 router.post('/drift/:id/approve',wrap(async(req,res)=>{
  const {id}=req.params;if(!DRIFT.test(id))fail('Invalid drift item');
  const item=(await readDrift(req.dashboard)).find(d=>d.id===id);
  if(!item)fail('This drift item no longer exists. It may have been resolved, or a newer sync replaced it.',404);
  const view=driftView(item);
  if(!view.actionable)fail('This drift item has no automated action. Resolve it directly.',409);
  if(req.body?.expectedRevision!==view.revision)fail('This drift item changed since you reviewed it. Review it again.',409);
  if(view.destructive&&req.body?.confirmName!==view.resourceName)fail(`Type ${view.resourceName} to confirm deleting it`);
  await reviewedRequest(req.dashboard,`/api/gitops/drift/${enc(id)}/approve`,{method:'POST',body:'{}',timeoutMs:310000});
  send(res,{ok:true,message:`Applied: ${view.description||view.kind}`});
 }));
 router.post('/drift/:id/reject',wrap(async(req,res)=>{
  const {id}=req.params;if(!DRIFT.test(id))fail('Invalid drift item');
  await reviewedRequest(req.dashboard,`/api/gitops/drift/${enc(id)}/reject`,{method:'POST',body:'{}'});send(res,{ok:true});
 }));
 router.get('/servers/:serverId/files',wrap(async(req,res)=>{
  const r=await reviewedRequest(req.dashboard,`/api/gitops/config/${server(req)}/files`,{timeoutMs:120000});
  send(res,(Array.isArray(r?.files)?r.files:[]).filter(f=>KINDS.includes(f?.kind)&&NAME.test(f?.name||'')).slice(0,1000).map(f=>({kind:f.kind,name:f.name,path:str(f.path,400)})));
 }));
 router.get('/servers/:serverId/file',wrap(async(req,res)=>{
  const id=server(req),{kind,name}=fileTarget(req.query.kind,req.query.name);
  const r=await reviewedRequest(req.dashboard,`/api/gitops/config/${id}/file?kind=${enc(kind)}&name=${enc(name)}`,{timeoutMs:120000});
  send(res,{kind,name,path:str(r?.path,400),exists:r?.exists===true,content:typeof r?.content==='string'?r.content.slice(0,MAX_FILE):''});
 }));
 router.put('/servers/:serverId/file',wrap(async(req,res)=>{
  const id=server(req),{kind,name}=fileTarget(req.body?.kind,req.body?.name),content=fileContent(req.body?.content,name);
  const r=await reviewedRequest(req.dashboard,`/api/gitops/config/${id}/file`,{method:'PUT',body:JSON.stringify({kind,name,content}),timeoutMs:120000});
  send(res,{ok:true,path:str(r?.path,400)});
 }));
 router.post('/servers/:serverId/file/revert',wrap(async(req,res)=>{
  const id=server(req),{kind,name}=fileTarget(req.body?.kind,req.body?.name);
  const r=await reviewedRequest(req.dashboard,`/api/gitops/config/${id}/file/revert`,{method:'POST',body:JSON.stringify({kind,name}),timeoutMs:120000});
  send(res,{ok:true,path:str(r?.path,400)});
 }));
 router.delete('/servers/:serverId/file',wrap(async(req,res)=>{
  const id=server(req),{kind,name}=fileTarget(req.query.kind,req.query.name);
  if(req.body?.confirmName!==name)fail(`Type ${name} to confirm removing its file`);
  await reviewedRequest(req.dashboard,`/api/gitops/config/${id}/file?kind=${enc(kind)}&name=${enc(name)}`,{method:'DELETE',timeoutMs:120000});
  send(res,{ok:true});
 }));
 router.get('/servers/:serverId/audit',wrap(async(req,res)=>{
  const id=server(req);send(res,auditView(await reviewedRequest(req.dashboard,`/api/operations/audit?limit=200&serverId=${id}`)));
 }));
 return router;
}
