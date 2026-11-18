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

export function hostsUI({api,changed,scanned=()=>{}}){
 let state=null,loading=false,busy='',note='',error='',review=null,removing=null;
 // A background refresh rebuilds the page every 30 seconds, so typed addresses live here.
 let edits={},focus=null;
 function reset(){state=null;loading=false;busy=note=error='';review=removing=null;edits={};focus=null;}
 async function load(){loading=true;try{state=await api('/api/workspace/hosts',{timeoutMs:60000});}catch(e){state={configured:true,reachable:false,error:e.message};}loading=false;changed();}
 async function run(label,fn){if(busy)return;busy=label;note=error='';changed();try{await fn();}catch(e){error=e.message;}finally{busy='';changed();}}
 const v=(k,d)=>Object.hasOwn(edits,k)?edits[k]:d;
 const keyOf=(serverId,member)=>`${serverId}/${member}`;

 function keySection(){
  const k=state.key;
  return `<section class="panel"><div class="panel-heading"><div><h2>Runner key</h2><p>Run this once on each Incus host, as a user with sudo. It creates the <code class="inline">anvilonix-hosts</code> user, installs the runner's public key and allows passwordless sudo for it.</p></div><button type="button" class="secondary" data-hosts-copy>Copy setup script</button></div>
<p class="hosts-key">Key fingerprint <code class="inline">${esc(k.fingerprint)}</code></p>
<pre class="hosts-script">${esc(k.setupScript)}</pre>
${k.sourceAddress?`<p class="muted">The key only works from ${esc(k.sourceAddress)}.</p>`:'<p class="callout">Set HOSTS_SOURCE_ADDRESS on Anvilonix Hosts to the address hosts see it connect from. The setup script then accepts the key only from there.</p>'}</section>`;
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
  const scan=mapped.length?`<button type="button" class="secondary" data-hosts-scan data-server="${esc(conn.id)}" ${busy?'disabled':''}>${busy==='scan:'+conn.id?'Scanning…':'Scan all'}</button>`:'';
  return `<section class="panel"><div class="panel-heading"><div><h2>${esc(conn.name)}</h2><p>${conn.clustered?`Cluster with ${members.length} member${members.length===1?'':'s'}`:conn.clustered===false?'Standalone server':'Members unavailable'}. ${mapped.length} set up.</p></div>${scan}</div>${body}</section>`;
 }
 function render(){
  const active=document.activeElement,root=active?.closest?.('[data-hosts]');
  focus=root&&active.name?{name:active.name,start:active.selectionStart??null,end:active.selectionEnd??null}:null;
  if(!state){if(!loading)Promise.resolve().then(load);return '<section class="panel" data-hosts><p class="muted">Reading host access…</p></section>';}
  const messages=`${note?`<p class="callout" role="status">${esc(note)}</p>`:''}${error?`<p class="callout" role="alert">${esc(error)}</p>`:''}`;
  if(!state.configured)return `<section class="panel" data-hosts><p class="callout">Anvilonix Hosts is not configured. Install it (see <code class="inline">anvilonix-hosts/README.md</code>), then set HOSTS_URL and HOSTS_TOKEN for the Dashboard and restart it.</p></section>`;
  if(!state.reachable)return `<section class="panel" data-hosts><p class="callout" role="alert">${esc(state.error||'Anvilonix Hosts did not answer.')}</p><div class="workflow-actions"><button type="button" class="secondary" data-hosts-retry>Try again</button></div></section>`;
  return `<div data-hosts>${messages}${keySection()}${(state.connections||[]).map(connectionSection).join('')||'<section class="panel"><p class="muted">Register a connection in Incus Control first.</p></section>'}</div>`;
 }
 function bind(){
  const root=document.querySelector('[data-hosts]');if(!root)return;
  root.querySelectorAll('input[name^="addr:"],input[name^="port:"]').forEach(el=>{el.oninput=()=>{edits[el.name]=el.value;};});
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
   const r=await api('/api/workspace/hosts/scan',{method:'POST',body:JSON.stringify({serverId:server,...(member?{member}:{})}),timeoutMs:340000});
   state=await api('/api/workspace/hosts',{timeoutMs:60000});const failed=Object.values(r.results[server]||{}).filter(x=>!x.ok).length;
   note=failed?'':'Scan finished.';if(failed)error=`Scan finished; ${failed} host${failed===1?'':'s'} could not be scanned. See Latest scan.`;scanned();});});
  root.querySelectorAll('[data-hosts-remove]').forEach(b=>b.onclick=()=>{removing=keyOf(b.dataset.server,b.dataset.member);note=error='';changed();});
  root.querySelector('[data-hosts-remove-cancel]')?.addEventListener('click',()=>{removing=null;changed();});
  root.querySelector('[data-hosts-remove-confirm]')?.addEventListener('click',e=>{const {server,member}=e.currentTarget.dataset;run('remove',async()=>{
   await api(`/api/workspace/hosts/servers/${encodeURIComponent(server)}/members/${encodeURIComponent(member)}`,{method:'DELETE'});removing=null;state=await api('/api/workspace/hosts',{timeoutMs:60000});note=`Removed ${memberLabel(member)}. Its authorized key stays on the host until you delete it there.`;scanned();});});
 }
 return {render,bind,reset};
}
