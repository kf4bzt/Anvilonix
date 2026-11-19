import {icon} from './icons.js';
// Guided first run. While an administrator's workspace has no Incus connection, the
// overview becomes this setup page: trust Control's client certificate, register the
// server with an independently verified fingerprint, check the connection, see the optional
// apps and the next steps. After the first connection a shorter checklist stays on the
// overview until it is dismissed.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DISMISS_KEY='anvilonix.firstRun.dismissed';

// Shell commands for step 1. The certificate is written with a quoted heredoc, so nothing
// in it is expanded.
export function trustCommands(pem){
 return `cat > anvilonix-control.crt <<'CERT'\n${String(pem).trim()}\nCERT\nincus config trust add-certificate anvilonix-control.crt --name anvilonix-control`;
}
// Groups a 64-character fingerprint in pairs so it can be compared by eye.
export const groupFingerprint=f=>String(f||'').match(/.{1,2}/g)?.join(':')||'';

export const needsFirstRun=(snapshot,readOnly)=>!readOnly&&!!snapshot?.capabilities?.native&&snapshot.fleet?.status==='connected'&&Array.isArray(snapshot.fleet.data)&&snapshot.fleet.data.length===0;

const INTEGRATIONS=[
 ['backups','Backups','backups','Backups and restores. Add it with ./init.sh backups.','#protection'],
 ['monitoring','Monitoring','monitoring','Metrics and host checks. Add it with ./init.sh monitoring.','#monitoring'],
 ['deploy','Deploy','deployments','Application templates. Add it with ./init.sh deploy.','#deploy'],
 ['hosts','Hosts','hostUpdates','Host package and Incus updates over SSH. Add it with ./init.sh hosts.','#hosts'],
];
const STATUS={connected:['Connected','good'],partial:['Partial data','warn'],stale:['Stale sample','warn'],unavailable:['Unavailable','bad'],unconfigured:['Not added','']};
export function integrationRows(snapshot){
 return INTEGRATIONS.map(([id,name,key,hint,href])=>{const status=snapshot?.[key]?.status||'unconfigured',[label,kind]=STATUS[status]||STATUS.unavailable;
  const detail=status==='unconfigured'?hint:status==='unavailable'?`Linked but not answering. Check that the ${name} container is running.`:'Linked and answering.';
  return `<div class="mini-row" data-integration="${id}"><span class="pill ${kind}">${esc(label)}</span><div>${esc(name)}<small>${esc(detail)}</small></div>${status==='connected'?`<a class="text-link push" href="${href}">Open →</a>`:''}</div>`;}).join('');
}
const NEXT=[
 ['#topology','Declare your services','Tell Anvilonix which instances make up each service, so alerts and failure checks know what depends on what.'],
 ['#protection','Review backup coverage','See which instances have no protection plan.'],
 ['#protection','Run a first restore drill','Restore a backup into a scratch copy to prove it works.'],
 ['#overview','Check N-1 readiness','See what would stop if any one host failed.'],
];
const nextSteps=()=>`<div class="journey">${NEXT.map(([href,title,detail],i)=>`<a href="${href}">${String(i+1).padStart(2,'0')} / ${esc(title)}<span>${esc(detail)}</span></a>`).join('')}</div>`;
const step=(n,title,body,{done=false,later=false}={})=>`<section class="panel first-run-step${later?' later':''}" data-first-run-step="${n}"><div class="panel-heading"><div><h2>${done?'✓ ':''}${n}. ${esc(title)}</h2></div>${done?'<span class="pill good">Done</span>':later?'<span class="pill">After step 2</span>':''}</div>${body}</section>`;

function certificateBody(cert){
 if(cert.error)return `<p class="form-error" role="alert">${esc(cert.error)}</p><button class="secondary" data-first-run-cert-retry>Try again</button>`;
 if(!cert.data)return '<p class="muted">Reading Control\'s client certificate…</p>';
 const c=cert.data;
 return `<p>Incus accepts Incus Control by its client certificate, not a password. Run these commands once on any Incus server. A cluster trusts it on every member.</p>
<pre class="first-run-commands" data-first-run-commands>${esc(trustCommands(c.pem))}</pre>
<div class="workflow-actions"><button class="secondary" data-first-run-copy>Copy commands</button><button class="secondary" data-first-run-download>Download certificate</button></div>
<dl class="fact-list"><div><dt>SHA-256 FINGERPRINT</dt><dd><code>${esc(groupFingerprint(c.fingerprint))}</code></dd></div><div><dt>SUBJECT</dt><dd>${esc(c.subject||'Not reported')}</dd></div><div><dt>VALID UNTIL</dt><dd>${esc(c.validTo?new Date(c.validTo).toLocaleDateString():'Not reported')}</dd></div></dl>
<p class="muted">To check it worked, run <code>incus config trust list</code> on the server: it lists anvilonix-control with a fingerprint starting <code>${esc(c.fingerprint.slice(0,12))}</code>.</p>`;
}
const registerBody=()=>`<p>Incus Control pins each server's own certificate, so you confirm its fingerprint yourself instead of trusting whatever answers on the network.</p>
<ol class="first-run-list"><li>On the Incus server, make sure Incus listens on the network:<pre class="first-run-commands">incus config get core.https_address
# Printed nothing? Then:
incus config set core.https_address :8443</pre></li>
<li>Read the server's fingerprint there:<pre class="first-run-commands">incus info | grep certificate_fingerprint</pre></li>
<li>Choose <b>Connect Incus</b>, enter <code>https://&lt;server address&gt;:8443</code> and paste that fingerprint.</li></ol>
<div class="workflow-actions"><button class="primary" data-connect>＋ Connect Incus</button></div>`;
function doctorBody(servers){
 if(!servers.length)return '<p class="muted">Connection Doctor checks each step from Incus Control to the server: address, certificate pin, client trust and the Incus API.</p>';
 return `<p>Connection Doctor checks each step from Incus Control to the server: address, certificate pin, client trust and the Incus API.</p>${servers.map(s=>`<div class="mini-row"><span class="instance-icon">${icon('server')}</span><div>${esc(s.name)}<small>${s.reachable?`${s.total} instance${s.total===1?'':'s'} visible`:'Not answering yet'}</small></div><button class="secondary push" data-connection-doctor="${esc(s.id)}">Run Connection Doctor</button></div>`).join('')}`;
}

// The full first-run page: no connection yet.
export function renderFirstRun({snapshot,cert}){
 return `<div class="first-run" data-first-run>`+step(1,'Trust Incus Control on your Incus server',certificateBody(cert))
  +step(2,'Connect the server',registerBody())
  +step(3,'Check the connection',doctorBody([]),{later:true})
  +step(4,'Optional apps',`<p class="muted">The apps you chose at install. Each one is optional, and you can add one later.</p>${integrationRows(snapshot)}`)
  +step(5,'Next steps',`<p class="muted">Once a server is connected:</p>${nextSteps()}`,{later:true})+'</div>';
}

// The shorter checklist on the overview after the first connection.
export function renderChecklist({snapshot}){
 const servers=snapshot?.fleet?.data||[];
 return `<section class="panel first-run-checklist" data-first-run-checklist><div class="panel-heading"><div><h2>Finish setting up</h2><p>Your first Incus connection is registered. These steps are optional.</p></div><button class="secondary" data-first-run-dismiss>Dismiss</button></div>
<h3>Check the connection</h3>${doctorBody(servers)}<h3>Optional apps</h3>${integrationRows(snapshot)}<h3>Next steps</h3>${nextSteps()}</section>`;
}

export function firstRunUI({api,refresh,notice,storage=globalThis.localStorage}){
 const cert={data:null,error:null,loading:false};
 const read=()=>{try{return storage?.getItem(DISMISS_KEY)==='1';}catch{return false;}};
 const write=v=>{try{v?storage?.setItem(DISMISS_KEY,'1'):storage?.removeItem(DISMISS_KEY);}catch{}};
 async function loadCert(){
  if(cert.loading||cert.data)return;cert.loading=true;cert.error=null;
  try{cert.data=await api('/api/workspace/client-certificate');}catch(e){cert.error=e.message||'Could not read Control\'s client certificate.';}
  finally{cert.loading=false;}
  refresh();
 }
 return {
  render(snapshot){if(!cert.data&&!cert.error)loadCert();return renderFirstRun({snapshot,cert});},
  checklist(snapshot){return read()?'':renderChecklist({snapshot});},
  reopen(){write(false);},
  bind(root=document){
   root.querySelector('[data-first-run-copy]')?.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(trustCommands(cert.data.pem));notice('Commands copied. Run them on an Incus server.');}catch{notice('Copy is blocked here. Select the commands and copy them instead.');}});
   root.querySelector('[data-first-run-download]')?.addEventListener('click',()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([cert.data.pem],{type:'application/x-pem-file'}));a.download='anvilonix-control.crt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);});
   root.querySelector('[data-first-run-cert-retry]')?.addEventListener('click',()=>{cert.error=null;loadCert();});
   root.querySelector('[data-first-run-dismiss]')?.addEventListener('click',()=>{write(true);notice('Setup checklist dismissed. Reopen it from Administration → Getting started.');refresh();});
  },
 };
}
