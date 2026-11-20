const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = value => value == null ? '—' : new Intl.NumberFormat('en',{maximumFractionDigits:1}).format(value);
const size = value => { if(value == null)return '—';if(value===0)return '0 B';const i=Math.min(5,Math.max(0,Math.floor(Math.log(value)/Math.log(1024))));return `${fmt(value/1024**i)} ${['B','KiB','MiB','GiB','TiB','PiB'][i]}`; };
const pct = (used,total) => used != null && total > 0 ? used/total*100 : null;
const bar = value => value == null ? '' : `<meter min="0" max="100" low="75" high="90" optimum="30" value="${Math.max(0,Math.min(100,value))}" aria-label="${fmt(value)} percent used"></meter>`;
const typeName = kind => ({container:'Container',vm:'Virtual machine',oci:'OCI container'}[kind] || kind);
let snapshot, state, timer, busy=false, selectedId, selectedPoolId, poolSort='used';
function poolGroupKey(p){
  let scope=p.serverName;
  try { const parts=JSON.parse(p.id);if(Array.isArray(parts))scope=parts[0]; } catch {}
  return JSON.stringify([scope,p.name]);
}
function poolGroups(){
  const groups=new Map();
  for(const p of snapshot.storage){
    const key=poolGroupKey(p);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(p);
  }
  return [...groups.values()];
}
function poolCards(){
  return poolGroups().map(members=>{
    const p=members[0];
    if(members.length===1)return p;
    const sum=key=>members.every(m=>m[key]!=null)?members.reduce((n,m)=>n+m[key],0):null;
    return {...p,node:`${members.length} nodes · combined capacity`,used:sum('used'),total:sum('total')};
  });
}
function summaryCard(label,value,note){return `<article class="stat"><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`;}
function render(data) {
  state=data;
  const age=data.snapshot ? (Date.now()-Date.parse(data.snapshot.generatedAt))/1000 : Infinity;
  const stale=!!data.error || age > Math.max(60,data.pollSeconds*3);
  document.body.classList.toggle('stale',stale);
  $('demo').hidden=!data.demo;
  $('connection').textContent=stale?'Connection needs attention':data.snapshot?'Live connection':'Collecting first sample';
  const errors=data.snapshot?.servers.flatMap(s=>s.errors.map(e=>`${s.name}: ${e}`)) || [];
  const messages=[data.error,...errors].filter(Boolean);
  if(stale && data.snapshot) messages.unshift('STALE DATA · These are the last collected values.');
  const services=data.services||[],down=services.filter(v=>v.state==='down');
  for(const v of down)messages.unshift(`SERVICE DOWN · ${v.name} since ${new Date(v.downSince).toLocaleString()}`);
  renderServices(services,data.alerts);
  $('notice').hidden=!messages.length;$('notice').textContent=messages.join(' · ');
  $('updated').textContent=data.snapshot?`Sampled ${new Date(data.snapshot.generatedAt).toLocaleTimeString()}`:'Waiting for first sample';
  $('poll-label').textContent=`Automatic refresh · ${data.pollSeconds} seconds · No history retained`;
  if(!data.snapshot)return;
  snapshot=data.snapshot;
  const {nodes,workloads,storage}=snapshot;
  const running=workloads.filter(w=>w.status==='Running').length;
  const knownMemory=nodes.filter(n=>n.memoryTotal!=null&&n.memoryUsed!=null);
  const memoryTotal=knownMemory.reduce((s,n)=>s+n.memoryTotal,0), memoryUsed=knownMemory.reduce((s,n)=>s+n.memoryUsed,0);
  const cpuTotal=nodes.reduce((s,n)=>s+(n.cpuTotal||0),0), allocated=nodes.reduce((s,n)=>s+(n.cpuAllocated||0),0);
  $('summary').innerHTML=summaryCard('COMPUTE NODES',`${nodes.length} <em>nodes</em>`,`${nodes.filter(n=>n.status==='Online').length} reporting online · ${snapshot.servers.length} environments`)+summaryCard('WORKLOADS',`${workloads.length} <em>total</em>`,`${running} running · ${workloads.length-running} other states`)+summaryCard('MEMORY IN USE',knownMemory.length?size(memoryUsed):'—',knownMemory.length?`${size(memoryTotal)} capacity · ${knownMemory.length}/${nodes.length} nodes measured`:'Awaiting node measurements')+summaryCard('CPU ALLOCATION',`${fmt(allocated)} <em>/ ${fmt(cpuTotal)}</em>`,'Configured CPU limits / hardware threads');
  $('node-count').textContent=nodes.length;$('pool-count').textContent=poolGroups().length;
  $('node-grid').innerHTML=nodes.map(n=>`<article class="node"><div class="node-top"><div><h3>${esc(n.name)}</h3><small>${esc(n.serverName)} · ${fmt(n.cpuTotal)} threads</small></div><span class="badge ${n.status==='Online'?'':'warn'}">${esc(n.status)}</span></div><div class="metric"><div class="metric-label"><span>CPU utilization</span><strong>${n.cpuPercent==null?'—':fmt(n.cpuPercent)+'%'}</strong></div>${bar(n.cpuPercent)}<small>${n.cpuPercent==null?(n.hostCollector==='connected'?'Sampling CPU…':n.hostCollector==='unavailable'?'Host collector unavailable':'Host collector not configured'):`${fmt(n.cpuAllocated)} CPU limits assigned`}</small></div><div class="metric"><div class="metric-label"><span>Memory used</span><strong>${size(n.memoryUsed)} / ${size(n.memoryTotal)}</strong></div>${bar(pct(n.memoryUsed,n.memoryTotal))}<small>${size(n.memoryAllocated)} configured limits${n.unlimitedMemoryWorkloads?` + ${n.unlimitedMemoryWorkloads} without a known limit`:''}</small></div><div class="node-bottom"><span>${n.workloadCount} workloads${n.sharedCpuWorkloads?` · ${n.sharedCpuWorkloads} shared CPU`:''}</span><button data-node="${esc(n.id)}">View node ↗</button></div></article>`).join('')||'<div class="empty">No nodes discovered. Check the connection status above.</div>';
  const old=$('node-filter').value;$('node-filter').innerHTML='<option value="">All nodes</option>'+nodes.map(n=>`<option value="${esc(n.id)}">${esc(n.serverName)} / ${esc(n.name)}</option>`).join('');if(nodes.some(n=>n.id===old))$('node-filter').value=old;
  $('storage-grid').innerHTML=poolCards().map(p=>`<article class="pool"><div class="pool-top"><div><h3><button data-pool="${esc(p.id)}">${esc(p.name)} ↗</button></h3><small>${esc(p.serverName)} / ${esc(p.node)}</small></div><span class="badge">${esc(p.driver)}${p.shared?' · shared':''}</span></div><div class="pool-total">${size(p.used)} <small>/ ${size(p.total)}</small></div>${bar(pct(p.used,p.total))}<div class="pool-foot"><span>${p.used!=null&&p.total!=null?size(Math.max(0,p.total-p.used))+' free':'Usage unavailable'}</span><span>${pct(p.used,p.total)==null?'—':fmt(pct(p.used,p.total))+'% used'}</span></div></article>`).join('')||'<div class="empty">No storage pools reported.</div>';
  renderWorkloads();
  if($('detail').open && selectedPoolId)openPool(selectedPoolId);
  if($('detail').open && selectedId)openWorkload(selectedId);
}
function renderServices(services,alerts){
  $('services').hidden=$('services-link').hidden=!services.length;if(!services.length)return;
  $('service-count').textContent=services.length;
  $('service-note').textContent=`HTTP health checks for services the fleet depends on. ${alerts==='direct'?'Alerts go to NOTIFY_URL when a service goes down and when it recovers.':alerts?'Alerts go to the destination set in the Dashboard (Monitoring → Alert rules → Notifications) when a service goes down and when it recovers.':'Alerts are off in demo mode.'}`;
  const label={up:'Up',down:'Down',failing:'Failing',pending:'Checking'};
  $('service-rows').innerHTML=services.map(v=>`<tr><td>${esc(v.name)}<small>${esc(v.url)}</small></td><td><span class="badge ${v.state==='up'?'':'warn'}">${esc(label[v.state]||v.state)}</span></td><td>${v.checkedAt?esc(new Date(v.checkedAt).toLocaleTimeString()):'—'}<small>${v.latencyMs==null?'':esc(fmt(v.latencyMs))+' ms'}</small></td><td>${v.error?esc(v.error):v.status?'HTTP '+esc(v.status):'—'}${v.downSince?`<small>Down since ${esc(new Date(v.downSince).toLocaleString())}</small>`:''}</td></tr>`).join('');
}
function renderWorkloads(){
  if(!snapshot)return;
  const search=$('search').value.toLowerCase(),node=$('node-filter').value,kind=$('kind-filter').value,status=$('status-filter').value;
  const rows=snapshot.workloads.filter(w=>(!node||w.nodeId===node)&&(!kind||w.kind===kind)&&(!status||w.status===status)&&`${w.name} ${w.project}`.toLowerCase().includes(search));
  $('workload-count').textContent=snapshot.workloads.length;$('results').textContent=`Showing ${rows.length} of ${snapshot.workloads.length} workloads`;
  $('workload-rows').innerHTML=rows.map(w=>`<tr><td><span class="type">${esc(w.kind.toUpperCase())}</span><button data-workload="${esc(w.id)}">${esc(w.name)}</button><small>${esc(w.project)}</small></td><td>${esc(w.node)}</td><td><span class="badge ${w.status==='Running'?'':'warn'}">${esc(w.status)}</span></td><td>${fmt(w.cpuCoresUsed)} / ${w.cpuAllocated==null?'Shared':fmt(w.cpuAllocated)}<small>${w.cpuCoresUsed==null?(w.status==='Running'?'Sampling / unavailable':'Not running'):'CPU cores consumed'}</small>${bar(w.cpuPercent)}</td><td>${size(w.memoryUsed)} / ${w.memoryAllocated==null?'Unset / unknown':size(w.memoryAllocated)}${bar(pct(w.memoryUsed,w.memoryAllocated))}</td><td>${size(w.diskUsed)} / ${w.diskAllocated==null?'No quota':size(w.diskAllocated)}${bar(pct(w.diskUsed,w.diskAllocated))}</td></tr>`).join('')||'<tr><td class="empty" colspan="6">No workloads match these filters.</td></tr>';
}
function openWorkload(id){
  selectedPoolId=null;
  const w=snapshot.workloads.find(w=>w.id===id);if(!w){$('detail').close();return;} selectedId=id;
  $('detail-type').textContent='WORKLOAD DETAILS';$('detail-name').textContent=w.name;
  const details=[['Type',typeName(w.kind)],['Project',w.project],['Node',w.node],['Status',w.status],['CPU allocation',w.cpuLimit||'Shared / no explicit limit'],['CPU allowance',w.cpuAllowance||'Default'],['CPU consumption',w.cpuCoresUsed==null?'Sampling / unavailable':`${fmt(w.cpuCoresUsed)} cores${w.cpuPercent==null?'':` (${fmt(w.cpuPercent)}% of assigned CPUs)`}`],['Memory allocation',w.memoryLimit||'No explicit limit'],['Memory used',size(w.memoryUsed)],['Root disk quota',w.diskAllocated==null?'No explicit quota':size(w.diskAllocated)],['Root disk footprint',size(w.diskUsed)],['Storage pool',w.pool||'Unknown']];
  $('detail-content').innerHTML=`<dl>${details.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl><p class="detail-note">Limits include inherited profile settings. Configured CPU and memory limits are not reserved capacity. Root disk footprint is backend usage, which can differ from free space inside a VM. A dash means unavailable, not zero.</p>`;
  if(!$('detail').open)$('detail').showModal();
}
function openNode(id){
  selectedPoolId=null;
  const n=snapshot.nodes.find(n=>n.id===id);if(!n)return;selectedId=null;$('detail-type').textContent='NODE DETAILS';$('detail-name').textContent=n.name;
  const rows=[['Environment',n.serverName],['Node ID (for host collector)',n.id],['CPU threads',fmt(n.cpuTotal)],['CPU limits assigned',fmt(n.cpuAllocated)],['Host collector',n.hostCollector||'Not configured'],['Memory capacity',size(n.memoryTotal)]];
  $('detail-content').innerHTML=`<dl>${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>${n.filesystems?.length?'<h3>Host filesystems</h3><dl>'+n.filesystems.map(f=>`<dt>${esc(f.path)}</dt><dd>${size(f.used)} / ${size(f.total)} · ${size(f.available)} available</dd>`).join('')+'</dl>':''}<p class="detail-note">CPU assignment totals include stopped workloads and can exceed physical thread count. Unset limits share host resources. Host filesystems and storage pools may overlap; their sizes are not added together.</p>`;$('detail').showModal();
}
function openPool(id){
  const p=snapshot.storage.find(p=>p.id===id);
  if(!p){$('detail').close();selectedPoolId=null;return;}
  selectedId=null;selectedPoolId=id;
  $('detail-type').textContent='STORAGE · LARGEST VOLUMES';
  $('detail-name').textContent=p.name;
  const members=snapshot.storage.filter(m=>poolGroupKey(m)===poolGroupKey(p));
  const rows=[...(p.volumes || [])].sort((a,b)=>(b[poolSort] ?? -1)-(a[poolSort] ?? -1)||a.name.localeCompare(b.name));
  const known=rows.filter(v=>v[poolSort]!=null).length;
  const types={container:'Container root','virtual-machine':'VM root',custom:'Custom volume',image:'Image',snapshot:'Snapshot'};
  $('detail-content').innerHTML=`<p>${esc(p.serverName)} / ${esc(p.node)} · ${esc(p.driver)} · ${esc(p.status || 'Created')}</p>
    ${members.length>1?`<div class="pool-nodes" aria-label="Pool nodes">${members.map(m=>`<button data-pool-node="${esc(m.id)}" aria-pressed="${m.id===p.id}">${esc(m.node)}<small>${size(m.used)} / ${size(m.total)} · ${esc(m.status || 'Created')}</small></button>`).join('')}</div>`:''}<div class="pool-detail-summary"><strong>${size(p.used)} used</strong><span>${size(p.total)} pool capacity</span></div>
    <p class="detail-note">${esc(p.volumeStatus === 'complete' ? 'Volume inventory collected from Incus.' : p.volumeStatus || 'Update Incus Control to enable volume inventory.')}</p>
    <div class="pool-sort">Sort largest first: <button data-pool-sort="used" aria-pressed="${poolSort==='used'}">Reported usage</button><button data-pool-sort="capacity" aria-pressed="${poolSort==='capacity'}">Capacity / quota</button></div>
    <p>${known} of ${rows.length} items have ${poolSort==='used'?'reported usage':'a reported capacity or quota'}. Showing top ${Math.min(20,rows.length)}.</p>
    <div class="table-scroll"><table><thead><tr><th>Volume / project</th><th>Type / node</th><th>Reported usage</th><th>Capacity / quota</th></tr></thead><tbody>${rows.slice(0,20).map(v=>`<tr><td>${esc(v.name)}<small>${esc(v.project)}${v.workload?' · '+esc(v.workload):''}</small></td><td>${esc(types[v.type] || v.type)}<small>${esc(v.node)}</small></td><td>${v.used==null?'Unavailable':size(v.used)}</td><td>${v.capacity==null?'Unavailable':size(v.capacity)}</td></tr>`).join('') || '<tr><td colspan="4">'+(p.volumeStatus==='complete'?'No volumes in this pool.':'Volume details are unavailable.')+'</td></tr>'}</tbody></table></div>
    <p class="detail-note">Capacity / quota is not actual usage. Thin volumes can share blocks, and snapshots may share data with their parent; rows are not added together. Snapshot usage is unavailable unless separately reported. This view lists volumes, not files inside workloads.</p>`;
  if(!$('detail').open)$('detail').showModal();
}
async function refresh(){
  if(busy)return;busy=true;$('refresh').disabled=true;clearTimeout(timer);
  try{const r=await fetch('/api/snapshot',{cache:'no-store'});if(!r.ok)throw new Error(r.status===401?'Authentication required. Reload to sign in.':'Monitoring service unavailable.');render(await r.json());}
  catch(error){document.body.classList.add('stale');$('connection').textContent='Disconnected';$('notice').hidden=false;$('notice').textContent=`${error.message} Displayed values may be stale.`;}
  finally{busy=false;$('refresh').disabled=false;timer=setTimeout(()=>{if(!document.hidden)refresh();else timer=setTimeout(refresh,15000);},(state?.pollSeconds||15)*1000);}
}
for(const id of ['search','node-filter','kind-filter','status-filter'])$(id).addEventListener('input',renderWorkloads);
$('refresh').addEventListener('click',refresh);$('close-detail').addEventListener('click',()=>$('detail').close());
document.addEventListener('click',e=>{const pn=e.target.closest('[data-pool-node]');if(pn)openPool(pn.dataset.poolNode);const p=e.target.closest('[data-pool]');if(p){poolSort='used';openPool(p.dataset.pool);}const sort=e.target.closest('[data-pool-sort]');if(sort){poolSort=sort.dataset.poolSort;openPool(selectedPoolId);}const w=e.target.closest('[data-workload]');if(w)openWorkload(w.dataset.workload);const n=e.target.closest('[data-node]');if(n)openNode(n.dataset.node);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
refresh();
