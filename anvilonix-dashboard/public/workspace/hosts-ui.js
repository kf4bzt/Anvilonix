// Host access: map each Incus member to an SSH address for Anvilonix Hosts, review and pin
// its host key, and run read-only update scans. The runner holds the SSH key; this page
// only shows its public half and the setup script.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp=v=>{const d=new Date(v);return v&&Number.isFinite(d.getTime())?d.toLocaleString():'never';};
export const STANDALONE='_server';
export const memberLabel=m=>m===STANDALONE?'This server':m;
// "1:6.19-debian12-202611181200" → "6.19": drop the epoch and the packaging suffix.
export const shortVersion=v=>String(v||'').replace(/^\d+:/,'').replace(/-.*$/,'');

// One line summarising a host's latest scan.
export function scanSummary(r){
 if(!r)return '<span class="muted">Not scanned yet</span>';
 if(!r.ok)return `<span class="pill bad">Scan failed</span> ${esc(r.error||'No detail')}`;
 const p=r.packages||{},parts=[p.pending===0?'Up to date':`${p.pending} package${p.pending===1?'':'s'}${p.security?` (<b>${p.security} security</b>)`:''}`];
 if(r.rebootRequired)parts.push('<span class="pill warn">Reboot required</span>');
 if(r.incus?.candidate&&r.incus.candidate!==r.incus.installed)parts.push(`Incus ${esc(shortVersion(r.incus.candidate))} available`);
 if(r.incus&&r.incus.zabbly===false)parts.push('<span class="pill warn">Zabbly repository not found</span>');
 const warn=r.memberMatches===false?`<p class="callout" role="alert">This host reports itself as ${esc(r.serverName||'an unknown server')}. Check that the address points at the right member.</p>`:'';
 return `${parts.join(' · ')}<small>Checked ${esc(stamp(r.checkedAt))}${r.kernel?` · kernel ${esc(r.kernel)}`:''}</small>${warn}`;
}

const RUN_STATUS={running:['Running','warn'],success:['Finished','good'],stopped:['Stopped','warn'],failed:['Failed','bad'],'timed-out':['Timed out','bad'],interrupted:['Interrupted','bad'],cancelled:['Cancelled','bad']};
const RUN_OUTCOME={success:'Every host was updated.',stopped:'Stopped as requested. Hosts it did not reach are unchanged.',failed:'Stopped at the first failure. A member that failed is left evacuated: check it, then restore it from Infrastructure.','timed-out':'The run took too long and was stopped. Check the host it was on.',interrupted:'Anvilonix Hosts restarted during the run. Check the host it was on.'};
const INCUS_OUTCOME={failed:'The Incus upgrade stopped. If the log says nothing was installed, every member is unchanged; otherwise members may run different Incus versions. Check incus cluster list and finish any member left behind.','timed-out':'The Incus upgrade took too long and was stopped. Check incus cluster list: members may run different Incus versions.',interrupted:'Anvilonix Hosts restarted during the Incus upgrade. Check incus cluster list: members may run different Incus versions.'};
const KIND_NAME={'os-update':'OS update','incus-upgrade':'Incus upgrade',scan:'Scan'};
const HOST_STATE={pending:['Waiting',''],updating:['Updating','warn'],rebooting:['Rebooting','warn'],done:['Done','good'],failed:['Failed','bad']};
const pillOf=([label,kind])=>`<span class="pill ${kind}">${esc(label)}</span>`;
const LOG_LIMIT=200000;

const pause=ms=>new Promise(r=>setTimeout(r,ms));
// Starts a scan and waits for it: the Dashboard runs it in the background, so no single
// request lasts long enough for a reverse proxy to cut it off.
export async function scanHosts(api,body={}){
 await api('/api/workspace/hosts/scan',{method:'POST',body:JSON.stringify(body)});
 for(let i=0;i<200;i++){await pause(2000);const s=await api('/api/workspace/hosts/scan');if(s.status==='failed')throw new Error(s.error||'The scan failed');if(s.status==='done')return s;}
 throw new Error('The scan is taking longer than expected. Check Recent runs in a few minutes.');
}

export function hostsUI({api,changed,scanned=()=>{}}){
 let state=null,loading=false,busy='',note='',error='',review=null,removing=null;
 // OS update: the open review, and the run being watched (polled every 3 seconds while it runs).
 let update=null,watch=null,timer=null;
 // A background refresh rebuilds the page every 30 seconds, so typed addresses live here.
 let edits={},focus=null;
 function reset(){clearTimeout(timer);timer=null;state=null;loading=false;busy=note=error='';review=removing=update=watch=null;edits={};focus=null;}
 async function load(){loading=true;try{state=await api('/api/workspace/hosts',{timeoutMs:60000});if(['os-update','incus-upgrade'].includes(state.activeRun?.kind)&&watch?.id!==state.activeRun.id)follow(state.activeRun.id);}catch(e){state={configured:true,reachable:false,error:e.message};}loading=false;changed();}
 async function refreshState(){try{state=await api('/api/workspace/hosts',{timeoutMs:60000});changed();}catch{}}
 const nameOf=id=>state?.connections?.find(c=>c.id===id)?.name||id;
 // Starts following a run's progress and log from the beginning.
 function follow(id){clearTimeout(timer);watch={id,run:null,progress:null,log:'',offset:0,stick:true};poll();}
 async function poll(){
  const w=watch;if(!w)return;
  try{
   const [s,out]=await Promise.all([api(`/api/workspace/hosts/runs/${w.id}`),api(`/api/workspace/hosts/runs/${w.id}/output?offset=${w.offset}`)]);
   if(watch!==w)return;
   w.run=s.run;w.progress=s.progress;w.log=(w.log+out.text).slice(-LOG_LIMIT);w.offset=out.offset;
   if(w.run?.status==='running'){timer=setTimeout(poll,3000);}
   // Finished: reload the page data now, and again once the rescan that follows has had time to run.
   else if(w.wasRunning){w.wasRunning=false;refreshState();scanned();setTimeout(()=>{refreshState();scanned();},20000);}
   if(w.run?.status==='running')w.wasRunning=true;
  }catch(e){if(watch===w){error=e.message;timer=setTimeout(poll,10000);}}
  changed();
 }
 async function run(label,fn){if(busy)return;busy=label;note=error='';changed();try{await fn();}catch(e){error=e.message;}finally{busy='';changed();}}
 const v=(k,d)=>Object.hasOwn(edits,k)?edits[k]:d;
 const keyOf=(serverId,member)=>`${serverId}/${member}`;

 function keySection(){
  const k=state.key;
  return `<section class="panel"><div class="panel-heading"><div><h2>Runner key</h2><p>Run this once on each Incus host, as a user with sudo. It creates the <code class="inline">anvilonix-hosts</code> user, installs the runner's public key and allows passwordless sudo for it.</p></div><button type="button" class="secondary" data-hosts-copy>Copy setup script</button></div>
<p class="hosts-key">Key fingerprint <code class="inline">${esc(k.fingerprint)}</code>${state.version?` · Anvilonix Hosts ${esc(state.version)}`:''}</p>
<pre class="hosts-script">${esc(k.setupScript)}</pre>
${k.sourceAddress?`<p class="muted">The key only works from ${esc(k.sourceAddress)}.</p>`:'<p class="callout">Set HOSTS_SOURCE_ADDRESS on Anvilonix Hosts to the address hosts see it connect from. The setup script then accepts the key only from there.</p>'}</section>`;
 }
 function runPanel(){
  if(!watch)return '';
  const r=watch.run,running=r?.status==='running',incus=r?.kind==='incus-upgrade',[label,kind]=RUN_STATUS[r?.status]||['Loading',''];
  // In a finished run, a host still marked in progress is where it stopped.
  const hostState=h=>!running&&r&&['updating','rebooting'].includes(h.state)?['Not finished','bad']:HOST_STATE[h.state]||[h.state,''];
  const hosts=(watch.progress?.hosts||[]).map(h=>`<li><span>${esc(memberLabel(h.member))}</span>${pillOf(hostState(h))}</li>`).join('')+(r?.skipped||[]).map(m=>`<li><span>${esc(m)}</span>${pillOf(['Skipped: runs Anvilonix',''])}</li>`).join('');
  const stop=running&&incus?'<span class="muted">Runs on every member at once</span>':running?(r.stopRequested?'<span class="muted">Stopping after the current host…</span>':`<button type="button" class="secondary" data-hosts-stop ${busy?'disabled':''}>Stop after this host</button>`):'<button type="button" class="secondary" data-hosts-close-run>Close</button>';
  return `<section class="panel hosts-run" data-hosts-run><div class="panel-heading"><div><h2>${incus?`Incus upgrade to ${esc(shortVersion(r?.version))}`:'OS update'} · ${esc(nameOf(r?.target))} <span class="pill ${kind}">${esc(label)}</span></h2><p>Started ${esc(stamp(r?.startedAt))}${r?.user?` by ${esc(r.user)}`:''}${r?.endedAt?` · ended ${esc(stamp(r.endedAt))}`:''}</p></div><div class="workflow-actions">${stop}</div></div>
${(()=>{const text=incus?(r.status==='success'?`Every host runs Incus ${shortVersion(r.version)}.`:INCUS_OUTCOME[r?.status]):RUN_OUTCOME[r?.status];return text?`<p class="callout" ${r.status==='success'?'role="status"':'role="alert"'}>${esc(text)}</p>`:'';})()}
${hosts?`<ol class="hosts-progress">${hosts}</ol>`:''}
<pre class="hosts-log" data-hosts-log>${esc(watch.log||'Waiting for output…')}</pre></section>`;
 }
 function recentRuns(){
  const runs=state.runs||[];if(!runs.length)return '';
  return `<section class="panel"><div class="panel-heading"><div><h2>Recent runs</h2><p>Scans and updates by Anvilonix Hosts, newest first.</p></div></div><div class="table-wrap"><table><thead><tr><th>RUN</th><th>CONNECTION</th><th>BY</th><th>STARTED</th><th>RESULT</th><th></th></tr></thead><tbody>${runs.map(r=>`<tr><td>${esc(KIND_NAME[r.kind]||r.kind)}${r.version?` ${esc(shortVersion(r.version))}`:''}</td><td>${esc(r.target==='all'?'All connections':nameOf(r.target.split('/')[0]))}</td><td>${esc(r.user||'—')}</td><td>${esc(stamp(r.startedAt))}</td><td>${pillOf(RUN_STATUS[r.status]||[r.status,''])}</td><td>${r.kind!=='scan'?`<div class="workflow-actions"><button type="button" class="secondary" data-hosts-view-run="${esc(r.id)}">View</button></div>`:''}</td></tr>`).join('')}</tbody></table></div></section>`;
 }
 // The reviewed plan for a rolling OS update of one connection.
 function updateReview(conn){
  if(update?.serverId!==conn.id)return '';
  const title=update.kind==='incus-upgrade'?'Incus upgrade':'Rolling OS update';
  if(update.loading)return `<p class="muted hosts-update">${update.kind==='incus-upgrade'?'Checking every member and the Incus version they offer…':'Checking the hosts, capacity and Ceph…'}</p>`;
  if(update.error)return `<div class="hosts-update workspace-form" data-hosts-update><h3>${title}</h3><p class="callout" role="alert">The review could not be prepared: ${esc(update.error)}</p><div class="workflow-actions"><button type="button" class="secondary" data-hosts-update-cancel>Close</button></div></div>`;
  const r=update.data,list=items=>`<ul>${items.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`;
  const confirm=`${r.ready?`<label><span>Type <b>${esc(r.name)}</b> to start</span><input name="confirm-update" value="${esc(v('confirm-update',''))}" autocomplete="off"></label>`:''}
<div class="workflow-actions">${r.ready?`<button type="button" class="primary" data-hosts-start-update ${busy?'disabled':''}>${busy==='start-update'?'Starting…':update.kind==='incus-upgrade'?'Start Incus upgrade':'Start update'}</button>`:''}<button type="button" class="secondary" data-hosts-update-cancel>${r.ready?'Cancel':'Close'}</button></div>
<p class="muted">This review is valid until ${esc(new Date(r.expiresAt).toLocaleTimeString())}.</p>`;
  const notes=`${r.problems.length?`<div class="callout" role="alert"><b>Cannot start yet</b>${list(r.problems)}</div>`:''}${r.warnings.length?`<div class="callout">${list(r.warnings)}</div>`:''}`;
  if(update.kind==='incus-upgrade'){
   const rows=r.members.map(m=>`<tr><td>${esc(memberLabel(m.member))}</td><td>${esc(m.status||'—')}</td><td>${esc(shortVersion(m.installed)||'—')}</td><td>${esc(shortVersion(m.candidate)||'—')}</td></tr>`).join('');
   return `<div class="hosts-update workspace-form" data-hosts-update><h3>Incus upgrade${r.target?` to ${esc(shortVersion(r.target))}`:''}</h3>
<p>Every member together, to exactly ${r.target?`<code class="inline">${esc(r.target)}</code>`:'the version they all offer'}. Nothing is evacuated: each member's Incus restarts and its instances keep running. Every member is checked first; if any check fails, nothing is installed anywhere.</p>
<div class="table-wrap"><table><thead><tr><th>${r.clustered?'MEMBER':'SERVER'}</th><th>STATUS</th><th>INSTALLED</th><th>OFFERED</th></tr></thead><tbody>${rows}</tbody></table></div>
${notes}${confirm}</div>`;
  }
  const rows=r.members.map(m=>`<tr><td>${esc(memberLabel(m.member))}</td><td>${esc(m.status||'—')}</td><td>${m.pending??'—'}${m.security?` (<b>${m.security} security</b>)`:''}</td><td>${m.rebootRequired?'Yes':'If needed'}</td><td>${m.displaced??'—'}</td>${r.clustered?`<td>${m.stops?.length?`<b>${m.stops.map(esc).join(', ')}</b>`:m.stops?'None':'—'}</td>`:''}</tr>`).join('');
  const skipped=(r.skipped||[]).map(x=>`<li><b>${esc(x.member)}</b>: ${esc(x.reason)}</li>`).join('');
  return `<div class="hosts-update workspace-form" data-hosts-update><h3>Rolling OS update</h3>
<p>${r.clustered?'One member at a time: evacuate its instances, upgrade packages with Incus held at its current version, reboot if needed, wait until it is back online, then restore its instances. The first failure stops the run.':'Upgrade packages with Incus held, reboot if needed, then start the instances that were running.'} <b>Incus itself is not upgraded here:</b> use Upgrade Incus… for that.</p>
<div class="table-wrap"><table><thead><tr><th>${r.clustered?'MEMBER':'SERVER'}</th><th>STATUS</th><th>PACKAGES</th><th>REBOOT</th><th>INSTANCES TO MOVE</th>${r.clustered?'<th>STOPS WHILE UPDATED</th>':''}</tr></thead><tbody>${rows}</tbody></table></div>
${skipped?`<div class="callout"><b>Not updated in this run</b><ul>${skipped}</ul></div>`:''}
${notes}${confirm}</div>`;
 }
 function memberRow(conn,member){
  const key=keyOf(conn.id,member),host=state.hosts.find(h=>h.connection===conn.id&&h.member===member),r=state.results?.[conn.id]?.[member];
  if(host){
   const actions=removing===key
    ?`<span class="muted">Remove access?</span><button type="button" class="secondary" data-hosts-remove-confirm data-server="${esc(conn.id)}" data-member="${esc(member)}" ${busy?'disabled':''}>Remove</button><button type="button" class="secondary" data-hosts-remove-cancel>Cancel</button>`
    :`<button type="button" class="secondary" data-hosts-scan data-server="${esc(conn.id)}" data-member="${esc(member)}" ${busy?'disabled':''}>${busy==='scan:'+key?'Scanning…':'Scan'}</button><button type="button" class="secondary" data-hosts-remove data-server="${esc(conn.id)}" data-member="${esc(member)}" ${busy?'disabled':''}>Remove</button>`;
   return `<tr><td>${esc(memberLabel(member))}</td><td><code class="inline">${esc(host.address)}${host.port===22?'':':'+esc(host.port)}</code><small>${esc(host.hostKey.type)} ${esc(host.hostKey.fingerprint)}</small></td><td>${scanSummary(r)}</td><td><div class="workflow-actions">${actions}</div></td></tr>`;
  }
  if(review?.key===key){
   const choices=review.keys.map(k=>`<label class="gateway-checkbox"><input type="radio" name="fp" value="${esc(k.fingerprint)}" ${k.fingerprint===review.choice?'checked':''}> <span>${esc(k.type)} <code class="inline">${esc(k.fingerprint)}</code></span></label>`).join('');
   return `<tr><td>${esc(memberLabel(member))}</td><td colspan="3"><div class="workspace-form hosts-review"><p>Host keys from <code class="inline">${esc(review.address)}${review.port===22?'':':'+esc(review.port)}</code>. Compare with the host before trusting one:<br><code class="inline">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code></p>${choices}
<div class="workflow-actions"><button type="button" class="primary" data-hosts-pin ${busy?'disabled':''}>${busy==='pin'?'Saving…':'Trust this key'}</button><button type="button" class="secondary" data-hosts-review-cancel>Cancel</button></div></div></td></tr>`;
  }
  return `<tr><td>${esc(memberLabel(member))}</td><td colspan="2"><div class="workspace-form hosts-address"><label>SSH address<input name="addr:${esc(key)}" value="${esc(v('addr:'+key,''))}" placeholder="${member===STANDALONE?'host name or IP address':esc(member)+' or its IP address'}" autocomplete="off"></label><label>Port<input name="port:${esc(key)}" type="number" min="1" max="65535" value="${esc(v('port:'+key,'22'))}"></label></div></td>
<td><div class="workflow-actions"><button type="button" class="secondary" data-hosts-keyscan data-server="${esc(conn.id)}" data-member="${esc(member)}" ${busy?'disabled':''}>${busy==='keyscan:'+key?'Fetching…':'Fetch host key'}</button></div></td></tr>`;
 }
 function connectionSection(conn){
  const members=conn.members||[],mapped=state.hosts.filter(h=>h.connection===conn.id);
  const extra=mapped.filter(h=>!members.includes(h.member)).map(h=>h.member);
  const body=conn.members===null?'<p class="callout">Incus Control could not list this connection\'s members. Reload to try again.</p>'
   :`<div class="table-wrap"><table><thead><tr><th>${conn.clustered?'MEMBER':'SERVER'}</th><th>SSH</th><th>LATEST SCAN</th><th></th></tr></thead><tbody>${[...members,...extra].map(m=>memberRow(conn,m)).join('')}</tbody></table></div>${extra.length?`<p class="muted">${extra.map(esc).join(', ')} ${extra.length===1?'is':'are'} set up but no longer listed by Incus Control.</p>`:''}`;
  const runActive=watch?.run?.status==='running'||!!state.activeRun;
  const scan=mapped.length?`<div class="workflow-actions"><button type="button" class="secondary" data-hosts-scan data-server="${esc(conn.id)}" ${busy||runActive?'disabled':''}>${busy==='scan:'+conn.id?'Scanning…':'Scan all'}</button><button type="button" class="secondary" data-hosts-review-update data-kind="os-update" data-server="${esc(conn.id)}" ${busy||runActive?'disabled':''}>Update OS…</button><button type="button" class="secondary" data-hosts-review-update data-kind="incus-upgrade" data-server="${esc(conn.id)}" ${busy||runActive?'disabled':''}>Upgrade Incus…</button></div>`:'';
  return `<section class="panel"><div class="panel-heading"><div><h2>${esc(conn.name)}</h2><p>${conn.clustered?`Cluster with ${members.length} member${members.length===1?'':'s'}`:conn.clustered===false?'Standalone server':'Members unavailable'}. ${mapped.length} set up.</p></div>${scan}</div>${updateReview(conn)}${body}</section>`;
 }
 function render(){
  const active=document.activeElement,root=active?.closest?.('[data-hosts]');
  focus=root&&active.name?{name:active.name,start:active.selectionStart??null,end:active.selectionEnd??null}:null;
  if(!state){if(!loading)Promise.resolve().then(load);return '<section class="panel" data-hosts><p class="muted">Reading host access…</p></section>';}
  const messages=`${note?`<p class="callout" role="status">${esc(note)}</p>`:''}${error?`<p class="callout" role="alert">${esc(error)}</p>`:''}`;
  if(!state.configured)return `<section class="panel" data-hosts><p class="callout">Anvilonix Hosts is not configured. Install it (see <code class="inline">anvilonix-hosts/README.md</code>), then set HOSTS_URL and HOSTS_TOKEN for the Dashboard and restart it.</p></section>`;
  if(!state.reachable)return `<section class="panel" data-hosts><p class="callout" role="alert">${esc(state.error||'Anvilonix Hosts did not answer.')}</p><div class="workflow-actions"><button type="button" class="secondary" data-hosts-retry>Try again</button></div></section>`;
  return `<div data-hosts>${messages}${runPanel()}${keySection()}${(state.connections||[]).map(connectionSection).join('')||'<section class="panel"><p class="muted">Register a connection in Incus Control first.</p></section>'}${recentRuns()}</div>`;
 }
 function bind(){
  const root=document.querySelector('[data-hosts]');if(!root)return;
  root.querySelectorAll('input[name^="addr:"],input[name^="port:"],input[name="confirm-update"]').forEach(el=>{el.oninput=()=>{edits[el.name]=el.value;};});
  const logEl=root.querySelector('[data-hosts-log]');
  if(logEl&&watch){if(watch.stick)logEl.scrollTop=logEl.scrollHeight;else logEl.scrollTop=watch.scroll||0;logEl.onscroll=()=>{watch.stick=logEl.scrollTop+logEl.clientHeight>=logEl.scrollHeight-8;watch.scroll=logEl.scrollTop;};}
  root.querySelectorAll('[data-hosts-review-update]').forEach(b=>b.onclick=async()=>{const serverId=b.dataset.server,kind=b.dataset.kind;update={serverId,kind,loading:true};delete edits['confirm-update'];note=error='';changed();
   // A failed review stays open with its reason, next to the button that opened it.
   try{
    const base=`/api/workspace/hosts/servers/${encodeURIComponent(serverId)}/${kind}/review`,{reviewId}=await api(base,{method:'POST',body:'{}'});
    const mine=()=>update?.serverId===serverId&&update.kind===kind;
    let data;for(let i=0;i<90&&mine();i++){await pause(2000);data=await api(`${base}/${reviewId}`);if(data.status!=='preparing')break;}
    if(mine()){if(data?.status==='ready')update={serverId,kind,data};else update={serverId,kind,error:data?.status==='failed'?data.error:'The review is taking longer than expected. Try again.'};}
   }catch(e){if(update?.serverId===serverId&&update.kind===kind)update={serverId,kind,error:e.message};}changed();});
  root.querySelector('[data-hosts-update-cancel]')?.addEventListener('click',()=>{update=null;delete edits['confirm-update'];changed();});
  root.querySelector('[data-hosts-start-update]')?.addEventListener('click',()=>{const u=update;run('start-update',async()=>{
   const started=await api(`/api/workspace/hosts/servers/${encodeURIComponent(u.serverId)}/${u.kind}`,{method:'POST',body:JSON.stringify({reviewId:u.data.reviewId,confirmName:String(v('confirm-update','')).trim()})});
   update=null;delete edits['confirm-update'];note='Update started. Follow it below; you can leave this page and come back.';follow(started.id);state=await api('/api/workspace/hosts',{timeoutMs:60000});});});
  root.querySelector('[data-hosts-stop]')?.addEventListener('click',()=>{const id=watch.id;run('stop',async()=>{const r=await api(`/api/workspace/hosts/runs/${id}/stop`,{method:'POST',body:'{}'});if(watch?.id===id&&watch.run)watch.run.stopRequested=r.stopRequested;note='The run stops after the host it is on.';});});
  root.querySelector('[data-hosts-close-run]')?.addEventListener('click',()=>{clearTimeout(timer);watch=null;changed();});
  root.querySelectorAll('[data-hosts-view-run]').forEach(b=>b.onclick=()=>{follow(b.dataset.hostsViewRun);window.scrollTo({top:0});});
  if(focus){const el=root.querySelector(`[name="${CSS.escape(focus.name)}"]`);if(el&&!el.disabled){el.focus();if(focus.start!==null)try{el.setSelectionRange(focus.start,focus.end);}catch{}}}
  root.querySelector('[data-hosts-retry]')?.addEventListener('click',()=>{state=null;changed();});
  root.querySelector('[data-hosts-copy]')?.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(state.key.setupScript);note='Setup script copied.';error='';}catch{error='Copy failed. Select the script and copy it by hand.';}changed();});
  root.querySelectorAll('[data-hosts-keyscan]').forEach(b=>b.onclick=()=>{const {server,member}=b.dataset,key=keyOf(server,member),address=String(v('addr:'+key,'')).trim(),port=Number(v('port:'+key,'22'));
   if(!address){error=`Enter the SSH address for ${memberLabel(member)}.`;note='';changed();return;}
   run('keyscan:'+key,async()=>{const r=await api('/api/workspace/hosts/keyscan',{method:'POST',body:JSON.stringify({address,port}),timeoutMs:40000});review={key,serverId:server,member,...r,choice:(r.keys.find(k=>k.type==='ssh-ed25519')||r.keys[0])?.fingerprint};});});
  root.querySelectorAll('input[name="fp"]').forEach(el=>el.onchange=()=>{if(review)review.choice=el.value;});
  root.querySelector('[data-hosts-review-cancel]')?.addEventListener('click',()=>{review=null;changed();});
  root.querySelector('[data-hosts-pin]')?.addEventListener('click',()=>{const r=review;run('pin',async()=>{
   await api(`/api/workspace/hosts/servers/${encodeURIComponent(r.serverId)}/members/${encodeURIComponent(r.member)}`,{method:'PUT',body:JSON.stringify({reviewId:r.reviewId,fingerprint:r.choice})});
   review=null;delete edits['addr:'+r.key];delete edits['port:'+r.key];state=await api('/api/workspace/hosts',{timeoutMs:60000});note=`${memberLabel(r.member)} is set up. Scan it to check access.`;});});
  root.querySelectorAll('[data-hosts-scan]').forEach(b=>b.onclick=()=>{const {server,member}=b.dataset;run('scan:'+(member?keyOf(server,member):server),async()=>{
   const r=await scanHosts(api,{serverId:server,...(member?{member}:{})});
   state=await api('/api/workspace/hosts',{timeoutMs:60000});const failed=Object.values(r.results[server]||{}).filter(x=>!x.ok).length;
   note=failed?'':'Scan finished.';if(failed)error=`Scan finished; ${failed} host${failed===1?'':'s'} could not be scanned. See Latest scan.`;scanned();});});
  root.querySelectorAll('[data-hosts-remove]').forEach(b=>b.onclick=()=>{removing=keyOf(b.dataset.server,b.dataset.member);note=error='';changed();});
  root.querySelector('[data-hosts-remove-cancel]')?.addEventListener('click',()=>{removing=null;changed();});
  root.querySelector('[data-hosts-remove-confirm]')?.addEventListener('click',e=>{const {server,member}=e.currentTarget.dataset;run('remove',async()=>{
   await api(`/api/workspace/hosts/servers/${encodeURIComponent(server)}/members/${encodeURIComponent(member)}`,{method:'DELETE'});removing=null;state=await api('/api/workspace/hosts',{timeoutMs:60000});note=`Removed ${memberLabel(member)}. Its authorized key stays on the host until you delete it there.`;scanned();});});
 }
 return {render,bind,reset};
}
