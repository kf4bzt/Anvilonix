import {topologyUI} from './topology-ui.js';
import {releasesUI} from './releases-ui.js';
import {insightsUI} from './insights-ui.js';
import {deploymentRouteSuggestion} from './gateway-publish.js';
import {gatewayUI} from './gateway-ui.js';
import {renderInstanceActions} from './instance-actions.js';
import {requestJSON} from './request.js';
import {monitoringUI} from './monitoring-ui.js';
import {alertRulesUI} from './alert-rules-ui.js';
import {createPushUI} from './push-ui.js';
import {createActivityUI} from './activity-ui.js';
import {protectionUI} from './protection-ui.js';
import {drillsUI} from './drills-ui.js';
import {assistantUI} from './assistant-ui.js';
import {gitopsUI} from './gitops-ui.js';
import {hostsUI,shortVersion,scanHosts} from './hosts-ui.js';
import { nativeUI } from './native-ui.js';
import {firstRunUI,needsFirstRun} from './first-run-ui.js';
import {icon,fillIcons,categoryIcon} from './icons.js';
import {createCommandPalette} from './command-palette.js';
import {watchTimes} from './time.js';
import {instanceMetrics,instanceHealth,HEALTH_LABEL,createHistory,sparkline,duration,workloadFor} from './instance-health.js';
import {createHistoryCharts} from './history-chart.js';
import {createMonitoringInsights} from './monitoring-insights-ui.js';
import {createServiceStatus} from './service-status-ui.js';
import {createApiTokens} from './api-tokens-ui.js';
import {createMaintenanceWindows} from './maintenance-windows-ui.js';
import {createUpdateSchedules} from './update-schedules-ui.js';
import {createWeeklyReportUI} from './weekly-report-ui.js';
const history=createHistory();

// Copy buttons ([data-copy]) anywhere, including dialogs. The Clipboard API needs HTTPS;
// over plain HTTP on the LAN, fall back to a selected textarea and execCommand.
async function copyText(text){try{await navigator.clipboard.writeText(text);return true;}catch{const t=document.createElement('textarea');t.value=text;t.setAttribute('readonly','');t.style.position='fixed';t.style.opacity='0';document.body.append(t);t.select();let ok=false;try{ok=document.execCommand('copy');}catch{}t.remove();return ok;}}
document.addEventListener('click',async e=>{const b=e.target.closest?.('[data-copy]');if(!b)return;e.preventDefault();const ok=await copyText(b.dataset.copy);b.classList.toggle('copied',ok);b.title=ok?'Copied':'Copy failed. Select the text instead.';setTimeout(()=>{b.classList.remove('copied');b.title='Copy';},1500);});
import { instancesOf, placementOptions, filterInstances, deploymentFor, backupCandidates, safeUrl, searchItems, readinessLabels } from './model.js';
const $ = s => document.querySelector(s);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Not reported'; };
const ago = value => { const n = Date.parse(value); if (!Number.isFinite(n)) return 'Not reported'; const m = Math.max(0,Math.floor((Date.now()-n)/60000)); return m < 1 ? 'Just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m/60)}h ago` : `${Math.floor(m/1440)}d ago`; };
const bytes = value => Number.isFinite(value) ? value >= 1024**3 ? `${(value/1024**3).toFixed(1)} GiB` : `${(value/1024**2).toFixed(0)} MiB` : 'Not reported';
const pill = (text,kind='') => `<span class="pill ${esc(kind)}">${esc(text)}</span>`;
const source = s => s?.issue ? pill('Needs attention','warn') : pill(s?.status === 'connected' ? 'Connected' : s?.status === 'partial' ? 'Partial data' : s?.status === 'stale' ? 'Stale sample' : s?.status === 'unconfigured' ? 'Not configured' : 'Unavailable', s?.status === 'connected' ? 'good' : 'warn');
const empty = (title,detail) => `<div class="empty"><strong>${esc(title)}</strong>${esc(detail)}</div>`;
const link = (url,label,cls='secondary') => safeUrl(url) ? `<a class="${cls}" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>` : '';
// Notifications: one at a time in #notice, with an icon and a colour for the kind, a close
// button, and a timeout (paused while hovered). Kind defaults from the wording.
let noticeTimer;
function notify(message,kind){
  const text=String(message??'').trim();if(!text)return;
  kind??=/\b(fail|failed|could not|cannot|unavailable|refused|denied|error|stale)\b/i.test(text)?'warn':'success';
  const el=$('#notice'),wait=kind==='error'?15000:kind==='warn'?10000:6000,arm=()=>{clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{el.hidden=true;},wait);};
  el.className=`notice-${kind}`;el.setAttribute('role',kind==='error'?'alert':'status');
  el.innerHTML=`${icon(kind==='success'?'check':'alert')}<span class="notice-text">${esc(text)}</span><button type="button" class="notice-close" aria-label="Dismiss">×</button>`;
  el.hidden=false;el.querySelector('.notice-close').onclick=()=>{clearTimeout(noticeTimer);el.hidden=true;};
  el.onmouseenter=()=>clearTimeout(noticeTimer);el.onmouseleave=arm;arm();
}
const native=nativeUI({api,getSnapshot:()=>snapshot,refresh,notice:message=>{notify(message);}});
const firstRun=firstRunUI({api,refresh:()=>render(),notice:message=>{notify(message);}});
let snapshot, templates=[], user, busy=false, timer, category='all', filter='all', placement='', selected=null, detailTab='overview';
const pages = { wall:['Wall display','Fleet health for a spare screen.'], assistant:['Jarvis','Ask about your infrastructure; changes are proposals you approve.'], gitops:['GitOps','Declared configuration in Git, reviewed drift and an audit trail.'], hosts:['Host access','SSH access for Anvilonix Hosts to scan Incus hosts for package and Incus updates.'], topology:['Infrastructure topology','Configuration dependencies and alert signals.'], gateway:['Gateway','Routes, certificates and application access.'], overview:['Workspace overview','A clear view of your lab. A shorter path to your next action.'], infrastructure:['Infrastructure','Every instance, with its deployment, health and protection in one place.'], deploy:['Deploy services','From a curated template to a verified service.'], protection:['Data protection','Know what is stored. See what still needs verification.'], monitoring:['Fleet monitoring','Live resource samples and active alerts, together.'], activity:['Activity','Who changed what, what ran and what fired, across the suite.'], administration:['Administration','One workspace, with a clear view of its connections and boundaries.'] };
const READ_ONLY_PAGES = ['overview', 'infrastructure', 'monitoring', 'wall'];
let readOnly = false;
// A wall display session (display link) only ever shows the wall display.
let displayMode=false;
const page = () => displayMode ? 'wall' : pages[location.hash.slice(1)] && (!readOnly || READ_ONLY_PAGES.includes(location.hash.slice(1))) ? location.hash.slice(1) : 'overview';
function appLink(id,label,cls='secondary') { const app=snapshot?.apps?.find(a=>a.id===id); return app ? link(app.sso ? new URL('/sso/start',app.url).href : app.url,label,cls) : ''; }
const heading = (name,description,actions='') => `<div class="page-heading"><div><h1>${esc(name)}</h1><p class="muted">${esc(description)}</p></div><div class="actions">${actions}</div></div>`;
const panel = (title,description,content,action='') => `<section class="panel"><div class="panel-heading"><div><h2>${esc(title)}</h2>${description ? `<p>${esc(description)}</p>` : ''}</div>${action}</div>${content}</section>`;
function metric(label,value,detail,iconName) { return `<div class="metric"><div class="metric-label">${esc(label)}<span>${icon(iconName)}</span></div><div class="metric-value">${esc(value)}</div><small>${esc(detail)}</small></div>`; }
const gateway=gatewayUI({api,getSnapshot:()=>snapshot,heading,panel,changed:()=>{if(snapshot&&page()==='gateway')render();},notice:message=>{notify(message);}});
const charts=createHistoryCharts({api});
const serviceStatus=createServiceStatus({api,panel,source,charts,notify,rerender:()=>render()});
const apiTokens=createApiTokens({api,panel,notify,rerender:()=>render()});
const weeklyReport=createWeeklyReportUI({api,panel,notify,rerender:()=>{if(snapshot&&!readOnly&&page()==='administration')render();}});
const maintenance=createMaintenanceWindows({api,panel,notify,rerender:()=>render(),getSnapshot:()=>snapshot,getServices:()=>serviceStatus.names(),isReadOnly:()=>readOnly});
const monitorInsights=createMonitoringInsights({api,panel,empty,source,isReadOnly:()=>readOnly,openResources:(serverId,name,suggest)=>{
  const target=instancesOf(snapshot).find(i=>i.serverId===serverId&&i.name===name);
  if(!target)return notify('That instance is not in the current inventory.');
  native.resources(target,suggest);
}});
const monitor=monitoringUI({getSnapshot:()=>snapshot,heading,panel,metric,bytes,stamp,pill,esc,empty,source,appLink,alertList,charts});
const activityUI=createActivityUI({api,heading,panel,empty,rerender:()=>{if(snapshot&&!readOnly&&page()==='activity')render();}});
const pushUI=createPushUI({api,panel,notify,rerender:()=>{if(snapshot&&page()==='monitoring')render();}});
// Push is for people (operators and admins), never a wall display.
const pushVisible=()=>!displayMode&&(!readOnly||snapshot?.role==='operator');
const alertRules = alertRulesUI({ api, heading, panel, empty, source, rerender: () => render(), notify: text => { notify(text); } });
const assistant=assistantUI({api,user:()=>user,changed:()=>{if(snapshot&&!readOnly&&page()==='assistant')render();}});
const gitops=gitopsUI({api,servers:()=>snapshot?.fleet?.data||[],changed:()=>{if(snapshot&&!readOnly&&page()==='gitops')render();}});
const hosts=hostsUI({api,changed:()=>{if(snapshot&&!readOnly&&page()==='hosts')render();},scanned:()=>refresh()});
const schedulesUI=createUpdateSchedules({api,panel,notify,rerender:()=>{if(snapshot&&!readOnly&&page()==='hosts')render();},getSnapshot:()=>snapshot});
const drills=drillsUI({api,changed:()=>{if(snapshot&&!readOnly&&page()==='protection')render();}});
const insights=insightsUI({api,changed:()=>{if(snapshot&&!readOnly&&page()==='overview')render();}});
const topology=topologyUI({api,healthOf:(serverId,name)=>{const i=snapshot&&instancesOf(snapshot).find(x=>x.serverId===serverId&&x.name===name);return i?instanceHealth(snapshot,i):null;},watchOperations:()=>native.watch(),reviewMove:(s,n)=>native.instanceMove(s,n),reviewEvacuate:(s,n)=>native.memberEvacuate(s,n),changed:()=>{if(snapshot&&!readOnly&&page()==='topology')render();}});
const releases=releasesUI({api,changed:()=>{if(snapshot&&!readOnly&&page()==='administration')render();}});
function evidence(d) { return d ? pill(readinessLabels[d.serviceStatus] || 'Not verified', d.serviceStatus==='ready'?'good':['setup-failed','timed-out'].includes(d.serviceStatus)?'bad':'warn') : pill('Not tracked'); }
function canMoveInstance(instance,snapshot){
  if(!snapshot.fleet.data)return false;
  const server=snapshot.fleet.data.find(s=>s.id===instance.serverId);
  if(!server||!server.clustered)return false;
  const members=server.members||[];
  const currentMember=members.find(m=>m.name===instance.host);
  if(!currentMember)return false;
  return members.some(m=>m.name!==currentMember.name&&m.status==='Online');
}
function canManagePorts(instance,snapshot){
  if(instance.status!=='Stopped')return false;
  if(!snapshot.fleet.data)return false;
  const server=snapshot.fleet.data.find(s=>s.id===instance.serverId);
  return !!server?.clustered;
}
// Health and live usage for one instance row. Values are measured, or "—" with a reason.
function healthBadge(h,{reasons=false}={}){const top=h.reasons.find(r=>r.level===h.level&&h.level!=='good')||null;return `<span class="health health-${h.level}" title="${esc(h.reasons.map(r=>r.text).join(' · '))}"><span class="health-dot"></span>${esc(HEALTH_LABEL[h.level])}</span>${reasons?'':`<small>${esc(top?top.text:h.level==='off'?'Not running':'All checks pass')}</small>`}`;}
const usage=(used,total,fmt)=>used===null?'<span class="muted">—</span>':`${esc(fmt(used))}${total?`<small>of ${esc(fmt(total))}</small><progress value="${Math.min(used,total)}" max="${total}" aria-label="${esc(Math.round(used/total*100))}% used"></progress>`:''}`;
function instanceCells(i){const h=instanceHealth(snapshot,i),m=instanceMetrics(snapshot,i),cpu=m.cpuPercent===null?`<span class="muted" title="${i.status==='Running'?'Add Monitoring to measure CPU':'Not running'}">—</span>`:`${esc(m.cpuPercent.toFixed(m.cpuPercent<10?1:0))}%<progress value="${Math.min(m.cpuPercent,100)}" max="100" aria-label="CPU ${esc(Math.round(m.cpuPercent))}%"></progress>`;
 return `<td>${healthBadge(h)}</td><td>${m.ipv4?`<code>${esc(m.ipv4)}</code>`:'<span class="muted">—</span>'}${m.startedAt?`<small>up ${esc(duration(Date.now()-Date.parse(m.startedAt)))}</small>`:''}</td><td class="usage">${cpu}</td><td class="usage">${usage(m.memoryUsed,m.memoryLimit,bytes)}</td><td class="usage">${usage(m.diskUsed,m.diskTotal,bytes)}</td>`;}
// The browser tab shows how many instances need attention: "(2) Anvilonix · …" and an
// amber or red dot on the icon, so problems are visible from any other tab.
const BASE_TITLE=document.title;
// The lab's name (Administration → Workspace) leads the tab title and replaces the tagline.
const labName=()=>snapshot?.workspace?.labName||'';
const baseTitle=()=>labName()?`${labName()} · Anvilonix`:BASE_TITLE;
function applyLabName(){const t=$('#brand-tagline');if(t)t.textContent=labName()?labName().toUpperCase():'YOUR LAB, CONNECTED.';}
function tabStatus(){
  const levels=snapshot&&snapshot.fleet.status==='connected'?instancesOf(snapshot).map(i=>instanceHealth(snapshot,i).level):[];
  const bad=levels.filter(l=>l==='bad').length,warn=levels.filter(l=>l==='warn').length,n=bad+warn;
  document.title=n?`(${n}) ${baseTitle()}`:baseTitle();applyLabName();
  const icon=document.getElementById('favicon'),href=`/workspace/favicon${bad?'-bad':warn?'-warn':''}.svg`;
  if(icon&&icon.getAttribute('href')!==href)icon.setAttribute('href',href);
}
// Overview: how the whole fleet is doing, and what to look at first.
const NEEDS_ATTENTION=['bad','warn','unknown'],HEALTH_ORDER=['bad','warn','unknown','off','good'];
// Instance table sorting: name A-Z; health worst first; usage largest first. Unknown last.
let sortKey='name',sortDir=1;
const SORT_FIRST={name:1,health:1,cpu:-1,memory:-1,disk:-1};
function sortValue(i,key){if(key==='name')return i.name.toLowerCase();if(key==='health')return HEALTH_ORDER.indexOf(instanceHealth(snapshot,i).level);const m=instanceMetrics(snapshot,i);return key==='cpu'?m.cpuPercent:key==='memory'?m.memoryUsed:m.diskUsed;}
function sortInstances(items){const v=new Map(items.map(i=>[i,sortValue(i,sortKey)]));return [...items].sort((a,b)=>{const x=v.get(a),y=v.get(b);if(x===null||x===undefined)return y===null||y===undefined?a.name.localeCompare(b.name):1;if(y===null||y===undefined)return -1;return (x<y?-1:x>y?1:a.name.localeCompare(b.name))*sortDir;});}
const sortHeader=(key,label)=>`<th aria-sort="${sortKey===key?(sortDir===1?'ascending':'descending'):'none'}"><button class="sort-button" data-sort="${key}">${label}<span class="sort-mark">${sortKey===key?(sortDir===1?'▲':'▼'):''}</span></button></th>`;
function fleetHealth(){
  if(snapshot.fleet.status!=='connected')return '';
  const items=instancesOf(snapshot).map(i=>({i,h:instanceHealth(snapshot,i)}));if(!items.length)return '';
  const count=l=>items.filter(x=>x.h.level===l).length;
  const chips=HEALTH_ORDER.filter(count).map(l=>NEEDS_ATTENTION.includes(l)?`<button class="health-count health-${l}" data-health-attention><span class="health-dot"></span><strong>${count(l)}</strong>${esc(HEALTH_LABEL[l])}</button>`:`<span class="health-count health-${l}"><span class="health-dot"></span><strong>${count(l)}</strong>${esc(HEALTH_LABEL[l])}</span>`).join('');
  const attention=items.filter(x=>NEEDS_ATTENTION.includes(x.h.level)).sort((a,b)=>HEALTH_ORDER.indexOf(a.h.level)-HEALTH_ORDER.indexOf(b.h.level)||a.i.name.localeCompare(b.i.name));
  const why=h=>h.reasons.filter(r=>r.level===h.level).map(r=>r.text).join(' · ');
  const rows=attention.slice(0,6).map(({i,h})=>`<div class="mini-row attention-row"><span class="health health-${h.level}"><span class="health-dot"></span></span><div><strong>${esc(i.name)}</strong><small>${esc(i.serverName)} · ${esc(why(h))}</small></div><button class="secondary push" data-instance="${esc(i.serverId)}" data-name="${esc(i.name)}">Open</button></div>`).join('');
  const more=attention.length>6?`<button class="text-link" data-health-attention>${attention.length-6} more in Infrastructure →</button>`:'';
  return panel('Fleet health',`${items.length} instance${items.length===1?'':'s'}. State, alerts, backups, updates and usage, combined.`,`<div class="health-counts">${chips}</div>${attention.length?`<h3 class="attention-title">Needs attention</h3>${rows}${more}`:empty('Nothing needs attention','Every instance is healthy or stopped.')}`);
}
// Wall display (#wall): fleet health, attention, alerts, backups and connections in large type
// for a spare screen. No sidebar or header; refreshes with the workspace every 30 seconds.
let wakeLock=null;
function wallView(){
  const known=snapshot.fleet.status==='connected',items=known?instancesOf(snapshot).map(i=>({i,h:instanceHealth(snapshot,i)})):[];
  const count=l=>items.filter(x=>x.h.level===l).length;
  const tiles=HEALTH_ORDER.map(l=>`<div class="wall-count health-${l}${count(l)?'':' zero'}"><strong>${count(l)}</strong><span>${esc(HEALTH_LABEL[l])}</span></div>`).join('');
  const attention=items.filter(x=>NEEDS_ATTENTION.includes(x.h.level)).sort((a,b)=>HEALTH_ORDER.indexOf(a.h.level)-HEALTH_ORDER.indexOf(b.h.level)||a.i.name.localeCompare(b.i.name));
  const why=h=>h.reasons.filter(r=>r.level===h.level).map(r=>r.text).join(' · ');
  const list=attention.length?attention.slice(0,10).map(({i,h})=>`<li class="health-${h.level}"><span class="health-dot"></span><strong>${esc(i.name)}</strong><small>${esc(i.serverName)} · ${esc(why(h))}</small></li>`).join('')+(attention.length>10?`<li class="wall-more">${attention.length-10} more</li>`:''):'<li class="wall-ok">Nothing needs attention</li>';
  const alerts=snapshot.alerts.status!=='connected'?'<li class="wall-unknown">Alerts could not be read</li>':(snapshot.alerts.data?.active||[]).length?(snapshot.alerts.data.active).slice(0,8).map(a=>`<li class="${a.severity==='critical'?'health-bad':'health-warn'}"><span class="health-dot"></span><strong>${esc(a.title||a.rule||'Alert')}</strong><small>${esc(a.subject||a.message||'')}</small></li>`).join(''):'<li class="wall-ok">No active alerts</li>';
  const cov=snapshot.backups?.status==='connected'?(snapshot.backups.data?.coverage||[]):null,now=Date.now();
  const recent=cov?cov.filter(c=>c.latestBackup?.createdAt&&now-Date.parse(c.latestBackup.createdAt)<48*3600000).length:0;
  const backups=cov?`<div class="wall-stat"><strong>${recent}<small>/${cov.length}</small></strong><span>backed up in the last 48 hours</span></div><div class="wall-stat"><strong>${cov.filter(c=>c.coverage==='missing').length}</strong><span>with no backup or schedule</span></div>`:`<div class="wall-stat muted"><span>${snapshot.backups?.status==='unconfigured'?'Backups not added':'Backups could not be read'}</span></div>`;
  const servers=(snapshot.fleet.data||[]).map(sv=>`<li class="${sv.reachable?'health-good':'health-bad'}"><span class="health-dot"></span><strong>${esc(sv.name)}</strong><small>${sv.reachable?`${sv.running} running of ${sv.total}`:'Not reachable'}</small></li>`).join('')||'<li class="wall-unknown">No connections</li>';
  const clock=new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
  return `<section class="wall" data-wall><header class="wall-top"><div class="wall-brand"><span class="brand-icon">A</span><span>ANVILONIX${labName()?`<small>${esc(labName())}</small>`:''}</span></div><div class="wall-meta"><span class="wall-clock" data-wall-clock>${esc(clock)}</span><span>${known?'Updated '+esc(ago(snapshot.generatedAt)):'Fleet data unavailable'}</span></div><div class="wall-controls"><button class="secondary" data-wall-fullscreen>${icon('monitor')}Full screen</button>${displayMode?'':'<a class="secondary" href="#overview" data-wall-exit>Exit</a>'}</div></header>
<div class="wall-counts">${tiles}</div>
<div class="wall-grid"><div class="wall-card wall-wide"><h2>Needs attention</h2><ul>${list}</ul></div><div class="wall-card"><h2>Active alerts</h2><ul>${alerts}</ul></div><div class="wall-card"><h2>Backups</h2>${backups}</div><div class="wall-card wall-conn"><h2>Connections</h2><ul>${servers}</ul></div></div></section>`;
}
function bindWall(){
  const fs=document.querySelector('[data-wall-fullscreen]');if(!fs)return;
  fs.onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{notify('Full screen is not available in this browser.','warn');}};
  const exit=document.querySelector('[data-wall-exit]');if(exit)exit.onclick=()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});};
  if(!wakeLock&&navigator.wakeLock)navigator.wakeLock.request('screen').then(l=>{wakeLock=l;l.addEventListener('release',()=>{wakeLock=null;});}).catch(()=>{});
  // Fade the controls while the mouse is still.
  const wall=document.querySelector('[data-wall]');let idle;const wake=()=>{wall.classList.remove('idle');clearTimeout(idle);idle=setTimeout(()=>wall.classList.add('idle'),4000);};wall.onmousemove=wake;wake();
}
document.addEventListener('keydown',e=>{if(!displayMode&&e.key==='Escape'&&document.body.classList.contains('wall-mode')&&!document.fullscreenElement&&!document.querySelector('dialog[open]'))location.hash='#overview';});
setInterval(()=>{const c=document.querySelector('[data-wall-clock]');if(c)c.textContent=new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});},15000);
// Wall displays: named, revocable display links (Administration).
let displayState=null,displayLoadedAt=0,newDisplayLink=null,revokeArmed=null;
function loadDisplays(force=false){if(!force&&displayState&&Date.now()-displayLoadedAt<60000)return;displayLoadedAt=Date.now();api('/api/workspace/display-keys').then(d=>{displayState=d;if(page()==='administration')render();}).catch(()=>{});}
function wallDisplaysPanel(){
  const d=displayState;
  const setup=d&&!d.configured?`<div class="callout">Set up once: create a read-only <b>viewer</b> account under Users, then set <code>DISPLAY_USERNAME</code> and <code>DISPLAY_PASSWORD</code> for the Dashboard (in <code>deploy/anvilonix/.env</code>) and restart it. A display link only shows the wall display, signs back in after restarts and can be revoked here.</div>`:'';
  const fresh=newDisplayLink?`<div class="callout display-link"><span><strong>Display link for ${esc(newDisplayLink.name)}</strong> (shown once). Open it on the screen, or bookmark it there.</span><div class="display-link-row"><code>${esc(newDisplayLink.url)}</code><button type="button" class="copy-button" data-copy="${esc(newDisplayLink.url)}" aria-label="Copy display link" title="Copy">${icon('copy')}</button></div></div>`:'';
  const rows=!d?'<p class="muted">Reading wall displays…</p>':d.keys.length?d.keys.map(k=>`<div class="mini-row"><span class="instance-icon">${icon('monitor')}</span><div><strong>${esc(k.name)}</strong><small>Created by ${esc(k.createdBy||'unknown')} ${esc(k.createdAt)} · ${k.lastUsedAt?`last used ${esc(k.lastUsedAt)}`:'never used'}</small></div><button class="secondary push" data-revoke-display="${esc(k.id)}">${revokeArmed===k.id?'Confirm revoke':'Revoke'}</button></div>`).join(''):'<p class="muted">No wall displays yet.</p>';
  return panel('Wall displays','Links that show only the wall display, for a screen or TV. They stay signed in and can be revoked here.',`${setup}${fresh}<form class="workspace-name-form" data-display-form><label>Display name<input name="name" maxlength="40" placeholder="For example: Lab TV" autocomplete="off" required></label><button class="secondary" ${d&&!d.configured?'disabled':''}>Create display link</button></form><div class="display-list">${rows}</div>`);
}
function bindDisplays(){
  loadDisplays();
  const f=document.querySelector('[data-display-form]');
  if(f)f.onsubmit=async e=>{e.preventDefault();const b=f.querySelector('button');b.disabled=true;try{const r=await api('/api/workspace/display-keys',{method:'POST',body:JSON.stringify({name:f.elements.name.value})});newDisplayLink={name:r.name,url:`${location.origin}/workspace/#display=${r.key}`};notify(`Display link created for ${r.name}. Copy it now: it is shown once.`);loadDisplays(true);}catch(err){notify(err.message,'error');b.disabled=false;}};
  document.querySelectorAll('[data-revoke-display]').forEach(b=>b.onclick=async()=>{const id=b.dataset.revokeDisplay;if(revokeArmed!==id){revokeArmed=id;render();return;}revokeArmed=null;try{await api('/api/workspace/display-keys/'+encodeURIComponent(id),{method:'DELETE'});notify('Display revoked. That screen is signed out on its next refresh.');newDisplayLink=null;loadDisplays(true);}catch(err){notify(err.message,'error');}});
}
function bindWorkspaceForm(){bindDisplays();const f=document.querySelector('[data-workspace-form]');if(!f)return;f.onsubmit=async e=>{e.preventDefault();const b=f.querySelector('button');b.disabled=true;try{const r=await api('/api/workspace/settings',{method:'PUT',body:JSON.stringify({labName:f.elements.labName.value})});snapshot.workspace=r;notify(r.labName?`Lab name saved: ${r.labName}.`:'Lab name cleared.');render();}catch(err){notify(err.message,'error');}finally{b.disabled=false;}};}
// "What's new": once per browser after the Dashboard is updated. The first visit only
// records the version; later visits offer the change list for every newer release.
const SEEN_KEY='anvilonix.seenVersion';
const semver=v=>String(v||'0').split(/[.-]/).slice(0,3).map(n=>parseInt(n,10)||0);
const newer=(a,b)=>{const x=semver(a),y=semver(b);for(let k=0;k<3;k++){if(x[k]!==y[k])return x[k]>y[k];}return false;};
let whatsNewChecked=false;
async function whatsNew(){
  if(displayMode||whatsNewChecked||!snapshot?.version)return;whatsNewChecked=true;
  let seen=null;try{seen=localStorage.getItem(SEEN_KEY);}catch{}
  const remember=()=>{try{localStorage.setItem(SEEN_KEY,snapshot.version);}catch{}};
  if(!seen){remember();return;}
  if(!newer(snapshot.version,seen))return;
  let log=[];try{log=await requestJSON('/workspace/changelog.json',{timeoutMs:8000});}catch{}
  const entries=(Array.isArray(log)?log:[]).filter(e=>newer(e.version,seen)&&!newer(e.version,snapshot.version)).slice(0,6);
  const card=document.createElement('div');card.id='whats-new';card.setAttribute('role','status');
  card.innerHTML=`${icon('sparkle')}<div><strong>Updated to ${esc(snapshot.version)}</strong><small>${entries.length?`${entries.reduce((n,e)=>n+e.items.length,0)} changes since ${esc(seen)}`:'See what changed'}</small></div><button class="secondary" data-whats-new-open>What's new</button><button class="icon-button" data-whats-new-close aria-label="Dismiss">×</button>`;
  document.body.append(card);
  const done=()=>{remember();card.remove();};
  card.querySelector('[data-whats-new-close]').onclick=done;
  card.querySelector('[data-whats-new-open]').onclick=()=>{done();let d=document.getElementById('whats-new-dialog');if(!d){d=document.createElement('dialog');d.id='whats-new-dialog';d.setAttribute('aria-labelledby','whats-new-title');document.body.append(d);d.addEventListener('click',e=>{if(e.target===d||e.target.closest('[data-close]'))d.close();});}
    d.innerHTML=`<div class="shortcuts-head">${icon('sparkle')}<h2 id="whats-new-title">What's new</h2><button class="icon-button" aria-label="Close" data-close>×</button></div>${entries.length?entries.map(e=>`<section class="whats-new-release"><h3>${esc(e.version)}<small>${esc(e.date||'')}</small></h3><ul>${e.items.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></section>`).join(''):'<p class="muted">The change list for this release is not available.</p>'}`;d.showModal();};
}
// Quick actions on a row: shown on hover or keyboard focus (always on touch screens). Each
// opens the same reviewed dialog as its button in the instance panel.
function rowActions(i){
  if(readOnly||!snapshot.capabilities?.native)return '';
  const b=(action,ic,label)=>`<button class="row-action" data-row-action="${action}" data-server="${esc(i.serverId)}" data-name="${esc(i.name)}" aria-label="${esc(label)} ${esc(i.name)}" title="${esc(label)}">${icon(ic)}</button>`;
  const running=i.status==='Running';
  return `<span class="row-actions">${running?b('terminal','terminal','Terminal')+b('restart','refresh','Restart'):i.status==='Stopped'?b('start','play','Start'):''}${b('snapshots','camera','Snapshots')}</span>`;
}
function table(items,limit=Infinity) {
  if (!items.length) return empty('No instances in this view','Register a cluster in Control, deploy a service, or adjust the filter.');
  return `<div class="table-wrap"><table><thead><tr>${sortHeader('name','INSTANCE')}${sortHeader('health','HEALTH')}<th>ADDRESS</th>${sortHeader('cpu','CPU')}${sortHeader('memory','MEMORY')}${sortHeader('disk','DISK')}<th>CONNECTION / HOST</th><th></th></tr></thead><tbody>${sortInstances(items).slice(0,limit).map(i => { const d=deploymentFor(snapshot,i); return `<tr><td><button class="name-button" data-instance="${esc(i.serverId)}" data-name="${esc(i.name)}"><span class="instance-icon">${icon(i.type==='virtual-machine'?'monitor':'box')}</span><span class="name-copy"><strong>${esc(i.name)}</strong><small>${i.type==='virtual-machine'?'Virtual machine':'Container'} · ${esc(i.status||'Unknown')}</small></span></button></td>${instanceCells(i,d)}<td>${esc(i.serverName)}<small>${esc(i.host||'Host not reported')}</small></td><td class="table-actions">${rowActions(i)}<button data-instance="${esc(i.serverId)}" data-name="${esc(i.name)}" aria-label="Inspect ${esc(i.name)}">Inspect →</button></td></tr>`; }).join('')}</tbody></table></div>`;
}
function alertList(limit=5) {
  if (snapshot.alerts.status!=='connected') return empty('Alert source unavailable','Current alert state could not be read. This is not an all-clear.');
  const alerts=snapshot.alerts.data?.active || [];
  if (!alerts.length) return empty('No active alerts reported','Incus Control currently reports no active alerts.');
  return alerts.slice(0,limit).map(a=>`<div class="mini-row"><span class="event-dot ${a.severity==='critical'?'bad':'warn'}"></span><div><strong>${esc(a.title || a.rule || a.key || 'Active alert')}</strong><small>${esc(a.message || a.resource || 'Review this alert in Control.')}</small></div>${a.maintenance?pill('Maintenance','blue'):''}${pill(a.severity || 'Alert','warn')}${!readOnly&&snapshot.capabilities?.native&&a.key?`<button class="secondary" data-alert-ack="${esc(a.key)}" title="Clears it now; Control raises it again on its next check if the condition continues">Acknowledge</button>`:''}</div>`).join('');
}
// Control's update tracker, administrators only. Absent data means not checked, never up to date.
function updatesPanel() {
  const u=snapshot.updates;if(!u||readOnly)return '';
  const h=snapshot.hostUpdates,scanHosts=h?.status==='connected'&&h.data?.hosts?.length?'<button class="secondary" data-hosts-scan-all>Scan hosts</button>':'';
  const action=`<div class="workflow-actions updates-actions">${scanHosts}<button class="secondary" data-updates-rescan>Rescan</button></div>`;
  if(u.status!=='connected'||!u.data)return panel('Updates','Incus, image and guest package updates reported by Control.',empty('Update information unavailable','Control did not return its update tracker. This is not an all-clear.'),action);
  const d=u.data,rows=(snapshot.fleet.data||[]).map(s=>{const dm=d.daemon[s.id],imgs=Object.values(d.images[s.id]||{}),guests=Object.values(d.guests[s.id]||{}),pending=guests.filter(g=>g.pending>0);
    return `<tr><td>${esc(s.name)}</td><td>${dm?.version?esc(dm.version)+(dm.outdated?' '+pill('Outdated','warn'):'')+(dm.mismatched?' '+pill('Members differ','warn'):''):'Not checked'}<small>${(dm?.members||[]).map(m=>`${esc(m.name)} ${esc(m.version||'?')}`).join(' · ')}</small></td><td>${imgs.length?`${imgs.filter(i=>i.outdated).length} of ${imgs.length} outdated`:'Not checked'}</td><td>${guests.length?`${pending.length} of ${guests.length} with updates (${pending.reduce((n,g)=>n+g.pending,0)} packages)`:'Not checked'}</td><td class="updates-hosts">${hostsCell(s)}</td></tr>`;}).join('');
  return panel('Updates',`Latest Incus release: ${d.latest?.version||'not checked'}. Reported by Control; missing data means not checked, not up to date.`,rows?`<div class="table-wrap"><table><thead><tr><th>SERVER</th><th>INCUS</th><th>IMAGES</th><th>GUEST PACKAGES</th><th>HOSTS</th></tr></thead><tbody>${rows}</tbody></table></div>`:empty('No servers reported','No connected Incus servers were listed.'),action);
}
// Host packages and Incus versions from Anvilonix Hosts scans, summed over the server's set-up hosts.
function hostsCell(s) {
  const h=snapshot.hostUpdates;
  if(!h||h.status==='unconfigured')return '<a href="#hosts">Not set up</a>';
  if(h.status!=='connected'||!h.data)return 'Unavailable';
  const mapped=h.data.hosts.filter(x=>x.connection===s.id);if(!mapped.length)return '<a href="#hosts">Not set up</a>';
  const results=mapped.map(x=>h.data.results[s.id]?.[x.member]).filter(Boolean),ok=results.filter(r=>r.ok),failed=results.length-ok.length,unscanned=mapped.length-results.length;
  const pending=ok.reduce((n,r)=>n+(r.packages.pending||0),0),security=ok.reduce((n,r)=>n+(r.packages.security||0),0),reboot=ok.filter(r=>r.rebootRequired).length;
  const incus=[...new Set(ok.filter(r=>r.incus.candidate&&r.incus.candidate!==r.incus.installed).map(r=>shortVersion(r.incus.candidate)))];
  const parts=[];
  if(ok.length)parts.push(pending?`${pending} package${pending===1?'':'s'}${security?` (<b>${security} security</b>)`:''}`:'Packages up to date');
  if(reboot)parts.push(`${reboot} need${reboot===1?'s':''} reboot`);
  if(incus.length)parts.push(`Incus ${incus.map(esc).join(', ')} available`);
  if(failed)parts.push(pill(`${failed} failed`,'bad'));
  if(unscanned)parts.push(`${unscanned} not scanned`);
  return `${parts.join(' · ')}<small>${ok.length} of ${mapped.length} host${mapped.length===1?'':'s'} checked · <a href="#hosts">Host access</a></small>`;
}
function activityList(items,limit=6) {
  if (!items.length) return empty('No recent activity reported','Activity will appear here as operations are recorded by the connected tools.');
  return items.slice(0,limit).map(a=>`<div class="mini-row"><span class="event-dot ${a.outcome==='failure'?'bad':''}"></span><div>${esc(a.action || a.title || 'Operation')}<small>${esc(a.resource || '')}${a.username ? ` · ${esc(a.username)}` : ''}</small></div><small class="push">${esc(ago(a.at || a.timestamp || a.createdAt))}</small></div>`).join('');
}
function activities() { return [...(snapshot.audit.data || []), ...(snapshot.deployments.data || []).map(d=>({action:`Deployment ${d.status}`,resource:d.instanceName,username:d.username,at:d.deployedAt,serverId:d.serverId}))].sort((a,b)=>(Date.parse(b.at||b.timestamp||b.createdAt)||0)-(Date.parse(a.at||a.timestamp||a.createdAt)||0)); }
function overview() {
  if(needsFirstRun(snapshot,readOnly))return heading('Set up Anvilonix','Connect your first Incus server. Each step is checked before the next one.')+firstRun.render(snapshot);
  const instances=instancesOf(snapshot),running=instances.filter(i=>i.status==='Running').length, servers=snapshot.fleet.data||[],resources=snapshot.backups.data?.resources||[],active=snapshot.alerts.data?.active||[],known=snapshot.fleet.status==='connected',unreachable=servers.filter(s=>!s.reachable).length,alertsKnown=snapshot.alerts.status==='connected';
  const deploy=(snapshot.deployments.data||[]).filter(d=>d.status!=='deleted'),ready=deploy.filter(d=>d.serviceStatus==='ready');
  return heading('Workspace overview','A clear view of your lab. A shorter path to your next action.', `<a class="secondary" href="#wall">${icon('monitor')}Wall display</a><a class="secondary" href="#infrastructure">View infrastructure</a><a class="primary" href="#deploy">＋ Deploy a service</a>`)
  + `<div class="source-line"><span class="live-dot"></span><span>${known?(unreachable?'Partial fleet data · some servers unavailable':'Connected to your infrastructure'):'Fleet data unavailable'}</span><span>·</span><span>Checked ${esc(ago(snapshot.generatedAt))}</span><span class="right">Updates every 30 seconds</span></div>`
  + (!readOnly&&snapshot.capabilities?.native?firstRun.checklist(snapshot):'')
  + fleetHealth()
  + `<div class="metrics">${metric('Instances',known?instances.length:'—',known?`${running} running · ${servers.length} registered clusters / servers${unreachable?` · ${unreachable} unreachable, excluded`:''}`:'Control source unavailable','server')}${metric('Verified services',['connected','partial'].includes(snapshot.deployments.status)?ready.length:'—',`${deploy.length} tracked deployments · readiness checked separately`,'check')}${metric('Stored backups',snapshot.backups.status==='connected'?(snapshot.backups.data.storage?.backupCount??resources.reduce((n,r)=>n+(r.backupCount||0),0)):'—','Stored copies · restore verification not reported','archive')}${metric('Active alerts',alertsKnown?active.length:'—',alertsKnown?(active.length?'Review current alerts':'No active alerts reported'):'Alert source unavailable','bell')}</div>`
  + (!readOnly?insights.render(servers):'')
  + `<div class="columns"><div>${panel('Your infrastructure','Select an instance to see the complete picture.',table(instances,6),'<a class="text-link" href="#infrastructure">View all →</a>')}${panel('Recent activity','Across operations and deployments.',activityList(activities()),source(snapshot.audit))}</div><div>${panel('Needs attention','Live alerts from Incus Control.',alertList(3),source(snapshot.alerts))}${panel('Protection at a glance','Stored backups and last recorded runs.',snapshot.backups.status!=='connected'?empty('Protection data unavailable','Connect or check the Backups status integration.'):resources.length?resources.slice(0,3).map(r=>`<div class="mini-row"><span class="instance-icon">${icon('archive')}</span><div>${esc(r.instance)}<small>Latest copy ${esc(ago(r.latestBackup?.createdAt))}</small></div><div class="push">${esc(r.backupCount)} copies<small>${esc(r.lastRun?.status || 'Run not reported')}</small></div></div>`).join('')+`<div class="panel-foot">Restore verification is not reported.</div>`:empty('No stored backups reported','Create a protection plan in Backups.'),'<a class="text-link" href="#protection">Protection →</a>')}</div></div>`
  + panel('One continuous workflow','The modules share the same workspace and instance context.',`<div class="journey"><a href="#deploy">01 / Deploy<span>Choose a service template</span></a><a href="#infrastructure">02 / Operate<span>Inspect instance and readiness</span></a><a href="#monitoring">03 / Observe<span>Review health and alerts</span></a><a href="#protection">04 / Protect<span>Inspect backups and recovery</span></a></div>`);
}
function infrastructure() {
  const all=instancesOf(snapshot),items=filter==='attention'?filterInstances(all,'all',placement).filter(i=>NEEDS_ATTENTION.includes(instanceHealth(snapshot,i).level)):filterInstances(all,filter,placement),hosts=placementOptions(all);
  const hostFilter=`<label class="host-filter">Host<select id="instance-host"><option value="">All hosts</option>${placement&&!hosts.some(h=>h.key===placement)?'<option value="'+esc(placement)+'" selected>Selected host unavailable in latest inventory</option>':''}${hosts.map(h=>`<option value="${esc(h.key)}" ${h.key===placement?'selected':''}>${esc(h.label)}</option>`).join('')}</select></label>`;
  return heading(...pages.infrastructure, snapshot.capabilities?.native?'<button class="secondary" data-connect>＋ Connect Incus</button><button class="primary" data-create-instance>＋ Create instance</button>':'')+`<div class="toolbar"><div class="filters">${[['all','All instances'],['attention','Needs attention'],['running','Running'],['container','Containers'],['vm','Virtual machines']].map(([id,label])=>`<button class="filter ${id===filter?'active':''}" data-filter="${id}">${label}</button>`).join('')}</div>${hostFilter}<span class="muted tiny-label">${items.length} OF ${all.length} INSTANCES / ${esc(snapshot.fleet.status)}</span></div>`+panel('Instance inventory','Same instance. Deployment, health, protection and activity.',table(items),source(snapshot.fleet))+(snapshot.capabilities?.native?native.connectionsPanel()+native.operationsPanel():panel('Cluster connections','Control remains the source of truth for cluster registration.',(snapshot.fleet.data||[]).map(s=>`<div class="mini-row"><span class="instance-icon">${icon('server')}</span><div>${esc(s.name)}<small>${s.reachable?`${s.running} running / ${s.total} total`:'Connection unavailable'}</small></div><div class="push">${pill(s.reachable?'Connected':'Unavailable',s.reachable?'good':'bad')}</div></div>`).join('')||empty('No cluster connections reported','Use Open management to register your Incus server.')))+updatesPanel();
}
function deployPage() {
  const records=snapshot.deployments.data||[],categories=[...new Set(templates.map(t=>t.category))].sort(),items=templates.filter(t=>category==='all'||t.category===category);
  const history=records.length?`<div class="table-wrap"><table><thead><tr><th>SERVICE / INSTANCE</th><th>CREATION</th><th>READINESS</th><th>CHECKED</th><th></th></tr></thead><tbody>${records.slice(0,20).map(d=>`<tr><td>${esc(d.templateName)}<small>${esc(d.instanceName)}</small></td><td>${pill(d.status,d.status==='created'?'good':'')}</td><td>${d.status==='deleted'?pill('Deleted'):evidence(d)}</td><td>${esc(ago(d.verification?.checkedAt))}</td><td>${d.appUrl?link(d.appUrl,'Open app','text-link'):''}${deploymentRouteSuggestion(d,snapshot)?`<button class="secondary" data-publish-deployment="${esc(d.id)}">Publish through Gateway</button>`:''}${d.origin==='native'&&['created','deployed'].includes(d.status)?`<button class="secondary" data-verify="${esc(d.id)}">Recheck</button>${['created','deployed'].includes(d.status)?`<button class="secondary" data-delete-deployment="${esc(d.id)}">Delete</button>`:''}`:''}</td></tr>`).join('')}</tbody></table></div>`:empty('Your next service starts here','Choose a template below and open Deploy to configure its instance.');
  return heading(...pages.deploy,snapshot.capabilities?.native?'<span class="pill good">Native deployment</span>':appLink('deploy','Open deployment tools'))+deployIssue()+panel('Deployment progress','Creation and application readiness are separate milestones.',history,source(snapshot.deployments))+(snapshot.capabilities?.native?native.operationsPanel():'')+`<div class="toolbar"><div><h2>Service library</h2><p class="muted">${templates.length} service templates · ${snapshot.capabilities?.native?'Ready to configure and deploy':'Catalog snapshot'}</p></div><label class="muted">Category <select id="category" aria-label="Template category">${['all',...categories].map(c=>`<option value="${esc(c)}" ${category===c?'selected':''}>${esc(c==='all'?'All categories':c)}</option>`).join('')}</select></label>${snapshot.capabilities?.native?'<button class="secondary" data-import-template>Import template</button>':''}</div><div class="template-grid">${items.map(t=>`<article class="template"><div class="template-top"><span class="template-icon">${icon(categoryIcon(t.category))}</span>${t.origin==='custom'?pill('Custom'):''}${pill(t.type==='virtual-machine'?'VM':'Container')}</div><h3>${esc(t.name)}</h3><p>${esc(t.description)}</p><div class="resources">${esc(t.cpu)} vCPU · ${esc(t.memory)} RAM · ${esc(t.disk)} disk</div><button class="secondary" data-template="${esc(t.id)}">Review template →</button>${snapshot.capabilities?.native?`<button class="secondary" data-export-template="${esc(t.id)}">Export</button>${t.origin==='custom'?`<button class="secondary" data-remove-template="${esc(t.id)}">Remove</button>`:''}`:''}</article>`).join('')}</div>`;
}
function protection() {return protectionUI({snapshot,heading,panel,metric,bytes,stamp,pill,esc,empty,source,appLink})+(!readOnly&&snapshot.capabilities?.native?drills.render(snapshot.fleet.data||[]):'');}
function monitoring() {return monitor.render() + maintenance.render() + serviceStatus.render() + monitorInsights.render() + (pushVisible() ? pushUI.render() : '') + (readOnly ? '' : alertRules.render());}
// Deploy works but cannot reach Incus Control: its deployments show, new ones fail.
function deployIssue() {
  const issue = snapshot.deployments?.issue;
  if (issue === 'control-two-factor') return '<div class="callout">Deploy cannot sign in to Incus Control: the Control account it uses has two-factor sign-in turned on, which a service cannot answer. Existing deployments are shown, but new ones fail. Create a Control account for Deploy (operator role) without two-factor under Users, then set <code>DEPLOY_CONTROL_USERNAME</code> and <code>DEPLOY_CONTROL_PASSWORD</code> (or Deploy\'s own connection settings, if saved there).</div>';
  if (issue === 'control-unreachable') return '<div class="callout">Deploy cannot reach Incus Control, so new deployments fail. Existing deployments are shown. Check Deploy\'s Control connection and credentials.</div>';
  return '';
}
function administration() {
  const status={control:snapshot.fleet,deploy:snapshot.deployments,monitoring:snapshot.monitoring,backups:snapshot.backups};
  const displaysPanel=readOnly?'':wallDisplaysPanel()+serviceStatus.statusPagePanel()+weeklyReport.render()+apiTokens.render();
  const workspacePanel=readOnly?'':panel('Workspace','Shown in the sidebar, the browser tab and the wall display, for everyone who signs in.',`<form class="workspace-name-form" data-workspace-form><label>Lab name<input name="labName" maxlength="40" placeholder="For example: Home lab" value="${esc(labName())}" autocomplete="off"></label><button class="secondary">Save</button></form>`);
  return heading(...pages.administration,snapshot.capabilities?.native?'<button class="secondary" data-first-run-reopen>Getting started</button><button class="secondary" data-manage-users>Users</button><button class="secondary" data-connection-check>Connection check</button><button class="secondary" data-identity-audit>Identity audit</button>':'')+deployIssue()+workspacePanel+displaysPanel+(snapshot.capabilities?.native?releases.render()+native.connectionsPanel()+native.operationsPanel():'')+`<div class="integration-grid">${(snapshot.apps||[]).length?panel('Connected apps','The separate Anvilonix apps this workspace reads from, and how you sign in to each.',(snapshot.apps||[]).map(a=>{const st=status[a.id]?.status;const what=st==='connected'?'Answering':st==='partial'?'Partly answering':st==='unconfigured'?'Not set up in this Dashboard':'Not answering';return `<div class="mini-row app-row"><span class="instance-icon">${icon(a.id==='backups'?'archive':a.id==='monitoring'?'activity':a.id==='deploy'?'send':'grid')}</span><div class="app-copy"><strong>${esc(a.name.charAt(0).toUpperCase()+a.name.slice(1))}</strong><small>${esc(what)} · ${esc(a.url)}</small></div>${source(status[a.id])}${pill(a.sso?'Shared sign-in':'Separate login',a.sso?'good':'warn')}<span class="push">${appLink(a.id,'Open')}</span></div>`;}).join('')):''}</div>`+panel('Identity and permissions','Current behavior, with the target design made explicit.',`<dl class="fact-list"><div><dt>SIGNED IN AS</dt><dd>${esc(user.username)}</dd></div><div><dt>WORKSPACE ACCESS</dt><dd>Administrator only</dd></div><div><dt>AUTHENTICATION</dt><dd>Incus Control login</dd></div><div><dt>MANAGEMENT AUTHORIZATION</dt><dd>Control administrator identity for native actions</dd></div></dl><div class="panel-foot">Infrastructure and deployment actions use your Incus Control identity. Backups, Monitoring, Deploy and Hosts are separate apps that this workspace reads from and links to. Operations are recorded before they run; an interrupted one needs a check before you retry it.</div>`);
}
function searchView(query) {
  const matches=searchItems(snapshot,templates,query);
  return heading('Search workspace',`${matches.length} results for “${query}”`)+panel('Instances and service templates','Search instance names, connections, hosts and service templates in the loaded inventory.',matches.length?matches.map(({kind,item})=>kind==='instance'?`<div class="mini-row"><span class="instance-icon">${icon('box')}</span><div>${esc(item.name)}<small>${esc(item.serverName)} · ${esc(item.host||'Host not reported')} · ${esc(item.status)}</small></div><button class="secondary push" data-instance="${esc(item.serverId)}" data-name="${esc(item.name)}">Inspect →</button></div>`:`<div class="mini-row"><span class="instance-icon">${esc(item.icon)}</span><div>${esc(item.name)}<small>Template · ${esc(item.category)}</small></div><button class="secondary push" data-template="${esc(item.id)}">Review →</button></div>`).join(''):empty('No matching instances or templates','Try a service name, instance name or cluster name.'));
}
function render() {
  if (!snapshot) return;
  const current=page(),query=$('#search').value.trim();
  $('#breadcrumb').textContent=query?'SEARCH':current.toUpperCase();
  document.querySelectorAll('nav a[data-page]').forEach(a=>{a.hidden=readOnly&&!READ_ONLY_PAGES.includes(a.dataset.page);a.classList.toggle('active',a.dataset.page===current&&!query);if(a.dataset.page===current&&!query)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  $('#instance-count').textContent=snapshot.fleet.status==='connected'?instancesOf(snapshot).length:'—';
  $('#content').innerHTML=(current==='wall'?'':maintenance.banner())+(readOnly?'<div class="callout">Read-only view: your Control role cannot use Dashboard\'s management tools. You can see the fleet, alerts and monitoring that your Control account may read. Ask an administrator for changes.</div>':'')+(query?searchView(query):({assistant:()=>heading('Jarvis','Ask about your infrastructure. Jarvis reads live state; any change is a proposal you approve.')+assistant.render(),gitops:()=>heading(...pages.gitops)+gitops.render(),hosts:()=>heading(...pages.hosts)+hosts.render()+schedulesUI.render(),activity:()=>activityUI.render(),topology:()=>heading('Infrastructure topology','Read-only configuration evidence. Arrows point from prerequisite to consumer.')+topology.render(snapshot.fleet.data||[]),overview,infrastructure,deploy:deployPage,protection,monitoring,administration,gateway:()=>gateway.render(),wall:wallView}[current])());
  if(readOnly)document.querySelectorAll('#content a[href^="#"]').forEach(a=>{if(!READ_ONLY_PAGES.includes(a.getAttribute('href').slice(1)))a.hidden=true;});
  $('#checked').textContent=`LIVE SOURCES / LAST REFRESH ${stamp(snapshot.generatedAt)}`;
  bindContent();
  tabStatus();
  syncMobileNav();
  document.body.classList.toggle('wall-mode',current==='wall'&&!query);
  if(current!=='monitoring')pushUI.leave();
  if(current!=='activity')activityUI.leave();
  if(current!=='administration'){newDisplayLink=null;revokeArmed=null;serviceStatus.leave();apiTokens.leave();weeklyReport.leave();}
  if(current==='wall'&&!query)bindWall();else if(wakeLock){wakeLock.release().catch(()=>{});wakeLock=null;}
}
function bindContent() {
  document.querySelectorAll('[data-publish-deployment]').forEach(b=>b.onclick=()=>gateway.publish(b.dataset.publishDeployment));
  native.bind();
  if(!readOnly&&page()==='topology')topology.bind();
  if(!readOnly&&page()==='overview'){insights.bind();firstRun.bind();}
  if(!readOnly&&page()==='protection')drills.bind();
  if(!readOnly&&page()==='assistant')assistant.bind();
  if(!readOnly&&page()==='gitops')gitops.bind();
  if(!readOnly&&page()==='hosts'){hosts.bind();schedulesUI.bind($('#content'));}
  if(!readOnly&&page()==='administration'){bindWorkspaceForm();releases.bind();document.querySelector('[data-first-run-reopen]')?.addEventListener('click',()=>{firstRun.reopen();if(page()==='overview')render();else location.hash='#overview';});}
  document.querySelectorAll('[data-native-move]').forEach(b=>b.onclick=()=>native.instanceMove(selected.serverId,selected.name));
  document.querySelectorAll('[data-alert-ack]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api('/api/workspace/alerts/ack',{method:'POST',body:JSON.stringify({key:b.dataset.alertAck})});notify('Alert cleared. Control raises it again on its next check if the condition continues.');await refresh();}catch(e){notify(e.message, 'error');b.disabled=false;}});
  document.querySelector('[data-hosts-scan-all]')?.addEventListener('click',async e=>{e.target.disabled=true;e.target.textContent='Scanning hosts…';try{const r=await scanHosts(api);const failed=Object.values(r.results||{}).flatMap(m=>Object.values(m)).filter(x=>!x.ok).length;notify(failed?`Host scan finished; ${failed} host${failed===1?'':'s'} could not be scanned. See Host access.`:'Host scan finished.');await refresh();}catch(err){notify(err.message, 'error');e.target.disabled=false;e.target.textContent='Scan hosts';}});
  document.querySelector('[data-updates-rescan]')?.addEventListener('click',async e=>{e.target.disabled=true;e.target.textContent='Rescanning…';try{await api('/api/workspace/updates/rescan',{method:'POST',body:'{}',timeoutMs:190000});await refresh();}catch(err){notify(err.message, 'error');e.target.disabled=false;e.target.textContent='Rescan';}});
  gateway.bind();
  monitor.bind();
  monitorInsights.bind($('#content'));
  serviceStatus.bind($('#content'));
  maintenance.bind($('#content'));
  apiTokens.bind($('#content'));
  if(!readOnly&&page()==='administration')weeklyReport.bind($('#content'));
  charts.bind($('#content'));
  alertRules.bind();
  if(page()==='monitoring'&&pushVisible())pushUI.bind($('#content'));
  if(!readOnly&&page()==='activity')activityUI.bind($('#content'));
  document.querySelectorAll('[data-schedule-source]').forEach(b=>b.onclick=()=>native.scheduleForm(b.dataset.scheduleSource,b.dataset.scheduleName,b.hasAttribute('data-schedule-repair')));
  document.querySelectorAll('[data-recovery-source]').forEach(b=>b.onclick=()=>native.recoveryPoints(b.dataset.recoverySource,b.dataset.recoveryName));
  document.querySelector('[data-protection-backup]')?.addEventListener('click',()=>native.chooseBackup());
  document.querySelectorAll('[data-backup-server]').forEach(b=>b.onclick=()=>{const i=instancesOf(snapshot).find(i=>i.serverId===b.dataset.backupServer&&i.name===b.dataset.backupName);if(i)native.backup(i);});
  document.querySelectorAll('[data-verify]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api('/api/workspace/deployments/'+encodeURIComponent(b.dataset.verify)+'/verify',{method:'POST'});await refresh();}catch(e){notify(e.message, 'error');}finally{b.disabled=false;}});
  document.querySelectorAll('[data-instance]').forEach(b=>b.onclick=()=>openInstance(b.dataset.instance,b.dataset.name));
  document.querySelectorAll('[data-template]').forEach(b=>b.onclick=()=>openTemplate(b.dataset.template));
  document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{filter=b.dataset.filter;render();});
  document.querySelectorAll('[data-row-action]').forEach(b=>b.onclick=e=>{e.stopPropagation();const i=instancesOf(snapshot).find(x=>x.serverId===b.dataset.server&&x.name===b.dataset.name);if(!i)return;const t={...i},a=b.dataset.rowAction;if(a==='terminal')native.terminal(t);else if(a==='snapshots')native.snapshots(t);else native.power(t,a);});
  document.querySelectorAll('[data-sort]').forEach(b=>b.onclick=()=>{const k=b.dataset.sort;if(sortKey===k)sortDir=-sortDir;else{sortKey=k;sortDir=SORT_FIRST[k];}render();document.querySelector(`[data-sort="${k}"]`)?.focus();});
  document.querySelectorAll('[data-health-attention]').forEach(b=>b.onclick=()=>{filter='attention';if(page()==='infrastructure')render();else location.hash='#infrastructure';});
  if ($('#instance-host')) $('#instance-host').onchange=e=>{placement=e.target.value;render();};
  if ($('#category')) $('#category').onchange=e=>{category=e.target.value;render();};
}
function openInstance(serverId,name) {
  selected=instancesOf(snapshot).find(i=>i.serverId===serverId&&i.name===name); if (!selected) return;
  detailTab='overview';$('#instance-tabs').hidden=false;
  $('#instance-title').textContent=selected.name;$('#instance-subtitle').textContent=`${selected.serverName} / ${selected.type==='virtual-machine'?'Virtual machine':'Container'}`;
  renderInstance();$('#instance-dialog').showModal();
}
function guestUpdates(instance) {
  if(readOnly||!snapshot.updates)return '';
  const g=snapshot.updates.data?.guests?.[instance.serverId]?.[instance.name];
  const text=!g?'Not checked':g.pending>0?`${g.pending} pending`:g.available===false?'Check not available in this guest':g.pending===0?'Up to date':'Unknown';
  return `<div><dt>GUEST UPDATES</dt><dd>${esc(text)}${g?.checkedAt?`<small>checked ${esc(ago(g.checkedAt))}</small>`:''}${snapshot.capabilities?.native&&instance.status==='Running'?' <button class="secondary" data-check-updates>Check for updates</button>':''}</dd></div>`;
}
function renderInstance() {
  if (!selected) return;
  selected=instancesOf(snapshot).find(i=>i.serverId===selected.serverId&&i.name===selected.name)||selected;
  const instance=selected,d=deploymentFor(snapshot,instance),resources=backupCandidates(snapshot,instance),events=activities().filter(a=>String(a.resource||'')===instance.name&&(!a.serverId||a.serverId===instance.serverId));
  document.querySelectorAll('#instance-tabs button').forEach(b=>{b.classList.toggle('active',b.dataset.tab===detailTab);b.setAttribute('aria-pressed',String(b.dataset.tab===detailTab));});
  const facts=`<dl class="fact-list"><div><dt>SERVICE READINESS</dt><dd>${evidence(d)}</dd></div><div><dt>CLUSTER / SERVER</dt><dd>${esc(instance.serverName)}</dd></div><div><dt>TYPE</dt><dd>${instance.type==='virtual-machine'?'Virtual machine':'Container'}</dd></div>${guestUpdates(instance)}</dl>`;
  const h=instanceHealth(snapshot,instance),m=instanceMetrics(snapshot,instance),trend=history.get(instance),backup=(snapshot.backups?.data?.coverage||[]).find(c=>c.serverId===instance.serverId&&c.instance===instance.name);
  const tile=(label,value,detail='',extra='')=>`<div class="summary-tile"><span>${esc(label)}</span><strong>${value}</strong>${detail?`<small>${detail}</small>`:''}${extra}</div>`;
  const summary=`<section class="instance-summary"><div class="summary-health">${healthBadge(h,{reasons:true})}<ul>${h.reasons.map(r=>`<li class="reason-${r.level}">${esc(r.text)}</li>`).join('')}</ul></div><div class="summary-tiles">`
   +tile('CPU',m.cpuPercent===null?'—':`${esc(m.cpuPercent.toFixed(1))}%`,m.cpuPercent===null?esc(instance.status==='Running'?'Add Monitoring to measure':'Not running'):'',sparkline(trend.map(p=>p.cpu),{max:100}))
   +tile('Memory',m.memoryUsed===null?'—':esc(bytes(m.memoryUsed)),m.memoryLimit?`of ${esc(bytes(m.memoryLimit))}`:'',sparkline(trend.map(p=>p.mem),{max:m.memoryLimit||undefined}))
   +tile('Disk',m.diskUsed===null?'—':esc(bytes(m.diskUsed)),m.diskTotal?`of ${esc(bytes(m.diskTotal))}`:'')
   +tile('Address',m.ipv4?`<code>${esc(m.ipv4)}</code>`:'—',m.startedAt?`up ${esc(duration(Date.now()-Date.parse(m.startedAt)))}`:'')
   +tile('Last backup',backup?.latestBackup?.createdAt?esc(ago(backup.latestBackup.createdAt)):'—',snapshot.backups?.status==='connected'?(backup?.latestBackup?`${esc(backup.backupCount)} stored`:'None stored'):'Backups not added')
   +`</div>${trend.length>1?'<p class="muted tiny-label">TRENDS SINCE THIS PAGE OPENED</p>':''}</section>`;
  const workload=workloadFor(snapshot,instance);
  const sections={
    overview: maintenance.forInstance(instance.serverId,instance.name)+summary+(workload?monitorInsights.forInstance(workload.id)+charts.block('workload',workload.id):'')+facts+`<div class="summary-actions"><button class="secondary" data-native-readings>Live resource readings</button><a class="secondary" href="#monitoring">Trends and alerts</a></div>`+`<p class="instance-overview-note">${d?`Deployed from ${esc(d.templateName)}.`:'Managed directly in Incus; no Deploy record is linked.'} Power and console controls are below. Expand a section for settings, diagnostics or recovery.</p>`,
    deployment: d?panel(d.templateName,'Deployment evidence from Deploy.',`${evidence(d)}<dl class="fact-list"><div><dt>CREATION</dt><dd>${esc(d.status)}</dd></div><div><dt>DEPLOYED</dt><dd>${esc(stamp(d.deployedAt))}</dd></div><div><dt>READINESS CHECKED</dt><dd>${esc(stamp(d.verification?.checkedAt))}</dd></div><div><dt>DEPLOYED BY</dt><dd>${esc(d.username)}</dd></div></dl><p>${esc(d.verification?.message || 'Readiness has not been reported.')}</p>${deploymentRouteSuggestion(d,snapshot)?`<button class="secondary" id="publish-instance-deployment">Publish through Gateway</button>`:''}${d.origin==='native'&&['created','deployed'].includes(d.status)?`<button class="secondary" id="native-recheck">Recheck readiness</button>`:appLink('deploy','Recheck in Deploy')}`):empty('No deployment record linked','Instances created outside Deploy still appear in the unified inventory.'),
    protection: resources.length?panel('Stored backup copies','Matched to this Incus connection by endpoint and certificate fingerprint.',resources.map(r=>`<div class="mini-row"><div>${esc(r.instance)}<small>${esc(r.sourceName)}</small><small>Latest stored copy ${esc(stamp(r.latestBackup?.createdAt))}</small></div><div class="push">${esc(r.backupCount)} recorded copies</div>${snapshot.backups.data?.historyAvailable?`<button class="secondary" data-instance-recovery="${esc(r.sourceId)}">Recovery points</button>`:''}</div>`).join('')+`<div class="panel-foot">Restore verification is not reported. Review schedules and run outcomes under Protection.</div>`):empty('No stored copy confirmed','No recovery point is linked to this Incus connection. Review source mapping and schedules under Protection.'),
    activity: panel('Related activity','Events matched by instance name; events without a server ID require confirmation.',activityList(events,20)),
  };
  $('#instance-body').innerHTML=sections[detailTab];
  charts.bind($('#instance-body'));
  monitorInsights.bind($('#instance-body'));
  const actionRoot=$('#instance-actions'),actionKey=JSON.stringify([instance.serverId,instance.name]),expanded=actionRoot.dataset.instanceKey===actionKey?[...actionRoot.querySelectorAll('details[open]')].map(d=>d.dataset.actionGroup):[];
  actionRoot.innerHTML=renderInstanceActions(instance,{native:!!snapshot.capabilities?.native,expanded,advanced:appLink('backups','Open Backups'),launch:d?.appUrl?link(d.appUrl,'Open app','primary'):'',canMove:canMoveInstance(instance,snapshot),canManagePorts:canManagePorts(instance,snapshot)});actionRoot.dataset.instanceKey=actionKey;
  $('[data-native-snapshots]')?.addEventListener('click',()=>native.snapshots(instance));
  $('[data-native-publish]')?.addEventListener('click',()=>native.publishImage(instance));
  $('[data-check-updates]')?.addEventListener('click',async e=>{if(!confirm(`Check ${instance.name} for package updates? This runs a read-only package-manager query inside the guest.`))return;e.target.disabled=true;e.target.textContent='Checking…';try{await api(`/api/workspace/servers/${encodeURIComponent(instance.serverId)}/instances/${encodeURIComponent(instance.name)}/check-updates`,{method:'POST',body:'{}',timeoutMs:130000});await refresh();}catch(err){notify(err.message, 'error');e.target.disabled=false;e.target.textContent='Check for updates';}});
  $('#publish-instance-deployment')?.addEventListener('click',()=>{$('#instance-dialog').close();gateway.publish(d.id);});
  $('#native-recheck')?.addEventListener('click',async e=>{e.target.disabled=true;try{await api('/api/workspace/deployments/'+encodeURIComponent(d.id)+'/verify',{method:'POST'});await refresh();}catch(error){notify(error.message, 'error');}finally{e.target.disabled=false;}});
  document.querySelectorAll('[data-instance-recovery]').forEach(b=>b.onclick=()=>native.recoveryPoints(b.dataset.instanceRecovery,instance.name));
  const target={...instance};
  document.querySelector('[data-native-delete]')?.addEventListener('click',()=>native.deleteInstance(target));
  document.querySelector('[data-native-graphical]')?.addEventListener('click',()=>native.graphical(target));
  document.querySelector('[data-native-terminal]')?.addEventListener('click',()=>native.terminal(target));
  document.querySelector('[data-native-boot]')?.addEventListener('click',()=>native.bootLog(target));
  document.querySelector('[data-native-startup]')?.addEventListener('click',()=>native.startupSettings(target));
  document.querySelector('[data-native-readings]')?.addEventListener('click',()=>native.readings(target));
  document.querySelector('[data-native-details]')?.addEventListener('click',()=>native.details(target));
  document.querySelector('[data-native-backup]')?.addEventListener('click',()=>native.backup(target));
  document.querySelector('[data-native-network-interfaces]')?.addEventListener('click',()=>native.networkInterfaces(target));
  document.querySelector('[data-native-resource-profiles]')?.addEventListener('click',()=>native.resourceProfiles(target));
  document.querySelector('[data-native-root-disk]')?.addEventListener('click',()=>native.rootDisk(target));
  document.querySelector('[data-native-resources]')?.addEventListener('click',()=>native.resources(target));
  document.querySelector('[data-native-guest-network]')?.addEventListener('click',()=>native.guestNetwork(target));
  document.querySelector('[data-native-guest-storage]')?.addEventListener('click',()=>native.guestStorage(target));
  document.querySelector('[data-native-guest-shutdown]')?.addEventListener('click',()=>native.guestShutdown(target));
  document.querySelector('[data-native-ports]')?.addEventListener('click',()=>native.proxyPorts(target.serverId,target.name));
  document.querySelectorAll('[data-power]').forEach(b=>b.onclick=()=>native.power(target,b.dataset.power));
}
function openTemplate(id) {
  if(snapshot.capabilities?.native){native.deploy(id);return;}
  const t=templates.find(t=>t.id===id);if(!t)return;selected=null;
  $('#instance-tabs').hidden=true;$('#instance-title').textContent=t.name;$('#instance-subtitle').textContent='Built-in service template / Preview catalog';
  $('#instance-body').innerHTML=panel('Deployment specification','Resource defaults from the existing Deploy template.',`<p>${esc(t.description)}</p><dl class="fact-list"><div><dt>INSTANCE TYPE</dt><dd>${esc(t.type)}</dd></div><div><dt>CPU</dt><dd>${esc(t.cpu)} vCPU</dd></div><div><dt>MEMORY</dt><dd>${esc(t.memory)}</dd></div><div><dt>DISK</dt><dd>${esc(t.disk)}</dd></div><div><dt>IMAGE</dt><dd>${esc(t.image)}</dd></div><div><dt>APPLICATION ACCESS</dt><dd>${t.hasWeb?'Web interface':'CLI / network service'}</dd></div></dl>`)+panel('Deployment journey','Target workflow.',`<p>Choose the cluster, review configuration, create the instance, and follow installation and readiness in this workspace.</p><div class="panel-foot">For now, select this template in Deploy to review cloud-init and submit. This preview cannot create instances.</div>`);
  $('#instance-actions').innerHTML=appLink('deploy','Configure in Deploy','primary');$('#instance-dialog').showModal();
}
function api(path,options={}) { return requestJSON(path,{...(path.startsWith('/api/auth/')?{timeoutMs:15000}:path==='/api/dashboard'?{timeoutMs:60000}:{}),...options}); }
function signin(message='') { document.title=BASE_TITLE;const tl=$('#brand-tagline');if(tl)tl.textContent='YOUR LAB, CONNECTED.';document.getElementById('favicon')?.setAttribute('href','/workspace/favicon.svg');topology.reset();releases.reset();insights.reset();drills.reset();assistant.reset();gitops.reset();hosts.reset();native.close();document.querySelectorAll('dialog[open]').forEach(d=>d.close());clearInterval(timer);$('#shell').hidden=true;$('#signin').hidden=false;$('#login-error').textContent=message;showSetupIfRequired(); }
// A new install has no Control users; offer the token-protected first-administrator form instead of sign-in.
async function showSetupIfRequired() { try{const {required}=await api('/api/auth/setup');$('#setup-form').hidden=!required;$('#signin-form').hidden=required;}catch{$('#setup-form').hidden=true;$('#signin-form').hidden=false;} }
async function refresh() {
  if(busy)return;busy=true;$('#refresh').disabled=true;
  try { snapshot=await api('/api/dashboard');readOnly=!!snapshot.readOnly;whatsNew();if(!displayMode)await maintenance.load();if(snapshot.monitoring&&snapshot.monitoring.status!=='unconfigured')await Promise.all([monitorInsights.load(),serviceStatus.load()]);history.record(snapshot,instancesOf(snapshot));if(snapshot.capabilities?.native){await alertRules.load();try{const catalog=await native.load();if(catalog)templates=catalog;}catch{snapshot.capabilities.native=false;notify('Native tools unavailable. Previously loaded data may be stale.');}}render();if(selected&&$('#instance-dialog').open)renderInstance();if(!readOnly)alertRules.load().catch(()=>{});monitor.refresh();if(snapshot.operations?.some(j=>['queued','running'].includes(j.status)))native.watch(); }
  catch(error) { if(error.status===401||error.status===403)signin(error.message);else{notify(snapshot?'Refresh failed. Previously loaded values may be stale; check Dashboard connectivity.':'Live data could not be loaded. Check connectivity and retry.');if(!snapshot){$('#content').innerHTML='<section class="panel"><h2>Live data unavailable</h2><p class="muted">Dashboard could not finish reading its sources. Retry to load current data.</p><button class="primary" data-retry-live>Retry live data</button></section>';$('#content').querySelector('[data-retry-live]').onclick=refresh;$('#checked').textContent='Live data unavailable';}} }
  finally { busy=false;$('#refresh').disabled=false; }
}
async function enter(identity) { const q=new URLSearchParams(location.search);if(q.has('app')&&q.has('state')){location.assign('/sso/authorize?'+q);return;} user=identity;displayMode=!!identity.display;document.body.classList.toggle('display-mode',displayMode);if(displayMode&&location.hash!=='#wall')window.history.replaceState(null,'',location.pathname+location.search+'#wall');$('#shell').hidden=false;$('#signin').hidden=true;$('#identity').innerHTML=`${esc(identity.username)}<small title="Signed in with Incus Control">${esc(identity.role)}</small>`;await refresh();clearInterval(timer);timer=setInterval(()=>{if(!document.hidden)refresh();},30000); }
// Two-factor: when Control asks for a code, the form shows the code field (or a recovery
// code field) and sends username, password and code together.
let useRecovery=false;
function showSecondFactor(on){$('#signin-2fa').hidden=!on;$('#signin-code').hidden=useRecovery;$('#signin-recovery').hidden=!useRecovery;$('#signin-use-recovery').textContent=useRecovery?'Use a code from your app instead':'Use a recovery code instead';}
$('#signin-use-recovery').onclick=e=>{e.preventDefault();useRecovery=!useRecovery;showSecondFactor(true);$(useRecovery?'#signin-recovery input':'#signin-code input').focus();};
$('#signin-form').onsubmit=async e=>{e.preventDefault();const formEl=e.currentTarget,button=formEl.querySelector('button.primary');button.disabled=true;const form=new FormData(formEl),asking=!$('#signin-2fa').hidden;
  const body={username:form.get('username'),password:form.get('password'),remember:form.get('remember')==='on',...(asking&&!useRecovery&&form.get('code')?{code:String(form.get('code')).replace(/\s/g,'')}:{}),...(asking&&useRecovery&&form.get('recoveryCode')?{recoveryCode:String(form.get('recoveryCode')).trim()}:{})};
  try{const identity=await api('/api/auth/login',{method:'POST',body:JSON.stringify(body)});formEl.reset();useRecovery=false;showSecondFactor(false);$('#login-error').textContent='';await enter(identity);
    if(Number.isInteger(identity.recoveryCodesLeft))notify(identity.recoveryCodesLeft<=3?`Recovery code used. ${identity.recoveryCodesLeft} left: create new ones under Two-factor sign-in.`:`Recovery code used. ${identity.recoveryCodesLeft} left.`,identity.recoveryCodesLeft<=3?'warn':undefined);}
  catch(error){if(error.twoFactorRequired){const first=$('#signin-2fa').hidden;showSecondFactor(true);formEl.querySelector('[name="code"]').value='';formEl.querySelector('[name="recoveryCode"]').value='';$(useRecovery?'#signin-recovery input':'#signin-code input').focus();$('#login-error').textContent=first?'':error.message;}else $('#login-error').textContent=error.message;}
  finally{button.disabled=false;}};
$('#setup-form').onsubmit=async e=>{e.preventDefault();const formEl=e.currentTarget,button=formEl.querySelector('button'),form=new FormData(formEl);if(form.get('password')!==form.get('confirm')){$('#setup-error').textContent='Passwords do not match.';return;}button.disabled=true;$('#setup-error').textContent='';try{const credentials={username:form.get('username'),password:form.get('password')};await api('/api/auth/setup',{method:'POST',body:JSON.stringify({token:String(form.get('token')).trim(),...credentials})});formEl.reset();formEl.hidden=true;$('#signin-form').hidden=false;await enter(await api('/api/auth/login',{method:'POST',body:JSON.stringify(credentials)}));}catch(error){$('#setup-error').textContent=error.message;}finally{button.disabled=false;}};
$('#signout').onclick=async()=>{topology.reset();releases.reset();insights.reset();drills.reset();assistant.reset();gitops.reset();hosts.reset();native.close();try{await api('/api/auth/logout',{method:'POST'});$('#instance-dialog').close();signin();}catch{notify('Sign-out failed. Try again.');}};
$('#header-signout').onclick=$('#signout').onclick;
$('#change-password').onclick=()=>native.changePassword();
$('#two-factor').onclick=()=>native.twoFactor();
// Installable app: the service worker (offline page only, nothing else cached) on secure
// connections, and an Install button when the browser offers installation (Chrome, Edge,
// Android). On iPhone and iPad it is Share → Add to Home Screen.
let installPrompt=null;
if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('/workspace/sw.js',{scope:'/workspace/'}).catch(()=>{});
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;$('#install-app').hidden=false;});
window.addEventListener('appinstalled',()=>{installPrompt=null;$('#install-app').hidden=true;notify('Anvilonix is installed. Open it from your home screen or app list.');});
$('#install-app').onclick=async()=>{if(!installPrompt)return;installPrompt.prompt();await installPrompt.userChoice.catch(()=>{});installPrompt=null;$('#install-app').hidden=true;};
$('#refresh').onclick=()=>{$('#notice').hidden=true;refresh();};
$('#search').oninput=render;
window.addEventListener('hashchange',()=>{$('#search').value='';render();window.scrollTo(0,0);});
$('#close-instance').onclick=()=>$('#instance-dialog').close();
$('#instance-dialog').addEventListener('close',()=>{selected=null;});
document.querySelectorAll('#instance-tabs button').forEach(b=>b.onclick=()=>{detailTab=b.dataset.tab;renderInstance();});
document.addEventListener('keydown',e=>{if(e.key==='/'&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)&&!$('#instance-dialog').open){e.preventDefault();$('#search').focus();}});
// Optional templates must never block session discovery or sign-in.
requestJSON('/workspace/catalog.json',{timeoutMs:8000}).then(catalog=>{if(Array.isArray(catalog)&&!templates.length){templates=catalog;if(snapshot)render();}}).catch(()=>{});
fillIcons();
// Theme: dark (default), light or system; theme.js already applied the saved one.
const THEMES={dark:['moon','Dark'],light:['sun','Light'],system:['monitor','System']};
function applyTheme(t){if(!THEMES[t])t='dark';document.documentElement.setAttribute('data-theme',t);try{localStorage.setItem('anvilonix.theme',t);}catch{}const b=$('#theme-toggle'),next=Object.keys(THEMES)[(Object.keys(THEMES).indexOf(t)+1)%3];b.innerHTML=icon(THEMES[t][0]);b.title=`Theme: ${THEMES[t][1]}. Switch to ${THEMES[next][1]}`;b.setAttribute('aria-label',b.title);b.dataset.next=next;}
applyTheme(document.documentElement.getAttribute('data-theme'));
$('#theme-toggle').onclick=e=>applyTheme(e.currentTarget.dataset.next);
// Command palette.
const nodeText=a=>[...a.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim();
function paletteCommands(){
  if(!snapshot||$('#shell').hidden)return [];
  const manage=!readOnly&&snapshot.capabilities?.native,out=[];
  for(const a of document.querySelectorAll('nav a[data-page]'))if(!a.hidden)out.push({group:'Pages',label:nodeText(a),icon:a.querySelector('[data-icon]')?.dataset.icon,suggested:true,run:()=>{$('#search').value='';location.hash='#'+a.dataset.page;render();}});
  if(manage){
    out.push({group:'Actions',label:'Create instance',icon:'plus',suggested:true,keywords:'new container vm launch',run:()=>native.createInstance()});
    out.push({group:'Actions',label:'Connect Incus',icon:'server',keywords:'add connection register server cluster',run:()=>native.connect()});
    out.push({group:'Actions',label:'Deploy a service',icon:'send',keywords:'template install app',run:()=>{location.hash='#deploy';}});
  }
  for(const i of instancesOf(snapshot)){
    const hint=`${i.serverName} · ${i.status||'Unknown'}${i.ipv4?' · '+i.ipv4:''}`,kw=`${i.host||''} ${i.ipv4||''} ${i.type}`;
    out.push({group:'Instances',label:i.name,hint,icon:i.type==='virtual-machine'?'monitor':'box',keywords:kw,run:()=>openInstance(i.serverId,i.name)});
    if(!manage)continue;
    const running=i.status==='Running',act=(label,ic,run)=>out.push({group:'Actions',label,hint:i.serverName,icon:ic,keywords:kw,run});
    if(running){act(`Terminal: ${i.name}`,'terminal',()=>native.terminal({...i}));act(`Restart ${i.name}`,'refresh',()=>native.power({...i},'restart'));act(`Stop ${i.name}`,'stop',()=>native.power({...i},'stop'));}
    else if(i.status==='Stopped')act(`Start ${i.name}`,'play',()=>native.power({...i},'start'));
    act(`Snapshots: ${i.name}`,'camera',()=>native.snapshots({...i}));
    act(`Create image from ${i.name}`,'layers',()=>native.publishImage({...i}));
  }
  if(manage)for(const t of templates)out.push({group:'Templates',label:`Deploy ${t.name}`,hint:t.category,icon:categoryIcon(t.category),keywords:`${t.id} ${t.category||''}`,run:()=>native.deploy(t.id)});
  out.push({group:'Workspace',label:'Wall display',icon:'monitor',keywords:'tv kiosk full screen status board',run:()=>{location.hash='#wall';}});
  out.push({group:'Workspace',label:'Keyboard shortcuts',icon:'keyboard',keywords:'help keys hotkeys',run:()=>showShortcuts()});
  out.push({group:'Workspace',label:'Refresh',icon:'refresh',keywords:'reload update',run:()=>refresh()});
  for(const [t,[ic,label]] of Object.entries(THEMES))out.push({group:'Workspace',label:`Theme: ${label}`,icon:ic,keywords:'appearance colour color mode dark light',run:()=>applyTheme(t)});
  if(manage)out.push({group:'Workspace',label:'Getting started',icon:'check',keywords:'setup checklist first run',run:()=>{firstRun.reopen();location.hash='#overview';render();}});
  if(!readOnly)out.push({group:'Workspace',label:'Change password',icon:'lock',run:()=>native.changePassword()});
  out.push({group:'Workspace',label:'Two-factor sign-in',icon:'shield',keywords:'2fa totp authenticator mfa security',run:()=>native.twoFactor()});
  out.push({group:'Workspace',label:'Sign out',icon:'logout',keywords:'log out logout',run:()=>$('#signout').click()});
  return out;
}
const palette=createCommandPalette({getCommands:paletteCommands});
// Phones: a bottom bar with the main pages, and a "More" sheet with every page.
const MOBILE_PRIMARY=['overview','infrastructure','topology','monitoring'];
const MOBILE_LABEL={infrastructure:'Infra'};
const navLink=p=>document.querySelector(`nav[aria-label="Workspace modules"] a[data-page="${p}"]`);
const navIcon=a=>a?.querySelector('[data-icon]')?.dataset.icon||'grid';
function buildMobileNav(){
  const bar=document.createElement('nav');bar.id='mobile-tabs';bar.setAttribute('aria-label','Main pages');
  bar.innerHTML=MOBILE_PRIMARY.map(p=>`<a href="#${p}" data-mobile-page="${p}">${icon(navIcon(navLink(p)))}<span>${esc(MOBILE_LABEL[p]||nodeText(navLink(p)))}</span></a>`).join('')+`<button type="button" data-mobile-more aria-haspopup="dialog">${icon('menu')}<span>More</span></button>`;
  document.querySelector('.main-shell').append(bar);
  const sheet=document.createElement('dialog');sheet.id='mobile-more';sheet.setAttribute('aria-label','All pages');document.body.append(sheet);
  sheet.addEventListener('click',e=>{if(e.target===sheet||e.target.closest('a[href^="#"]')||e.target.closest('[data-close]'))sheet.close();});
  bar.querySelector('[data-mobile-more]').onclick=()=>{
    const links=[...document.querySelectorAll('nav[aria-label="Workspace modules"] a[data-page]')].filter(a=>!a.hidden);
    sheet.innerHTML=`<div class="sheet-head"><strong>All pages</strong><button class="icon-button" data-close aria-label="Close">×</button></div><div class="sheet-grid">${links.map(a=>`<a href="#${a.dataset.page}" class="${a.dataset.page===page()?'active':''}">${icon(navIcon(a))}<span>${esc(nodeText(a))}</span></a>`).join('')}</div><div class="sheet-tools"><button type="button" class="secondary" data-sheet-palette>${icon('command')}Command palette</button><button type="button" class="secondary" data-sheet-theme>${icon('sun')}Theme</button></div>`;
    sheet.querySelector('[data-sheet-palette]').onclick=()=>{sheet.close();palette.open();};
    sheet.querySelector('[data-sheet-theme]').onclick=()=>$('#theme-toggle').click();
    sheet.showModal();
  };
}
function syncMobileNav(){const current=page();document.querySelectorAll('#mobile-tabs [data-mobile-page]').forEach(a=>{a.hidden=navLink(a.dataset.mobilePage)?.hidden||false;a.classList.toggle('active',a.dataset.mobilePage===current);if(a.dataset.mobilePage===current)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});}
buildMobileNav();
// Keyboard shortcuts overview ("?").
const SHORTCUTS=[['Ctrl K','Open the command palette (⌘K on a Mac)'],['/','Search instances and templates'],['?','Show these shortcuts'],['↑ ↓','Move through palette results'],['Enter','Run the selected palette result'],['Esc','Close a dialog, the palette or this list']];
function showShortcuts(){let d=document.getElementById('shortcuts-dialog');if(!d){d=document.createElement('dialog');d.id='shortcuts-dialog';d.setAttribute('aria-labelledby','shortcuts-title');document.body.append(d);d.addEventListener('click',e=>{if(e.target===d)d.close();});}
  d.innerHTML=`<div class="shortcuts-head">${icon('keyboard')}<h2 id="shortcuts-title">Keyboard shortcuts</h2><button class="icon-button" aria-label="Close" data-close>×</button></div><dl>${SHORTCUTS.map(([k,v])=>`<div><dt>${k.split(' ').map(x=>`<kbd>${esc(x)}</kbd>`).join('')}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;d.querySelector('[data-close]').onclick=()=>d.close();if(!d.open)d.showModal();}
document.addEventListener('keydown',e=>{if(displayMode)return;if(e.key==='?'&&!e.ctrlKey&&!e.metaKey&&!$('#shell').hidden&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)&&!document.activeElement?.isContentEditable&&!document.querySelector('dialog[open]')){e.preventDefault();showShortcuts();}});
$('#palette-open').onclick=()=>palette.open();
if(/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent))$('#palette-key').textContent='⌘K';
document.addEventListener('keydown',e=>{if(displayMode)return;if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==='k'&&!$('#shell').hidden){e.preventDefault();palette.toggle();}});
watchTimes();
window.dispatchEvent(new Event('anvilonix-workspace-started'));
// A wall display link (#display=<key>): exchange the key for a display session, then drop
// the key from the address bar.
async function start(){
  const link=/^#display=([A-Za-z0-9_-]{20,100})$/.exec(location.hash);
  if(link){window.history.replaceState(null,'',location.pathname+location.search+'#wall');try{await api('/api/display/session',{method:'POST',body:JSON.stringify({key:link[1]})});}catch(error){signin(error.message);return;}}
  try { await enter(await api('/api/auth/me')); } catch(error) { signin(error.timeout?error.message:''); }
}
await start();
