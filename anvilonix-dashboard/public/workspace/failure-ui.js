import {drillBadge,readLatestDrills} from './drills-ui.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const gib=v=>v==null?'unknown':(v/1024**3).toFixed(1)+' GiB';
export const OUTCOMES={'needs-restore':['Needs restore','bad'],direct:['Down with host','bad'],pinned:['Pinned device','bad'],'no-capacity':['No capacity','bad'],unknown:['Unknown','warn'],relocatable:['Relocatable','good']};
const pill=o=>{const [label,tone]=OUTCOMES[o]||OUTCOMES.unknown;return `<span class="pill ${tone}">${esc(label)}</span>`;};
const quorumText={kept:['Cluster database quorum is kept.','good'],lost:['Cluster database quorum would be lost. Survivors cannot be managed through the cluster API until it is restored.','bad'],unknown:['Quorum is unknown: member database roles were not reported.','warn'],'not-applicable':['Standalone server: there is no other host to fail over to.','warn']};
// Read-only "what if this host failed now?" panel for host nodes in the topology inspector.
export function failureUI({api,changed}){
 let drills=new Map(),context=null,data=null,error='',loading=false,reserve='10',generation=0,controller;
 function reset(){generation++;controller?.abort();context=null;data=null;drills=new Map();error='';loading=false;}
 function setContext(next){
  if(context?.serverId===next.serverId&&context?.node?.id===next.node?.id&&context?.includeInferred===next.includeInferred&&context?.graph===next.graph)return;
  reset();context=next;
 }
 async function load(){
  if(context?.node?.type!=='host'||loading)return;
  const version=++generation,current=context;controller?.abort();controller=new AbortController();data=null;error='';loading=true;changed();
  try{
   const q=new URLSearchParams({member:current.node.label,reservePercent:reserve,includeInferred:String(current.includeInferred)});
   const result=await api(`/api/workspace/servers/${encodeURIComponent(current.serverId)}/topology/failure-simulation?${q}`,{signal:controller.signal,timeoutMs:35000});
   if(version!==generation)return;if(result.member!==current.node.label||result.readOnly!==true)throw Error('Simulation target mismatch');
   const latest=await readLatestDrills(api,current.serverId);if(version!==generation)return;drills=latest;data=result;
  }catch(e){if(version!==generation)return;error=e.status&&e.status<500&&e.message?e.message:'Failure simulation could not be read. The host may have changed or Incus Control may need an update. Refresh and retry.';}
  finally{if(version===generation){loading=false;changed();}}
 }
 function workloads(rows){
  if(!rows.length)return '<p>No workloads are placed on this host.</p>';
  return `<div class="table-wrap"><table><thead><tr><th>WORKLOAD</th><th>OUTCOME</th><th>DETAIL</th></tr></thead><tbody>${rows.map(w=>`<tr><td>${esc(w.name)}<small>${esc(w.status)}${w.demandBytes!=null?' · '+gib(w.demandBytes)+(w.unbounded?' (estimated)':''):''}</small></td><td>${pill(w.outcome)}</td><td>${w.placement?`Fits on <strong>${esc(w.placement)}</strong>`:esc(w.reason)}${w.recovery?`<small>${w.recovery.latestBackupAt?`Last backup ${esc(w.recovery.latestBackupAt)} · run ${esc(w.recovery.lastRunStatus)}`:'No dated backup reported'}${w.recovery.ambiguous?' · multiple matching records':''}</small><small>${drillBadge(drills.get(w.name),{empty:'Never drilled'})}</small>`:''}</td></tr>`).join('')}</tbody></table></div>`;
 }
 function render(){
  if(context?.node?.type!=='host')return '';
  const q=data&&(quorumText[data.quorum.status]||quorumText.unknown),s=data?.summary;
  return `<section class="failure-simulation" aria-label="Host failure simulation"><h4>Failure simulation</h4><label>Memory reserve on survivors<select data-failure-reserve ${loading?'disabled':''}>${['0','10','20','30'].map(v=>`<option value="${v}" ${v===reserve?'selected':''}>${v}%</option>`).join('')}</select></label><button class="secondary" data-failure-load ${loading?'disabled':''}>${data?'Refresh failure simulation':'Simulate failure'}</button>${loading?'<p role="status">Reading fresh inventory and capacity…</p>':''}${error?`<p class="callout" role="alert">${esc(error)}</p>`:''}${data?`<p class="callout">Model of an unplanned loss of <strong>${esc(data.member)}</strong>. Read-only; nothing is moved or restarted.</p><small>Checked ${esc(data.generatedAt)} · reserve ${data.reservePercent}% · inferred paths ${data.includeInferred?'included':'excluded'}</small><p><span class="pill ${q[1]}">Quorum</span> ${esc(q[0])}${data.quorum.databaseMembers!=null?` (${data.quorum.surviving} of ${data.quorum.databaseMembers} database members survive)`:''}</p><dl class="fact-list"><div><dt>RUNNING WORKLOADS DISPLACED</dt><dd>${s.displaced}${s.stopped?` (+${s.stopped} stopped)`:''}</dd></div><div><dt>RELOCATABLE</dt><dd>${s.relocatable}</dd></div><div><dt>NEED RESTORE</dt><dd>${s.needsRestore}</dd></div><div><dt>PINNED / NO CAPACITY / UNKNOWN</dt><dd>${s.pinned} / ${s.noCapacity} / ${s.unknown}</dd></div><div><dt>SERVICES DOWN</dt><dd>${s.services.down} of ${s.services.affected}</dd></div><div><dt>COVERAGE</dt><dd>${data.complete?'No reported gaps':'Incomplete'}</dd></div></dl>${data.complete?'':`<ul>${data.incompleteSources.map(x=>`<li>${esc(x.name)}: ${esc(x.status)}</li>`).join('')}${data.unknownPlacement.map(n=>`<li>${esc(n)}: placement unknown</li>`).join('')}</ul>`}<h4>Workloads</h4>${workloads(data.workloads)}<h4>Declared services (${data.services.length})</h4><ul>${data.services.map(x=>`<li>${pill(x.outcome)} <strong>${esc(x.label)}</strong>${x.via.length?' · via '+x.via.map(esc).join(', '):' · depends on the host directly'}</li>`).join('')||'<li>No declared services depend on this host.</li>'}</ul>${data.survivorLoad.length?`<h4>Surviving members</h4><ul>${data.survivorLoad.map(h=>`<li><strong>${esc(h.name)}</strong> · free memory ${gib(h.memoryFreeBefore)} → ${gib(h.memoryFreeAfter)}${h.vcpuRatioAfter!=null?` · ${h.vcpuRatioAfter}:1 vCPU`:''}${h.vcpuWarning?' <span class="pill warn">CPU overcommit</span>':''}${h.known?'':' · readings unavailable'}</li>`).join('')}</ul>`:''}<h4>Limits of this model</h4><ul>${data.uncertainties.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:''}</section>`;
 }
 function bind(root=document){
  root.querySelector('[data-failure-load]')?.addEventListener('click',load);
  root.querySelector('[data-failure-reserve]')?.addEventListener('change',e=>{reserve=e.target.value;if(data){data=null;load();}});
 }
 return{setContext,render,bind,reset};
}
