const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const size=v=>Number.isFinite(v)?(v/1024**3).toFixed(1)+' GiB':'Not reported';
const stamp=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString():'Not reported';
export function renderInsights(data,{showHidden=false}={}){
  const c=data.confidence.data,h=data.health.data,states=data.recommendations.data||{};
  const recommendations=c?.recommendations.filter(r=>showHidden||!['dismissed','resolved'].includes(states[r.id]?.status))||[];
  const confidence=data.confidence.status==='connected'?`<div class="insights-score"><div><strong>${c.score===null?'—':esc(c.score)}<small>/100</small></strong><span>${esc(c.label)}</span></div><p>Control score · ${c.workloadCount} workload(s)<br>Signal coverage: ${c.coverage===null?'Not reported':esc(c.coverage)+'%'}<br>Evaluated ${esc(stamp(c.evaluatedAt))}</p></div><div class="insights-signals">${c.signals.map(s=>`<div><small>${esc(s.label)}</small><strong>${s.availableCount&&s.score!==null?esc(s.score)+'%':'—'}</strong><small>${s.availableCount} / ${s.workloadCount} workloads with data</small></div>`).join('')}</div>${c.placementRisk?`<div class="callout">Placement risk: ${esc(c.placementRisk.message)}</div>`:''}`:'<p class="callout">Confidence unavailable. Missing signals do not mean the environment is healthy.</p>';
  const health=data.health.status==='connected'?`<details class="insights-health"><summary>Host health and storage</summary><p>${h.cpuThreads===null?'CPU not reported':esc(h.cpuThreads)+' CPU threads'} · Memory ${esc(size(h.memoryUsed))} / ${esc(size(h.memoryTotal))} · Incus ${esc(h.version||'Not reported')}</p><p class="muted">Reported by the connected endpoint. Pool capacities may overlap across cluster members.</p>${h.pools.map(p=>`<div class="mini-row"><div><strong>${esc(p.name)}</strong><small>${esc(p.driver)} · ${esc(p.status||'Not reported')}</small></div><span class="push">${esc(size(p.used))} / ${esc(size(p.total))}</span></div>`).join('')||'<p class="muted">No pool data reported.</p>'}</details>`:'<p class="muted">Host health unavailable; no all-clear is implied.</p>';
  return `${confidence}${health}<div class="insights-advisor-heading"><h3>Confidence Advisor</h3><label><input type="checkbox" data-insights-hidden ${showHidden?'checked':''}> Show dismissed / resolved</label></div>${data.recommendations.status!=='connected'?'<p class="callout">Recommendation history unavailable. Visibility controls are disabled.</p>':''}${recommendations.map(r=>{const status=states[r.id]?.status||'open';return `<article class="insights-recommendation"><div><strong>${esc(r.title)}</strong><span class="pill ${['critical','high'].includes(r.priority)?'warn':''}">${esc(r.priority)}</span></div><p>${esc(r.workload)} · ${esc(r.text)}</p><p class="muted">${esc(r.reason)}</p><small>${r.potentialGain===null?'':esc(r.potentialGain)+' potential workload points · '}Estimated ${r.estimatedMinutes===null?'time not reported':esc(r.estimatedMinutes)+' min'} · ${esc(status)}</small><button class="secondary" data-insight-key="${esc(r.id)}" data-insight-status="${status==='open'?'dismissed':'open'}" ${data.recommendations.status!=='connected'?'disabled':''}>${status==='open'?'Dismiss':'Reopen'}</button></article>`;}).join('')||`<p class="muted">${data.confidence.status!=='connected'?'Recommendations unavailable.':c.workloadCount===0?'No workloads to evaluate.':'No visible recommendations reported. This is not proof of recovery readiness.'}</p>`}<p class="muted">Advice does not run infrastructure changes. Dismissal changes your own visibility preference only. Potential points refer to the workload, not a guaranteed infrastructure score increase.</p>`;
}
// N-1 readiness: the worst single-host failure for this connection, from Control's failure model.
export function renderReadiness(r){
  if(!r)return '';
  const worst=r.members.find(m=>m.member===r.worst);
  if(!worst)return `<div class="callout">Failure readiness: no online hosts to assess.</div>`;
  const s=worst.summary,lossy=s.needsRestore+s.pinned+s.noCapacity,tone=worst.quorum==='lost'||s.services.down||lossy?'bad':s.unknown||!r.complete?'warn':'good';
  const line=r.standalone?`Standalone server: if it fails, ${s.needsRestore} workload(s) need restore from backup.`
    :`If any one host fails, the worst case is <strong>${esc(worst.member)}</strong>: ${lossy} workload(s) cannot simply restart elsewhere${s.unknown?`, ${s.unknown} unknown`:''}${worst.quorum==='lost'?', and cluster quorum is lost':''}.`;
  return `<div class="callout" data-readiness><span class="pill ${tone}">N-1 readiness</span> ${line} ${s.services.down} of ${s.services.affected} dependent service(s) down.${r.complete?'':' Coverage is incomplete.'} <small>Read-only model · open Topology and select a host for detail.</small></div>`;
}
export function insightsUI({api,changed}){
  let serverId='',data=null,loading=false,checked=0,error='',generation=0,controller,showHidden=false,readiness=null,readinessChecked=0;
  const reset=()=>{generation++;controller?.abort();serverId='';data=null;loading=false;checked=0;error='';showHidden=false;readiness=null;readinessChecked=0;};
  // Readiness reads capacity for every member, so refresh it at most every five minutes unless forced.
  async function loadReadiness(id,version,force){
    if(!force&&readiness?.serverId===id&&Date.now()-readinessChecked<300000)return;
    try{const r=await api(`/api/workspace/servers/${encodeURIComponent(id)}/topology/failure-readiness`,{signal:controller.signal,timeoutMs:50000});if(version!==generation)return;readiness={...r,serverId:id};}
    catch{if(version!==generation)return;readiness=null;}
    readinessChecked=Date.now();
  }
  async function load(id,{force=false}={}){
    if(!id)return;if(id===serverId&&(loading||(!force&&checked&&Date.now()-checked<60000)))return;
    const version=++generation;controller?.abort();controller=new AbortController();if(id!==serverId){data=null;showHidden=false;readiness=null;}serverId=id;loading=true;error='';changed();
    loadReadiness(id,version,force).then(()=>{if(version===generation&&!loading)changed();});
    try{const result=await api(`/api/workspace/servers/${encodeURIComponent(id)}/insights${force?'?refresh=1':''}`,{signal:controller.signal});if(version!==generation)return;data=result;checked=Date.now();}
    catch(e){if(version!==generation)return;data=null;error='Confidence and health could not be read. Retry to check the current signals.';checked=Date.now();}
    finally{if(version===generation){loading=false;changed();}}
  }
  function render(servers){
    const id=servers.some(s=>s.id===serverId)?serverId:servers[0]?.id||'';
    return `<section class="panel" data-insights-panel><div class="panel-heading"><div><h2>Infrastructure confidence</h2><p>Operational signals and advice from Incus Control, per connection.</p></div><button class="secondary" data-insights-refresh ${loading||!id?'disabled':''}>Refresh signals</button></div><label class="insights-connection">Incus connection<select data-insights-server>${servers.map(s=>`<option value="${esc(s.id)}" ${s.id===id?'selected':''}>${esc(s.name)}</option>`).join('')}</select></label><div role="status">${loading?'<p class="muted">Reading confidence and host health…</p>':''}${error?'<p class="callout">'+esc(error)+'</p>':''}</div>${readiness?.serverId===id?renderReadiness(readiness):''}${data&&data.serverId===id?renderInsights(data,{showHidden}):!loading&&!error?'<p class="muted">'+(id?'Loading operational signals…':'No Incus connections available.')+'</p>':''}${data?`<small class="muted">Checked ${esc(stamp(data.checkedAt))}${loading?' · Refreshing; displayed values are from the previous check.':''}</small>`:''}</section>`;
  }
  function bind(){
    const select=document.querySelector('[data-insights-server]');if(!select)return;
    select.onchange=()=>load(select.value);document.querySelector('[data-insights-refresh]').onclick=()=>load(select.value,{force:true});
    document.querySelector('[data-insights-hidden]')?.addEventListener('change',e=>{showHidden=e.target.checked;changed();});
    document.querySelectorAll('[data-insight-key]').forEach(b=>b.onclick=async()=>{const id=serverId,version=generation;b.disabled=true;try{await api(`/api/workspace/servers/${encodeURIComponent(id)}/recommendations/${encodeURIComponent(b.dataset.insightKey)}`,{method:'PUT',body:JSON.stringify({status:b.dataset.insightStatus})});if(version===generation)await load(id,{force:true});}catch{if(version!==generation)return;error='Recommendation visibility could not be saved. Refresh signals before trying again.';changed();}});
    load(select.value);
  }
  return {render,bind,reset};
}
