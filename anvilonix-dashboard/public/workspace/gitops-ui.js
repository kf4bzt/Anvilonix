// GitOps: repository settings, drift review, the declared-file editor and the GitOps audit
// trail for one connection. Control runs the reconciler and owns the repository token; this
// page only reads and submits through the Dashboard's bounded routes.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp=v=>{const d=new Date(v);return v&&Number.isFinite(d.getTime())?d.toLocaleString():'Never';};
export const KIND_LABELS={instance:'Instance',profile:'Profile',network:'Network','storage-pool':'Storage pool'};
// Starting points that pass Control's validators. The nic example uses nictype/parent
// because `network:` only works for an Incus-managed network.
export const TEMPLATES={
 instance:'type: container\nimage: debian/12/cloud\ncpu: "2"\nmemory: "1GiB"\n# devices:\n#   - name: eth0\n#     type: nic\n#     values:\n#       nictype: bridged\n#       parent: br0\n',
 profile:'description: \ncpu: "2"\nmemory: "1GiB"\n# devices:\n#   - name: eth0\n#     type: nic\n#     values:\n#       nictype: bridged\n#       parent: br0\n',
 network:'type: bridge\ndescription: \nvalues:\n  ipv4.address: auto\n  ipv4.nat: "true"\n',
 'storage-pool':'driver: dir\ndescription: \nvalues: {}\n',
};
const TABS=[['repository','Repository'],['drift','Drift'],['files','Files'],['audit','Audit']];

export function gitopsUI({api,servers,changed}){
 let serverId='',tab='repository',config=null,drift=null,files=null,audit=null,loadedFor=null,busy='',note='',error='';
 let editor=null,confirm=null;
 // A background refresh rebuilds the page every 30 seconds, so anything typed lives here:
 // unsaved repository settings, the open file, typed confirmations, and the caret.
 let edits={},focus=null;
 const say=(msg,isError=false)=>{note=isError?'':msg;error=isError?msg:'';changed();};
 const base=()=>`/api/workspace/gitops/servers/${encodeURIComponent(serverId)}`;
 function reset(){serverId='';tab='repository';config=drift=files=audit=null;loadedFor=null;busy=note=error='';editor=confirm=null;edits={};focus=null;}
 async function load(){
  const id=serverId;loadedFor=id;config=drift=files=audit=null;
  try{const [c,d]=await Promise.all([api(`${base()}/config`),api('/api/workspace/gitops/drift')]);if(id!==serverId)return;config=c;drift=d;}
  catch(e){if(id===serverId)error=e.message;}
  changed();
  if(tab==='files')loadFiles();if(tab==='audit')loadAudit();
 }
 async function loadFiles(){const id=serverId;files=null;try{const f=await api(`${base()}/files`,{timeoutMs:130000});if(id===serverId)files=f;}catch(e){if(id===serverId){files=[];error=e.message;}}changed();}
 async function loadAudit(){const id=serverId;audit=null;try{const a=await api(`${base()}/audit`);if(id===serverId)audit=a;}catch(e){if(id===serverId){audit=[];error=e.message;}}changed();}
 async function run(label,fn){if(busy)return;busy=label;note=error='';changed();try{await fn();}catch(e){error=e.message;}finally{busy='';changed();}}
 const v=(k,d)=>Object.hasOwn(edits,k)?edits[k]:d;

 function repository(){
  if(!config)return '<p class="muted">Reading repository settings…</p>';
  const c=config,status=c.lastRunAt?`${c.lastOk?'<span class="pill good">Last sync succeeded</span>':'<span class="pill bad">Last sync failed</span>'} <span class="muted">${esc(stamp(c.lastRunAt))}</span>${c.lastError?`<p class="callout">${esc(c.lastError)}</p>`:''}`:'<span class="pill warn">Not synced yet</span>';
  return `<div class="gitops-status">${status}</div>
<form class="workspace-form" data-gitops-config><div class="form-grid">
<label>Repository URL<input name="url" value="${esc(v('url',c.url))}" placeholder="https://git.example.com/org/infra.git" autocomplete="off"></label>
<label>Branch<input name="branch" value="${esc(v('branch',c.branch))}" autocomplete="off"></label>
<label>Path in repository (optional)<input name="path" value="${esc(v('path',c.path))}" placeholder="servers/&lt;connection name&gt;" autocomplete="off"></label>
<label>Sync every (minutes)<input name="intervalMinutes" type="number" min="1" max="1440" value="${esc(v('intervalMinutes',c.intervalMinutes))}"></label></div>
<label>Access token ${c.tokenConfigured?'(stored; leave blank to keep it)':'(optional for public repositories; needs write access to save files)'}<input name="token" type="password" autocomplete="new-password" value="${esc(v('token',''))}"></label>
<label class="gateway-checkbox gitops-enable"><input type="checkbox" name="enabled" ${v('enabled',c.enabled)?'checked':''}> <span><b>Enable GitOps for this connection</b> — syncs on the schedule above; required for Sync now</span></label>
<label class="gateway-checkbox"><input type="checkbox" name="autoApplyInstanceConfig" ${v('autoApplyInstanceConfig',c.autoApplyInstanceConfig)?'checked':''}> Apply CPU, memory and cloud-init changes to declared instances without approval</label>
<p class="muted">Everything else, including creating or deleting resources, always waits for your approval in Drift.</p>
<div class="workflow-actions"><button class="primary" ${busy?'disabled':''}>Save settings</button><button type="button" class="secondary" data-gitops-sync ${busy||!c.configured||!c.enabled?'disabled':''}>${busy==='sync'?'Syncing…':'Sync now'}</button></div>${!busy&&(!c.configured||!c.enabled)?`<p class="muted gitops-sync-hint">${!c.configured?'Save a repository URL to enable Sync now.':'Sync now needs Enable GitOps ticked and saved.'}</p>`:''}</form>`;
 }
 function driftItems(){
  if(!drift)return '<p class="muted">Reading drift…</p>';
  const items=drift.filter(d=>d.serverId===serverId);
  if(!items.length)return `<p class="muted">No drift. The connection matches its declared files${config?.lastRunAt?` as of ${esc(stamp(config.lastRunAt))}`:''}.</p>`;
  return items.map(d=>{
   const diff=d.diff.length?`<div class="table-wrap"><table><thead><tr><th>FIELD</th><th>CURRENT</th><th>DECLARED</th></tr></thead><tbody>${d.diff.map(f=>`<tr><td>${esc(f.field)}</td><td><code>${esc(f.current||'(empty)')}</code></td><td><code>${esc(f.declared||'(empty)')}</code></td></tr>`).join('')}</tbody></table></div>`:'';
   const actions=!d.actionable?'<p class="muted">No automated action. Change the resource or its file directly.</p>'
    :`<div class="workspace-form">${d.destructive?`<label><span>Type <strong>${esc(d.resourceName)}</strong> to confirm deleting it</span><input data-gitops-confirm-drift="${esc(d.id)}" name="confirm-${esc(d.id)}" value="${esc(v('confirm-'+d.id,''))}" autocomplete="off"></label>`:''}<div class="workflow-actions"><button class="primary" data-gitops-approve="${esc(d.id)}" ${busy?'disabled':''}>${busy==='approve:'+d.id?'Applying…':'Approve'}</button><button class="secondary" data-gitops-reject="${esc(d.id)}" ${busy?'disabled':''}>Decline</button></div></div>`;
   return `<div class="gitops-drift${d.destructive?' destructive':''}"><div><strong>${esc(d.resourceName)}</strong> <span class="pill ${d.actionable?d.destructive?'bad':'warn':''}">${esc(d.kind.replace(/_/g,' '))}</span> <span class="muted">detected ${esc(stamp(d.detectedAt))}</span></div><p>${esc(d.description)}</p>${diff}${d.rollback?`<p class="muted">${esc(d.rollback)}</p>`:''}${actions}</div>`;
  }).join('')+'<p class="muted">Declining removes the item until the next sync finds the difference again.</p>';
 }
 function fileList(){
  if(editor)return fileEditor();
  const add=`<div class="workflow-actions">${Object.entries(KIND_LABELS).map(([k,l])=>`<button class="secondary" data-gitops-new="${k}">New ${l.toLowerCase()} file</button>`).join('')}</div>`;
  if(!config?.configured)return '<p class="muted">Save a repository in Repository first.</p>';
  if(!files)return '<p class="muted">Reading the repository…</p>'+add;
  const pending=confirm?`<div class="callout gitops-confirm workspace-form">${confirm.action==='revert'?`Revert <strong>${esc(confirm.name)}</strong> to its previous committed version? This pushes one commit that undoes only this file's last change.`:`Remove the ${esc(KIND_LABELS[confirm.kind].toLowerCase())} file <strong>${esc(confirm.name)}</strong> from the repository? Nothing on the connection is deleted now, but the next sync may propose removing a resource GitOps created.<label><span>Type <strong>${esc(confirm.name)}</strong> to confirm</span><input name="confirm-file" value="${esc(v('confirm-file',''))}" autocomplete="off"></label>`}<div class="workflow-actions"><button class="primary" data-gitops-confirm ${busy?'disabled':''}>${confirm.action==='revert'?'Revert file':'Remove file'}</button><button class="secondary" data-gitops-cancel>Cancel</button></div></div>`:'';
  return pending+(files.length?`<div class="table-wrap"><table><thead><tr><th>KIND</th><th>FILE</th><th></th></tr></thead><tbody>${files.map(f=>`<tr><td>${esc(KIND_LABELS[f.kind])}</td><td>${esc(f.name)}<small><code>${esc(f.path)}</code></small></td><td><div class="workflow-actions"><button class="secondary" data-gitops-edit="${esc(f.kind)}" data-name="${esc(f.name)}">Edit</button><button class="secondary" data-gitops-revert="${esc(f.kind)}" data-name="${esc(f.name)}">Revert</button><button class="secondary" data-gitops-delete="${esc(f.kind)}" data-name="${esc(f.name)}">Remove</button></div></td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">No declared files yet.</p>')+add;
 }
 function fileEditor(){
  const e=editor;
  return `<form class="workspace-form" data-gitops-editor><h3>${e.isNew?'New':'Edit'} ${esc(KIND_LABELS[e.kind].toLowerCase())} file</h3>
<label>Name<input name="name" value="${esc(e.isNew?v('name',''):e.name)}" ${e.isNew?'':'disabled'} autocomplete="off" required></label>
${e.loading?'<p class="muted">Reading the file…</p>':`<label>YAML<textarea name="content" rows="18" spellcheck="false" class="code-input">${esc(v('content',e.content))}</textarea></label>`}
<p class="muted">Saving commits and pushes this file. Nothing changes on the connection until the next sync proposes it and you approve it.</p>
<div class="workflow-actions"><button class="primary" ${busy||e.loading?'disabled':''}>${busy==='save'?'Pushing…':'Commit and push'}</button><button type="button" class="secondary" data-gitops-editor-close>Cancel</button></div></form>`;
 }
 function auditRows(){
  if(!audit)return '<p class="muted">Reading the audit trail…</p>';
  if(!audit.length)return '<p class="muted">No GitOps activity recorded for this connection yet.</p>';
  return `<div class="table-wrap"><table><thead><tr><th>TIME</th><th>USER</th><th>ACTION</th><th>RESOURCE</th><th>RESULT</th></tr></thead><tbody>${audit.map(e=>`<tr><td>${esc(stamp(e.timestamp))}</td><td>${esc(e.username)}${e.role?` <small class="muted">${esc(e.role)}</small>`:''}</td><td>${esc(e.action)}</td><td>${esc(e.resource)}</td><td><span class="pill ${e.outcome==='failure'?'bad':'good'}">${esc(e.outcome)}${e.status?` ${esc(e.status)}`:''}</span></td></tr>`).join('')}</tbody></table></div>`;
 }
 function render(){
  const active=document.activeElement,root=active?.closest?.('[data-gitops]');
  focus=root&&active.name?{name:active.name,start:active.selectionStart??null,end:active.selectionEnd??null}:null;
  const list=servers();
  if(!list.length)return '<section class="panel"><p class="muted">Register a connection in Incus Control to use GitOps.</p></section>';
  if(!list.some(s=>s.id===serverId)){serverId=list[0].id;loadedFor=null;}
  if(loadedFor!==serverId)Promise.resolve().then(load);
  const pending=drift?drift.filter(d=>d.serverId===serverId).length:0;
  const body={repository,drift:driftItems,files:fileList,audit:auditRows}[tab]();
  return `<section class="panel gitops" data-gitops><div class="panel-heading"><div><h2>GitOps</h2><p>Declare instances, profiles, networks and storage pools in a Git repository. Control compares them with the connection; you approve each change.</p></div>
<label class="gitops-server">Connection<select data-gitops-server>${list.map(s=>`<option value="${esc(s.id)}" ${s.id===serverId?'selected':''}>${esc(s.name||s.id)}</option>`).join('')}</select></label></div>
<nav class="gitops-tabs" aria-label="GitOps sections">${TABS.map(([k,l])=>`<button type="button" data-gitops-tab="${k}" ${k===tab?'aria-current="page" class="active"':''}>${l}${k==='drift'&&pending?` <b>${pending}</b>`:''}</button>`).join('')}</nav>
${note?`<p class="callout" role="status">${esc(note)}</p>`:''}${error?`<p class="callout" role="alert">${esc(error)}</p>`:''}
${body}</section>`;
 }
 function bind(){
  const root=document.querySelector('[data-gitops]');if(!root)return;
  root.querySelectorAll('input,textarea,select').forEach(el=>{if(!el.name||el.dataset.gitopsServer!==undefined)return;el.oninput=el.onchange=()=>{edits[el.name]=el.type==='checkbox'?el.checked:el.value;};});
  if(focus){const el=root.querySelector(`[name="${CSS.escape(focus.name)}"]`);if(el&&!el.disabled){el.focus();if(focus.start!==null)try{el.setSelectionRange(focus.start,focus.end);}catch{}}}
  root.querySelector('[data-gitops-server]').onchange=e=>{serverId=e.target.value;editor=confirm=null;edits={};note=error='';loadedFor=null;changed();};
  root.querySelectorAll('[data-gitops-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.gitopsTab;note=error='';confirm=null;if(tab==='files'&&!files&&config?.configured)loadFiles();if(tab==='audit'&&!audit)loadAudit();changed();});
  const cfg=root.querySelector('[data-gitops-config]');
  if(cfg)cfg.onsubmit=e=>{e.preventDefault();const f=new FormData(cfg);
   run('save-config',async()=>{config=await api(`${base()}/config`,{method:'PUT',body:JSON.stringify({url:f.get('url'),branch:f.get('branch'),path:f.get('path'),intervalMinutes:Number(f.get('intervalMinutes')),enabled:f.has('enabled'),autoApplyInstanceConfig:f.has('autoApplyInstanceConfig'),...(f.get('token')?{token:f.get('token')}:{})})});edits={};files=null;note='Repository settings saved.';});};
  root.querySelector('[data-gitops-sync]')?.addEventListener('click',()=>run('sync',async()=>{const r=await api(`${base()}/sync`,{method:'POST',body:'{}',timeoutMs:190000});config=r.config;drift=[...(drift||[]).filter(d=>d.serverId!==serverId),...r.drift];files=null;
   note=r.config.lastOk===false?'':`Sync finished. ${r.drift.length?`${r.drift.length} difference${r.drift.length===1?'':'s'} to review in Drift.`:'No drift.'}`;if(r.config.lastOk===false)error=`Sync failed: ${r.config.lastError||'no detail'}`;}));
  root.querySelectorAll('[data-gitops-approve]').forEach(b=>b.onclick=()=>{const d=drift.find(x=>x.id===b.dataset.gitopsApprove);if(!d)return;
   run('approve:'+d.id,async()=>{try{const r=await api(`/api/workspace/gitops/drift/${encodeURIComponent(d.id)}/approve`,{method:'POST',body:JSON.stringify({expectedRevision:d.revision,...(d.destructive?{confirmName:v('confirm-'+d.id,'')}:{})}),timeoutMs:320000});drift=drift.filter(x=>x.id!==d.id);delete edits['confirm-'+d.id];audit=null;note=r.message;}
    catch(e){if(/changed since you reviewed|no longer exists/.test(e.message))drift=await api('/api/workspace/gitops/drift').catch(()=>drift);throw e;}});});
  root.querySelectorAll('[data-gitops-reject]').forEach(b=>b.onclick=()=>{const id=b.dataset.gitopsReject;run('reject',async()=>{await api(`/api/workspace/gitops/drift/${encodeURIComponent(id)}/reject`,{method:'POST',body:'{}'});drift=drift.filter(x=>x.id!==id);note='Declined. The next sync shows it again if the difference remains.';});});
  root.querySelectorAll('[data-gitops-new]').forEach(b=>b.onclick=()=>{const kind=b.dataset.gitopsNew;editor={kind,name:'',isNew:true,content:TEMPLATES[kind],loading:false};confirm=null;edits={};note=error='';changed();});
  root.querySelectorAll('[data-gitops-edit]').forEach(b=>b.onclick=async()=>{const kind=b.dataset.gitopsEdit,name=b.dataset.name;editor={kind,name,isNew:false,content:'',loading:true};confirm=null;edits={};note=error='';changed();
   try{const r=await api(`${base()}/file?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name)}`,{timeoutMs:130000});if(editor?.name===name&&editor.kind===kind){editor.content=r.content;editor.loading=false;}}catch(e){if(editor?.name===name){editor=null;error=e.message;}}changed();});
  root.querySelectorAll('[data-gitops-revert],[data-gitops-delete]').forEach(b=>b.onclick=()=>{confirm={action:b.dataset.gitopsRevert!==undefined?'revert':'delete',kind:b.dataset.gitopsRevert??b.dataset.gitopsDelete,name:b.dataset.name};delete edits['confirm-file'];note=error='';changed();});
  root.querySelector('[data-gitops-cancel]')?.addEventListener('click',()=>{confirm=null;changed();});
  root.querySelector('[data-gitops-confirm]')?.addEventListener('click',()=>{const c=confirm;run('file',async()=>{
   if(c.action==='revert')await api(`${base()}/file/revert`,{method:'POST',body:JSON.stringify({kind:c.kind,name:c.name}),timeoutMs:130000});
   else await api(`${base()}/file?kind=${encodeURIComponent(c.kind)}&name=${encodeURIComponent(c.name)}`,{method:'DELETE',body:JSON.stringify({confirmName:v('confirm-file','')}),timeoutMs:130000});
   confirm=null;delete edits['confirm-file'];audit=null;note=c.action==='revert'?`Reverted ${c.name}. Run Sync now to see the change in Drift.`:`Removed ${c.name} from the repository.`;loadFiles();});});
  const ed=root.querySelector('[data-gitops-editor]');
  if(ed){
   ed.onsubmit=e=>{e.preventDefault();const name=editor.isNew?String(v('name','')).trim():editor.name,content=String(v('content',editor.content));
    run('save',async()=>{await api(`${base()}/file`,{method:'PUT',body:JSON.stringify({kind:editor.kind,name,content}),timeoutMs:130000});editor=null;edits={};audit=null;note=`Pushed ${name}. Run Sync now in Repository to see it as drift.`;loadFiles();});};
   root.querySelector('[data-gitops-editor-close]').onclick=()=>{editor=null;edits={};changed();};
  }
 }
 return {render,bind,reset};
}
