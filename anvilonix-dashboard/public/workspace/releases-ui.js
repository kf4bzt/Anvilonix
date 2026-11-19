const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function renderReleaseRows(data,expected=''){
 return data.apps.map(a=>{
  const palette=!a.paletteSha256||!data.paletteReference?'Unknown':a.paletteSha256===data.paletteReference?'Matches Dashboard':'Differs from Dashboard';
  const revision=expected?(a.revision===null?'Unknown':a.revision===expected?'Matches target':'Differs from target'):'No target selected';
  const health={ok:'App reachable',unavailable:'Health probe unavailable',unconfigured:'Not configured','unexpected-app':'Unexpected app response'}[a.health]||'Unknown';
  return `<tr data-release-app="${esc(a.id)}"><td><strong>${esc(a.name)}</strong><small>${esc(health)}</small>${a.metadata==='unexpected-app'?'<small>Unexpected build identity</small>':a.metadata!=='available'?'<small>Build metadata unavailable</small>':''}</td><td>${esc(a.version||'Unknown')}</td><td>${a.revision?`<code title="${esc(a.revision)}">${esc(String(a.revision).slice(0,12))}</code>`:'<code>Unknown</code>'}<small>${esc(revision)}</small></td><td><span class="pill ${palette==='Differs from Dashboard'?'warn':''}">${esc(palette)}</span>${a.paletteSha256?`<details><summary>Checksum</summary><code>${esc(a.paletteSha256)}</code></details>`:''}</td><td>${a.builtAt?esc(new Date(a.builtAt).toLocaleString()):'Unknown'}</td></tr>`;
 }).join('');
}
export function releasesUI({api,changed}){
 let data=null,loading=false,checked=0,error='',expected='',draft='',generation=0,controller;
 function reset(){generation++;controller?.abort();data=null;loading=false;checked=0;error='';expected='';draft='';}
 async function load({force=false}={}){
  if(loading||(!force&&checked&&Date.now()-checked<30000))return;
  const version=++generation;controller?.abort();controller=new AbortController();loading=true;error='';changed();
  try{const result=await api('/api/workspace/releases'+(force?'?refresh=1':''),{signal:controller.signal});if(version!==generation)return;data=result;checked=Date.now();}
  catch{if(version!==generation)return;data=null;checked=Date.now();error='Release information could not be read. Refresh to retry.';}
  finally{if(version===generation){loading=false;changed();}}
 }
 function render(){return `<section class="panel" data-releases-panel><div class="panel-heading"><div><h2>App releases</h2><p>Build revisions and shared palette assets reported by configured services.</p></div><button class="secondary" data-release-refresh ${loading?'disabled':''}>Refresh versions</button></div><form class="release-target"><label>Optional target release commit<input name="revision" value="${esc(draft)}" placeholder="Full 40-character Git commit" pattern="[a-fA-F0-9]{40}" maxlength="40" autocomplete="off"></label><button class="secondary">Compare release</button><button type="button" class="secondary" data-release-clear>Clear target</button></form>${loading?'<p class="muted" role="status">Checking app releases…</p>':''}${error?`<p class="callout">${esc(error)}</p>`:''}${data?`<div class="table-wrap release-table"><table><thead><tr><th>APP / HEALTH</th><th>PACKAGE VERSION</th><th>BUILD COMMIT</th><th>SHARED PALETTE</th><th>BUILT</th></tr></thead><tbody>${renderReleaseRows(data,expected)}</tbody></table></div><small class="muted">Checked ${esc(new Date(data.checkedAt).toLocaleString())}${loading?' · Refreshing; values are from the previous check.':''}</small>`:''}<p class="muted">Different build commits can be intentional. Choose a target only when coordinating a shared release. Unknown metadata does not mean an app is outdated. Health probes show app reachability, not Docker container health. Palette checksums cover the shared CSS asset, not app-specific styles or browser caches. This view does not deploy or restart apps.</p></section>`;}
 function bind(){const form=document.querySelector('[data-releases-panel] form');if(!form)return;form.elements.revision.oninput=e=>{draft=e.target.value;};form.onsubmit=e=>{e.preventDefault();const value=form.elements.revision.value.trim().toLowerCase();if(value&&!/^[a-f0-9]{40}$/.test(value))return;expected=value;draft=value;changed();};document.querySelector('[data-release-clear]').onclick=()=>{expected='';draft='';changed();};document.querySelector('[data-release-refresh]').onclick=()=>load({force:true});load();}
 return {render,bind,reset};
}
