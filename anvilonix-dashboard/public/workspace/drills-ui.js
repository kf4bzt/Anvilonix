const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString():'—';
const duration=s=>Number.isFinite(s)?(s>=60?`${Math.floor(s/60)}m${String(s%60).padStart(2,'0')}s`:`${s}s`):'—';
export const OUTCOMES={passed:['Passed','good'],degraded:['Degraded','warn'],inconclusive:['Inconclusive','warn'],failed:['Failed','bad']};
const outcome=d=>d.status==='running'?`<span class="pill blue">Running · ${esc(d.step)}</span>`:(([label,tone])=>`<span class="pill ${tone}">${esc(label)}</span>`)(OUTCOMES[d.outcome]||['No result','warn']);
const cleanup=d=>d.cleanup==='deleted'?'<small>Copy deleted</small>':d.cleanup==='pending'?'':`<small class="pill ${d.cleanup==='failed'?'bad':'warn'}">Copy ${d.cleanup==='failed'?'not deleted':'not cleaned up (uncertain)'}</small>`;
export function renderDrills(rows){
 if(!rows.length)return '<p class="muted">No restore drills yet. Open Recovery points for an instance with S3 backups and choose Run restore drill.</p>';
 return `<div class="table-wrap"><table><thead><tr><th>INSTANCE / BACKUP</th><th>RESULT</th><th>RECOVERY TIME</th><th>DETAIL</th></tr></thead><tbody>${rows.map(d=>`<tr><td><strong>${esc(d.instance)}</strong><small>${esc(d.backupName)}</small><small>${esc(stamp(d.startedAt))} · ${esc(d.username)}</small></td><td>${outcome(d)}${cleanup(d)}</td><td>${duration(d.timings?.recoverySeconds)}<small>import ${duration(d.timings?.importSeconds)} · boot ${duration(d.timings?.bootSeconds)}</small></td><td>${esc(d.message)}${d.checks?.agent?`<small>systemd ${esc(d.checks.init||'—')} · listening ${esc((d.checks.listeningPorts||[]).join(', ')||'none')}${d.checks.missingPorts?.length?` · missing ${esc(d.checks.missingPorts.join(', '))}`:''}</small>`:''}</td></tr>`).join('')}</tbody></table></div>`;
}
// Latest finished drill per instance (rows arrive newest first), optionally per backup.
export function latestDrills(rows,{byBackup=false}={}){
 const latest=new Map();
 for(const d of rows||[])if(d.status!=='running'&&d.outcome){const key=byBackup?`${d.sourceId}/${d.instance}/${d.backupName}`:d.instance;if(!latest.has(key))latest.set(key,d);}
 return latest;
}
const day=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleDateString():'—';
export function drillBadge(d,{empty='Restore not verified'}={}){
 if(!d)return `<span class="pill warn">${esc(empty)}</span>`;
 const [label,tone]=OUTCOMES[d.outcome]||['No result','warn'];
 return `<span class="pill ${tone}">Drill ${esc(label.toLowerCase())} · ${esc(day(d.finishedAt||d.startedAt))}${Number.isFinite(d.timings?.recoverySeconds)?` · ${duration(d.timings.recoverySeconds)}`:''}</span>`;
}
// Read drills for a connection; a missing or failing drills module is simply "no evidence".
export async function readLatestDrills(api,serverId,options){
 try{return latestDrills(await api('/api/workspace/drills?serverId='+encodeURIComponent(serverId)),options);}catch{return new Map();}
}
export function drillSummary(rows,now=Date.now()){
 const recent=(rows||[]).filter(d=>d.status!=='running'&&Date.parse(d.finishedAt||d.startedAt)>=now-30*86400000);
 const proven=new Set(recent.filter(d=>d.outcome==='passed').map(d=>d.instance)),drilled=new Set(recent.map(d=>d.instance));
 return {proven:proven.size,drilled:drilled.size,runs:recent.length};
}
// Protection → Restore drills: history per connection plus leftover drill copies.
export function drillsUI({api,changed}){
 let serverId='',rows=null,leftovers=null,error='',loading=false,generation=0,timer;
 const reset=()=>{generation++;clearTimeout(timer);serverId='';rows=null;leftovers=null;error='';loading=false;};
 async function load(id){
  if(!id)return;const version=++generation;clearTimeout(timer);if(id!==serverId){rows=null;leftovers=null;}serverId=id;loading=true;error='';changed();
  try{
   const [history,left]=await Promise.all([api('/api/workspace/drills?serverId='+encodeURIComponent(id)),api('/api/workspace/drills/leftovers?serverId='+encodeURIComponent(id)).catch(()=>null)]);
   if(version!==generation)return;rows=history;leftovers=left?.copies??null;
   // Follow a running drill until it finishes.
   if(rows.some(d=>d.status==='running'))timer=setTimeout(()=>{if(document.querySelector('[data-drills-panel]'))load(id);},10000);
  }catch{if(version!==generation)return;error='Restore drills could not be read. Retry to check again.';}
  finally{if(version===generation){loading=false;changed();}}
 }
 function render(servers){
  const id=servers.some(s=>s.id===serverId)?serverId:servers[0]?.id||'';
  const left=leftovers?.length?`<h3>Leftover drill copies</h3><p class="muted">Instances carrying the drill label: interrupted drills or copies whose cleanup failed. Deleting checks the label and UUID again.</p>${leftovers.map(c=>`<form class="workspace-form" data-drill-leftover="${esc(c.name)}" data-drill-uuid="${esc(c.uuid)}"><p><strong>${esc(c.name)}</strong> · ${esc(c.status)} · ${esc(c.drillId)}${c.active?' · <span class="pill blue">running drill</span>':''}</p>${c.active?'':`<label>Type ${esc(c.name)} to delete<input name="confirmName" autocomplete="off" required></label><button class="secondary">Delete drill copy</button>`}</form>`).join('')}`:'';
  return `<section class="panel" data-drills-panel><div class="panel-heading"><div><h2>Restore drills</h2><p>Isolated copies restored from S3, booted, checked from inside and deleted. Proof that a backup recovers, per recovery point.</p></div><button class="secondary" data-drills-refresh ${loading||!id?'disabled':''}>Refresh drills</button></div><label class="insights-connection">Incus connection<select data-drills-server>${servers.map(s=>`<option value="${esc(s.id)}" ${s.id===id?'selected':''}>${esc(s.name)}</option>`).join('')}</select></label><div role="status">${loading&&!rows?'<p class="muted">Reading restore drills…</p>':''}${error?`<p class="callout">${esc(error)}</p>`:''}</div>${rows&&serverId===id?(rows.length?(({proven,drilled,runs})=>`<p class="muted">Last 30 days: ${runs} drill(s) across ${drilled} instance(s); ${proven} instance(s) with a passed restore.</p>`)(drillSummary(rows)):'')+renderDrills(rows)+left:''}</section>`;
 }
 function bind(){
  const select=document.querySelector('[data-drills-server]');if(!select)return;
  select.onchange=()=>load(select.value);document.querySelector('[data-drills-refresh]').onclick=()=>load(select.value);
  document.querySelectorAll('[data-drill-leftover]').forEach(form=>form.onsubmit=async e=>{
   e.preventDefault();const button=form.querySelector('button');button.disabled=true;
   try{await api('/api/workspace/drills/leftovers/'+encodeURIComponent(form.dataset.drillLeftover)+'/delete',{method:'POST',body:JSON.stringify({serverId,expectedUuid:form.dataset.drillUuid,confirmName:new FormData(form).get('confirmName')})});await load(serverId);}
   catch(err){error=err.message||'The drill copy could not be deleted.';changed();}finally{if(button.isConnected)button.disabled=false;}
  });
  if(!rows&&!loading)load(select.value);
 }
 return{render,bind,reset,load};
}
