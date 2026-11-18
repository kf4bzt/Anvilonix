const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Escape first, then convert a small markdown subset (paragraphs, bold, inline code,
// fenced code, bullet lists, pipe tables). Model output never reaches the page unescaped.
export function renderMarkdown(text){
 const inline=s=>s.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>').replace(/`([^`]+?)`/g,'<code>$1</code>');
 const lines=esc(text).split('\n'),blocks=[];let i=0;
 while(i<lines.length){
  if(/^\s*$/.test(lines[i])){i++;continue;}
  if(/^\s*```\S*\s*$/.test(lines[i])){i++;const code=[];while(i<lines.length&&!/^\s*```\s*$/.test(lines[i]))code.push(lines[i++]);if(i<lines.length)i++;blocks.push(`<pre><code>${code.join('\n')}</code></pre>`);continue;}
  if(/^\s*\|.*\|\s*$/.test(lines[i])&&lines[i+1]&&/^\s*\|[\s:|-]+\|\s*$/.test(lines[i+1])){
   const row=r=>r.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(c=>c.trim()),head=row(lines[i]);i+=2;const rows=[];
   while(i<lines.length&&/^\s*\|.*\|\s*$/.test(lines[i]))rows.push(row(lines[i++]));
   blocks.push(`<div class="table-wrap"><table><thead><tr>${head.map(c=>`<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);continue;
  }
  if(/^\s*[-*]\s+/.test(lines[i])){const items=[];while(i<lines.length&&/^\s*[-*]\s+/.test(lines[i]))items.push(lines[i++].replace(/^\s*[-*]\s+/,''));blocks.push(`<ul>${items.map(t=>`<li>${inline(t)}</li>`).join('')}</ul>`);continue;}
  const para=[];while(i<lines.length&&!/^\s*$/.test(lines[i])&&!/^\s*```/.test(lines[i])&&!/^\s*[-*]\s+/.test(lines[i])&&!/^\s*\|.*\|\s*$/.test(lines[i]))para.push(lines[i++]);
  if(!para.length)para.push(lines[i++]);
  blocks.push(`<p>${inline(para.join('<br>'))}</p>`);
 }
 return blocks.join('');
}
// Server-Sent Events from a fetch body: yields each JSON `data:` event.
export async function* readEvents(body){
 const reader=body.getReader(),decoder=new TextDecoder();let buffer='';
 for(;;){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let cut;
  while((cut=buffer.indexOf('\n\n'))!==-1){const frame=buffer.slice(0,cut);buffer=buffer.slice(cut+2);const data=frame.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');if(data){try{yield JSON.parse(data);}catch{}}}}
}

export function assistantUI({api,changed,user,fetchFn=(...a)=>fetch(...a),storage=globalThis.localStorage}){
 let messages=[],busy=false,controller=null,status=null,config=null,usage=null,settingsOpen=false,error='',loadedFor=null;
 // A background refresh rebuilds the page every 30 seconds, so typed text lives here,
 // not in the DOM: the message draft, unsaved settings edits, and where the caret was.
 let draft='',edits={},focus=null;
 const key=()=>`anvilonix.jarvis.v1:${user()?.username||''}`;
 const save=()=>{try{storage?.setItem(key(),JSON.stringify(messages.slice(-100)));}catch{}};
 const load=()=>{try{const v=JSON.parse(storage?.getItem(key())||'[]');messages=Array.isArray(v)?v.filter(m=>m&&typeof m.content==='string'&&['user','assistant','system'].includes(m.role)):[];}catch{messages=[];}loadedFor=key();};
 // Load once per signed-in user, before anything holds references to message objects.
 const ensureLoaded=()=>{if(loadedFor!==key())load();};
 function reset(){controller?.abort();controller=null;busy=false;messages=[];status=null;config=null;usage=null;settingsOpen=false;error='';loadedFor=null;draft='';edits={};focus=null;}
 const fieldKey=el=>el?.name&&el.closest?.('[data-jarvis-form],[data-jarvis-config],[data-jarvis-policy]')?`${el.form?.dataset.jarvisForm!==undefined?'message':el.form?.dataset.jarvisConfig!==undefined?'config':'policy'}:${el.name}${el.type==='checkbox'?`:${el.value}`:''}`:null;
 const edited=(k,v)=>Object.hasOwn(edits,k)?edits[k]:v;
 async function refreshStatus(){try{status=await api('/api/workspace/assistant/status');}catch(e){status={enabled:false,error:e.message};}changed();}
 async function send(text){
  ensureLoaded();if(busy||!text.trim())return;error='';busy=true;
  messages.push({role:'user',content:text.trim()});const reply={role:'assistant',content:'',pendingAction:null};messages.push(reply);save();changed();
  controller=new AbortController();
  try{
   const history=messages.filter(m=>m!==reply&&(m.role==='user'||m.role==='assistant')&&m.content).map(m=>({role:m.role,content:m.content}));
   const res=await fetchFn('/api/workspace/assistant/chat/stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:history}),signal:controller.signal});
   if(!res.ok){let msg='Jarvis is unavailable';try{msg=(await res.json()).error||msg;}catch{}throw new Error(msg);}
   let finished=false;
   for await(const evt of readEvents(res.body)){
    if(evt.type==='token'){reply.content+=String(evt.text||'');changed();}
    else if(evt.type==='round_continue'){reply.content='';changed();}
    else if(evt.type==='done'){finished=true;reply.content=String(evt.reply||'');if(evt.pendingAction?.id)reply.pendingAction={id:String(evt.pendingAction.id),description:String(evt.pendingAction.description||''),rollback:String(evt.pendingAction.rollback||''),recreate:!!evt.pendingAction.recreate,resolved:null};if(evt.trimmed)messages.splice(messages.indexOf(reply),0,{role:'system',content:'Earlier messages were trimmed to stay within length limits.'});}
    else if(evt.type==='error')throw new Error(String(evt.message||'Jarvis reported an error'));
   }
   if(!finished)throw new Error('The connection was interrupted before Jarvis finished replying');
  }catch(e){
   if(!reply.content&&!reply.pendingAction)messages.splice(messages.indexOf(reply),1);
   if(e.name!=='AbortError')messages.push({role:'system',content:`Jarvis could not reply: ${e.message}`});
  }finally{busy=false;controller=null;save();changed();}
 }
 async function decide(index,decision,confirmRecreate){
  const pa=messages[index]?.pendingAction;if(!pa||pa.resolved)return;
  try{const r=await api(`/api/workspace/assistant/actions/${encodeURIComponent(pa.id)}/${decision}`,{method:'POST',body:JSON.stringify(confirmRecreate?{confirmRecreate:true}:{}),timeoutMs:310000});
   pa.resolved=decision==='approve'?'approved':'rejected';if(decision==='approve'&&r?.message)pa.result=String(r.message);}
  catch(e){pa.resolved=/expired|already resolved/i.test(e.message)?'expired':`error:${e.message}`;}
  save();changed();
 }
 async function openSettings(){settingsOpen=true;edits={};changed();try{[config,usage]=await Promise.all([api('/api/workspace/assistant/config'),api('/api/workspace/assistant/usage').catch(()=>null)]);}catch(e){error=e.message;}changed();}
 function card(m,i){
  const pa=m.pendingAction;if(!pa)return '';
  const rollback=pa.rollback?`<p class="muted">Undo: ${esc(pa.rollback)}</p>`:'';
  if(pa.resolved==='approved')return `<div class="callout">Done: ${esc(pa.description)}${pa.result?` · ${esc(pa.result)}`:''}${rollback}</div>`;
  if(pa.resolved==='rejected')return `<div class="callout">Declined: ${esc(pa.description)}</div>`;
  if(pa.resolved==='expired')return `<div class="callout">This proposal expired or was already resolved: ${esc(pa.description)}</div>`;
  if(pa.resolved)return `<div class="callout">Failed: ${esc(pa.description)} (${esc(pa.resolved.slice(6))})</div>`;
  return `<div class="jarvis-proposal"><strong>Proposed action</strong><p>${esc(pa.description)}</p>${rollback}${pa.recreate?`<label><input type="checkbox" data-jarvis-recreate="${i}"> I understand the existing instance is permanently deleted and recreated</label>`:''}<div class="workflow-actions"><button class="primary" data-jarvis-approve="${i}">Approve</button><button class="secondary" data-jarvis-reject="${i}">Decline</button></div><p class="muted">Nothing runs until you approve. Control re-checks your role and the administrator policy at approval.</p></div>`;
 }
 function settings(){
  if(!settingsOpen)return '';if(!config)return `<section class="panel"><p class="muted">${error?esc(error):'Reading Jarvis settings…'}</p></section>`;
  const actions=config.availableActions||config.disabledActions||[],num=v=>v===null||v===undefined?'':String(v);
  const t=usage?.totals;
  return `<section class="panel" data-jarvis-settings-panel><div class="panel-heading"><div><h2>Jarvis settings</h2><p>Provider credentials are stored encrypted in Incus Control and never shown again.</p></div><button class="secondary" data-jarvis-settings-close>Close</button></div>${error?`<p class="callout" role="status">${esc(error)}</p>`:''}
<form class="workspace-form" data-jarvis-config><div class="form-grid"><label>Provider<select name="provider">${['','anthropic','openai','gemini','openrouter','ollama'].map(p=>`<option value="${p}" ${p===edited('config:provider',config.provider)?'selected':''}>${p||'Disabled'}</option>`).join('')}</select></label><label>Model<input name="model" value="${esc(edited('config:model',config.model))}" autocomplete="off"></label><label>Base URL (optional)<input name="baseUrl" value="${esc(edited('config:baseUrl',config.baseUrl))}" autocomplete="off"></label></div>
<label>API key ${config.hasCredential?'(stored; leave blank to keep it)':''}<input name="apiKey" type="password" autocomplete="new-password" value="${esc(edited('config:apiKey',''))}"></label>
<div class="form-grid"><label>Input price per million tokens (USD)<input name="pricePerMillionInputTokens" type="number" min="0" step="any" value="${esc(edited('config:pricePerMillionInputTokens',num(config.pricePerMillionInputTokens)))}"></label><label>Output price per million tokens (USD)<input name="pricePerMillionOutputTokens" type="number" min="0" step="any" value="${esc(edited('config:pricePerMillionOutputTokens',num(config.pricePerMillionOutputTokens)))}"></label></div>
<div class="workflow-actions"><button class="primary">Save settings</button><button type="button" class="secondary" data-jarvis-test>Test connection</button><button type="button" class="secondary" data-jarvis-clear>Remove provider</button></div></form>
<h3>Actions Jarvis may propose</h3><p class="muted">Turned-off actions are never proposed and are refused again at approval time.</p><form class="workspace-form" data-jarvis-policy>${actions.map(a=>`<label class="gateway-checkbox"><input type="checkbox" name="allow" value="${esc(a)}" ${edited(`policy:allow:${a}`,!config.disabledActions.includes(a))?'checked':''}> ${esc(a.replace(/_/g,' '))}</label>`).join('')||'<p class="muted">Update Incus Control to list the available actions.</p>'}<div class="workflow-actions"><button class="secondary" ${actions.length?'':'disabled'}>Save action policy</button></div></form>
<h3>Usage</h3>${t?`<p>${esc(t.inputTokens??0)} input · ${esc(t.outputTokens??0)} output tokens${typeof t.estimatedCostUsd==='number'?` · about $${t.estimatedCostUsd.toFixed(2)}`:''}</p><button class="secondary" data-jarvis-usage-reset>Reset usage</button>`:'<p class="muted">Usage unavailable.</p>'}</section>`;
 }
 function render(){
  ensureLoaded();
  const active=document.activeElement,k=fieldKey(active);focus=k?{key:k,start:active.selectionStart??null,end:active.selectionEnd??null}:null;
  const enabled=status?.enabled===true;
  const thread=messages.map((m,i)=>m.role==='system'?`<p class="muted jarvis-note">${esc(m.content)}</p>`:`<div class="jarvis-message ${m.role}"><small>${m.role==='user'?'You':'Jarvis'}</small>${m.role==='user'?`<p>${esc(m.content).replace(/\n/g,'<br>')}</p>`:(m.content?renderMarkdown(m.content):busy&&i===messages.length-1?'<p class="muted">Thinking…</p>':'')}${card(m,i)}</div>`).join('');
  return `<section class="panel jarvis" data-jarvis><div class="panel-heading"><div><h1>Jarvis</h1><p>Ask about your infrastructure. Jarvis reads live state; any change is a proposal you approve.</p></div><div class="workflow-actions"><button class="secondary" data-jarvis-new ${busy?'disabled':''}>New conversation</button><button class="secondary" data-jarvis-settings>Settings</button></div></div>
${status===null?'<p class="muted">Checking Jarvis…</p>':enabled?'':`<div class="callout">Jarvis has no AI provider configured${status.error?` (${esc(status.error)})`:''}. Open Settings to add one.</div>`}
<div class="jarvis-thread" aria-live="polite">${thread||'<p class="muted">No messages yet. Try “Which instances are stopped?” or “Why is lab03 using so much memory?”</p>'}</div>
<form class="jarvis-input" data-jarvis-form><textarea name="text" rows="3" placeholder="Message Jarvis" ${enabled?'':'disabled'} required>${esc(draft)}</textarea><div class="workflow-actions">${busy?'<button type="button" class="secondary" data-jarvis-stop>Stop</button>':''}<button class="primary" ${enabled&&!busy?'':'disabled'}>Send</button></div></form></section>${settings()}`;
 }
 function bind(){
  const root=document.querySelector('[data-jarvis]');if(!root)return;
  if(status===null)refreshStatus();
  const thread=root.querySelector('.jarvis-thread');if(thread)thread.scrollTop=thread.scrollHeight;
  root.querySelector('[data-jarvis-form]').onsubmit=e=>{e.preventDefault();if(busy)return;const text=String(new FormData(e.target).get('text')||'');if(!text.trim())return;draft='';send(text);};
  document.querySelectorAll('[data-jarvis-form],[data-jarvis-config],[data-jarvis-policy]').forEach(f=>f.oninput=f.onchange=e=>{const k=fieldKey(e.target);if(!k)return;if(k==='message:text')draft=e.target.value;else edits[k]=e.target.type==='checkbox'?e.target.checked:e.target.value;});
  if(focus){const el=[...document.querySelectorAll('[data-jarvis] [name],[data-jarvis-settings-panel] [name]')].find(x=>fieldKey(x)===focus.key);if(el&&!el.disabled){el.focus();if(focus.start!==null)try{el.setSelectionRange(focus.start,focus.end);}catch{}}}
  root.querySelector('[data-jarvis-form] textarea').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();e.target.form.requestSubmit();}};
  root.querySelector('[data-jarvis-stop]')?.addEventListener('click',()=>controller?.abort());
  root.querySelector('[data-jarvis-new]').onclick=()=>{messages=[];save();changed();};
  root.querySelector('[data-jarvis-settings]').onclick=openSettings;
  root.querySelectorAll('[data-jarvis-approve]').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.jarvisApprove),box=root.querySelector(`[data-jarvis-recreate="${i}"]`);if(box&&!box.checked){box.focus();return;}b.disabled=true;decide(i,'approve',!!box?.checked);});
  root.querySelectorAll('[data-jarvis-reject]').forEach(b=>b.onclick=()=>{b.disabled=true;decide(Number(b.dataset.jarvisReject),'reject');});
  const panel=document.querySelector('[data-jarvis-settings-panel]');if(!panel)return;
  const note=msg=>{error=msg;changed();};
  panel.querySelector('[data-jarvis-settings-close]').onclick=()=>{settingsOpen=false;edits={};changed();};
  const form=panel.querySelector('[data-jarvis-config]'),body=()=>{const f=new FormData(form),v=k=>f.get(k);return {provider:v('provider'),model:v('model'),baseUrl:v('baseUrl'),apiKey:v('apiKey')||undefined,pricePerMillionInputTokens:v('pricePerMillionInputTokens')===''?null:Number(v('pricePerMillionInputTokens')),pricePerMillionOutputTokens:v('pricePerMillionOutputTokens')===''?null:Number(v('pricePerMillionOutputTokens'))};};
  if(form){
   form.onsubmit=async e=>{e.preventDefault();try{config=await api('/api/workspace/assistant/config',{method:'PUT',body:JSON.stringify(body())});for(const k of Object.keys(edits))if(k.startsWith('config:'))delete edits[k];await refreshStatus();note('Settings saved.');}catch(err){note(err.message);}};
   panel.querySelector('[data-jarvis-test]').onclick=async()=>{try{const r=await api('/api/workspace/assistant/config/test',{method:'POST',body:JSON.stringify(body()),timeoutMs:120000});note(r.ok?'Connection test passed.':`Connection test failed: ${r.error||'no detail'}`);}catch(err){note(err.message);}};
   panel.querySelector('[data-jarvis-clear]').onclick=async()=>{try{await api('/api/workspace/assistant/config',{method:'DELETE'});config=await api('/api/workspace/assistant/config');for(const k of Object.keys(edits))if(k.startsWith('config:'))delete edits[k];await refreshStatus();note('Provider removed.');}catch(err){note(err.message);}};
  }
  const policy=panel.querySelector('[data-jarvis-policy]');
  if(policy)policy.onsubmit=async e=>{e.preventDefault();const allowed=new Set(new FormData(policy).getAll('allow')),all=config.availableActions||config.disabledActions||[];try{config=await api('/api/workspace/assistant/policy',{method:'PUT',body:JSON.stringify({disabledActions:all.filter(a=>!allowed.has(a))})});for(const k of Object.keys(edits))if(k.startsWith('policy:'))delete edits[k];note('Action policy saved.');}catch(err){note(err.message);}};
  panel.querySelector('[data-jarvis-usage-reset]')?.addEventListener('click',async()=>{try{await api('/api/workspace/assistant/usage/reset',{method:'POST',body:'{}'});usage=await api('/api/workspace/assistant/usage');note('Usage reset.');}catch(err){note(err.message);}});
 }
 return{render,bind,reset};
}
