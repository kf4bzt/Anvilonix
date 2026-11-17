const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function serviceDeclarationsUI({api,onSaved,onQueued}){
 let dialog,server='',inventory,review,draft,phase='list',error='',generation=0,controller,busy=false;
 function close(){generation++;controller?.abort();busy=false;inventory=null;review=null;draft=null;error='';if(dialog?.open)dialog.close();}
 function mount(){if(dialog)return;dialog=document.createElement('dialog');dialog.id='service-declarations-dialog';dialog.setAttribute('aria-labelledby','service-declarations-title');document.body.append(dialog);dialog.addEventListener('close',()=>{if(!dialog.open){generation++;controller?.abort();busy=false;}});dialog.addEventListener('cancel',close);globalThis.addEventListener('hashchange',close);}
 const endpoint=()=>`/api/workspace/servers/${encodeURIComponent(server)}/topology/services`;
 async function open(serverId,id=''){
  mount();close();server=serverId;phase='loading';controller=new AbortController();const version=++generation;render();dialog.showModal();
  try{inventory=await api(endpoint(),{signal:controller.signal,timeoutMs:30000});if(version!==generation)return;phase='list';if(id){const service=inventory.services.find(s=>s.id===id);if(!service)throw Error('Declaration is no longer present. Reload the inventory.');draft={...service,action:'update'};phase='edit';}render();}
  catch(e){if(version!==generation)return;phase='unavailable';error=e.message;render();}
 }
 const name=id=>inventory?.choices.find(n=>n.id===id)?.label||id;
 const dependencies=value=>`<ul>${value.dependsOn.map(id=>`<li>${esc(name(id))}<small class="muted"> ${esc(id)}</small></li>`).join('')}</ul>`;
 function list(){return `<p>Declared relationships describe administrator intent. They do not verify traffic or application health.</p><button class="primary" data-service-new>Declare a service</button>${inventory.services.map(s=>`<section class="service-record"><h3>${esc(s.label)}</h3>${dependencies(s)}<div class="workflow-actions"><button class="secondary" data-service-update="${esc(s.id)}">Edit ${esc(s.label)}</button><button class="secondary" data-service-delete="${esc(s.id)}">Delete ${esc(s.label)}</button></div></section>`).join('')||'<p>No service declarations in this connection.</p>'}`;}
 function edit(){
  const existing=new Set(draft.dependsOn||[]),choices=inventory.choices.filter(n=>n.id!=='service:'+draft.id&&(n.known||existing.has(n.id)));
  for(const id of existing)if(!choices.some(n=>n.id===id))choices.push({id,label:id,type:'unresolved',known:false});
  return `<form class="workspace-form" data-service-form><label>Service label<input name="label" maxlength="80" required value="${esc(draft.label||'')}"></label><label>Optional service URL<input name="url" type="url" maxlength="2048" value="${esc(draft.url||'')}" placeholder="https://service.example.test/"></label><p class="muted">HTTP(S) URLs without credentials, query strings or fragments. No URL is contacted.</p><label>Filter dependency choices<input type="search" data-service-filter placeholder="Resource or service name"></label><fieldset class="service-dependencies"><legend>Select 1–50 prerequisites</legend>${choices.map(n=>`<label class="service-dependency-choice"><input type="checkbox" name="dependency" value="${esc(n.id)}" ${existing.has(n.id)?'checked':''}><span>${esc(n.label)}<small>${esc(n.type)}${n.known?'':' · unconfirmed retained reference'}</small></span></label>`).join('')}</fieldset><p>Each selected prerequisite points to this service. Select the application’s dependencies, such as its database or hosting workload.</p><div class="workflow-actions"><button type="button" class="secondary" data-service-back>Back to declarations</button><button class="primary">Review changes</button></div></form>`;
 }
 function confirmation(){const label=(review.after||review.before).label;return `<h3>${esc({create:'Create',update:'Update',delete:'Delete'}[review.action])} ${esc(label)}</h3>${review.warnings.map(w=>`<p class="callout">${esc(w)}</p>`).join('')}${review.before?`<h4>Before</h4><p>${esc(review.before.label)}<br>${esc(review.before.url||'No URL')}</p>${dependencies(review.before)}`:''}${review.after?`<h4>After</h4><p>${esc(review.after.label)}<br>${esc(review.after.url||'No URL')}</p>${dependencies(review.after)}`:''}${review.incoming.length?`<h4>Declarations that reference this service</h4><ul>${review.incoming.map(s=>`<li>${esc(s.label)}</li>`).join('')}</ul>`:''}<form class="workspace-form" data-service-confirm><label>Type ${esc(label)} to confirm<input name="confirmLabel" required autocomplete="off"></label><div class="workflow-actions"><button type="button" class="secondary" data-service-back>Cancel review</button><button class="primary">${review.action==='delete'?'Delete declaration':'Save declaration'}</button></div></form>`;}
 function render(){
  dialog.innerHTML=`<div class="drawer-top"><div><p class="eyebrow">ANVILONIX / TOPOLOGY</p><h2 id="service-declarations-title">Service declarations</h2></div><button class="icon-button" data-service-close aria-label="Close service declarations">×</button></div><div class="workflow-body">${error?`<p class="callout" role="alert">${esc(error)}</p>`:''}${phase==='loading'?'<p role="status">Loading declarations and resource choices…</p>':phase==='list'?list():phase==='edit'?edit():phase==='review'?confirmation():phase==='pending'?'<p role="status">Checking declaration operation…</p>':phase==='result'?`<p>Change: ${esc(review?.action)} ${esc((review?.after||review?.before)?.label)}</p><p>Inspect Recent operations if completion is unconfirmed. Refresh the graph and declarations before starting another change.</p>`:'<button class="secondary" data-service-reload>Reload declarations</button>'}</div>`;
  dialog.querySelector('[data-service-close]').onclick=close;
  dialog.querySelector('[data-service-reload]')?.addEventListener('click',()=>open(server));
  dialog.querySelector('[data-service-new]')?.addEventListener('click',()=>{draft={action:'create',label:'',url:'',dependsOn:[]};error='';phase='edit';render();});
  dialog.querySelectorAll('[data-service-update]').forEach(b=>b.onclick=()=>{draft={...inventory.services.find(s=>s.id===b.dataset.serviceUpdate),action:'update'};phase='edit';error='';render();});
  dialog.querySelectorAll('[data-service-delete]').forEach(b=>b.onclick=()=>preview({action:'delete',id:b.dataset.serviceDelete}));
  dialog.querySelector('[data-service-back]')?.addEventListener('click',()=>{review=null;phase='list';error='';render();});
  dialog.querySelector('[data-service-filter]')?.addEventListener('input',e=>{const q=e.target.value.toLowerCase();dialog.querySelectorAll('.service-dependency-choice').forEach(el=>{el.hidden=!el.textContent.toLowerCase().includes(q);});});
  dialog.querySelector('[data-service-form]')?.addEventListener('submit',e=>{e.preventDefault();const f=new FormData(e.currentTarget);preview({...draft,label:f.get('label'),url:f.get('url'),dependsOn:f.getAll('dependency')});});
  dialog.querySelector('[data-service-confirm]')?.addEventListener('submit',e=>{e.preventDefault();apply(new FormData(e.currentTarget).get('confirmLabel'));});
 }
 async function preview(value){
  if(busy)return;if(value.action!=='delete')draft={...value};busy=true;const version=generation;dialog.querySelectorAll('button:not([data-service-close])').forEach(b=>b.disabled=true);
  try{const result=await api(endpoint()+'/preview',{method:'POST',body:JSON.stringify({...value,revision:inventory.revision}),signal:controller.signal,timeoutMs:30000});if(version!==generation)return;review={...result,requestId:crypto.randomUUID()};phase='review';error='';render();}
  catch(e){if(version!==generation)return;error=e.message;phase=e.status===400&&value.action!=='delete'?'edit':'unavailable';render();}
  finally{if(version===generation)busy=false;}
 }
 async function apply(confirmLabel){
  if(busy||!review)return;if(confirmLabel!==(review.after||review.before).label){error='Service label does not match.';render();return;}busy=true;const version=generation;phase='pending';error='';render();
  try{
   const job=await api(endpoint()+'/apply',{method:'POST',body:JSON.stringify({reviewId:review.reviewId,requestId:review.requestId,confirmLabel}),signal:controller.signal});if(version!==generation)return;onQueued?.();
   for(let count=0;count<40;count++){
    const result=await api('/api/workspace/operations/'+encodeURIComponent(job.id),{signal:controller.signal});if(version!==generation)return;
    if(result.status==='succeeded'){close();onSaved?.();return;}
    if(result.status==='needs-attention')throw Error(result.message||'Completion is unconfirmed. Inspect Recent operations.');
    await new Promise(resolve=>setTimeout(resolve,250));if(version!==generation)return;
   }
   error='The operation is still running. Inspect Recent operations before starting another change.';phase='result';render();
  }catch(e){if(version!==generation)return;error=e.timeout?'Completion is unconfirmed. Inspect Recent operations before retrying.':e.message;phase='result';render();}
  finally{if(version===generation)busy=false;}
 }
 return{open,close};
}
