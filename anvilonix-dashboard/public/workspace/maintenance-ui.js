import {drillBadge,readLatestDrills} from './drills-ui.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const supported=new Set(['host','instance','network','pool']);
export function maintenanceUI({api,changed,reviewMove,reviewEvacuate,recordRun}){
 let drills=new Map(),context=null,data=null,error='',loading=false,generation=0,controller;
 function reset(){generation++;controller?.abort();context=null;data=null;drills=new Map();error='';loading=false;}
 function setContext(next){
  if(context?.serverId===next.serverId&&context?.node?.id===next.node?.id&&context?.includeInferred===next.includeInferred&&context?.graph===next.graph)return;
  reset();context=next;
 }
 async function load(){
  if(!context?.node||!supported.has(context.node.type)||loading)return;
  const version=++generation,current=context;controller?.abort();controller=new AbortController();data=null;error='';loading=true;changed();
  try{const q=new URLSearchParams({nodeId:current.node.id,includeInferred:String(current.includeInferred)});const result=await api(`/api/workspace/servers/${encodeURIComponent(current.serverId)}/topology/maintenance-preview?${q}`,{signal:controller.signal,timeoutMs:25000});if(version!==generation)return;if(result.target?.id!==current.node.id||result.readOnly!==true)throw Error('Preview target mismatch');const latest=await readLatestDrills(api,current.serverId);if(version!==generation)return;drills=latest;data=result;}
  catch{if(version!==generation)return;error='Maintenance preview could not be read. The resource may have changed, coverage may be unavailable, or evidence may be too large. Refresh or select a narrower target.';}
  finally{if(version===generation){loading=false;changed();}}
 }
 const alerts=rows=>rows.map(a=>`<li>${esc(a.nodeName||a.subject||'Environment')}: ${esc(a.title)}${a.note?' · '+esc(a.note):''}</li>`).join('')||'<li>No signals mapped in this response; health remains unverified.</li>';
 const relationships=rows=>rows.map(r=>`<li><strong>${esc(r.name)}</strong> · ${esc(r.type)} · ${esc(r.evidence)} · ${r.steps} step(s)<details><summary>Path evidence</summary><ol>${r.path.map(p=>`<li>${esc(p.from)} → ${esc(p.to)}: ${esc(p.relationship)} · ${esc(p.evidence)}</li>`).join('')}</ol></details></li>`).join('')||'<li>None in the loaded evidence; missing dependencies may still exist.</li>';
 function render(){
  if(!context?.node||!supported.has(context.node.type))return '';
  return `<section class="maintenance-preview" aria-label="Maintenance preview"><h4>Maintenance planning</h4><button class="secondary" data-maintenance-load ${loading?'disabled':''}>${data?'Refresh maintenance preview':'Preview maintenance'}</button>${loading?'<p role="status">Reading fresh maintenance evidence…</p>':''}${error?`<p class="callout" role="alert">${esc(error)}</p>`:''}${data?`<p class="callout">Read-only preview for <strong>${esc(data.target.name)}</strong>. Review required; this does not authorize maintenance or establish that it is safe.</p><small>Checked ${esc(data.generatedAt)}<br>Topology ${esc(data.snapshotAt||'time unknown')} · ${esc(data.snapshotFreshness)}<br>Inferred paths ${data.includeInferred?'included':'excluded'}</small><button class="secondary topology-neighbor" data-maintenance-record>Record maintenance run</button><h4>Coverage and unknowns</h4><p>${data.loadedInventoryComplete?'Loaded inventory has no reported gaps; external dependencies may still be missing.':'Loaded inventory is incomplete; impact may be understated.'}</p><ul>${data.incompleteSources.map(s=>`<li>${esc(s.name)}: ${esc(s.status)}</li>`).join('')}${data.unknownResources.map(n=>`<li>${esc(n.name)}: live details unconfirmed</li>`).join('')}${data.unknownPlacement.map(n=>`<li>${esc(n.name)}: host placement unknown</li>`).join('')}</ul><h4>Workloads in scope (${data.workloads.length})</h4><ul>${data.workloads.map(w=>`<li><strong>${esc(w.name)}</strong> · ${esc(w.status)} · ${esc(w.location||'Placement not reported')} ${drillBadge(drills.get(w.name),{empty:'Never drilled'})}${w.canReviewMove?`<button class="secondary topology-neighbor" data-maintenance-move="${esc(w.id)}">Open migration review for ${esc(w.name)}</button>`:''}</li>`).join('')||'<li>No workloads discovered; this does not establish zero impact.</li>'}</ul><h4>Potential downstream impact (${data.dependents.length})</h4><ul>${relationships(data.dependents)}</ul><details><summary>Prerequisites (${data.prerequisites.length})</summary><ul>${relationships(data.prerequisites)}</ul></details><h4>Alert signals</h4><p>Coverage: ${esc(data.alerts.status)} · freshness: ${esc(data.alerts.freshness)}</p><details><summary>Signals on target and downstream resources (${data.alerts.affected.length})</summary><ul>${alerts(data.alerts.affected)}</ul></details><details><summary>Prerequisite signals (${data.alerts.upstream.length})</summary><ul>${alerts(data.alerts.upstream)}</ul></details><details><summary>Environment and unmapped signals (${data.alerts.environment.length+data.alerts.unmatched.length})</summary><ul>${alerts([...data.alerts.environment,...data.alerts.unmatched])}</ul></details><h4>Unassessed risks</h4><ul>${data.uncertainties.map(s=>`<li>${esc(s)}</li>`).join('')}</ul><h4>Maintenance checklist</h4>${data.checklist.map(p=>`<details><summary>${esc(p.phase)}</summary><ul>${p.items.map(s=>`<li>${esc(s)}</li>`).join('')}</ul></details>`).join('')}${data.action?.kind==='evacuate'?`<button class="secondary topology-neighbor" data-maintenance-evacuate>Open evacuation review for ${esc(data.action.name)}</button>`:''}<p class="muted">Opening a review reads current targets. Execution still requires the existing confirmation form. Network and pool changes remain in their own management workflows.</p>`:''}</section>`;
 }
 function handoff(fn,name){
  if(!data||loading)return;
  const age=Date.now()-Date.parse(data.generatedAt);if(!Number.isFinite(age)||age< -60000||age>180000){data=null;error='This preview is stale. Refresh the maintenance preview before opening a review.';changed();return;}
  fn?.(context.serverId,name);
 }
 function bind(root=document){
  root.querySelector('[data-maintenance-record]')?.addEventListener('click',()=>{if(data)recordRun?.(context.serverId,data.target.id,data.target.name,data.includeInferred);});
  root.querySelector('[data-maintenance-load]')?.addEventListener('click',load);
  root.querySelectorAll('[data-maintenance-move]').forEach(b=>b.onclick=()=>{const w=data?.workloads.find(w=>w.id===b.dataset.maintenanceMove&&w.canReviewMove);if(w)handoff(reviewMove,w.name);});
  root.querySelector('[data-maintenance-evacuate]')?.addEventListener('click',()=>{if(data?.action?.kind==='evacuate')handoff(reviewEvacuate,data.action.name);});
 }
 return{setContext,render,bind,reset};
}
