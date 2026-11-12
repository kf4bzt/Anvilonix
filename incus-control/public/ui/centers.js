import { openConnectionDoctor } from './connectionDoctor.js';
import { appState } from './state.js';
import { $, alertDialog, api, confirmDialog, escapeHtml, fmtBytes, fmtDate } from './core.js';
import { eventsLog, toast } from './feedback.js';
import { loadRecommendationStates, loadServers, switchDashboardServer } from './dashboard.js';
import { setCategoryFilter, showWorkloadCenter } from './instances.js';
import { dashboardPoller, refreshForServerChange } from './widgets.js';
import { deleteResource, editResource, newResource, openNetworkEditor, openPoolEditor, openProfileEditor, typeForTab } from './resources.js';
import { applySourceMode } from './workloadPorts.js';
import { loadGlobalRecoveryCenter, openGlobalRecoveryCenter, renderGlobalRecoveryRows } from './recovery.js';
import { showDashboard } from './nav.js';
import { showCluster } from './cluster.js';
import { centerMetric, cephHealthCardHtml, openCenter, setCenterTab, showFleet, showJarvisView } from './fleet.js';
import { applyTemplate, populateCreateOptions } from './create.js';

export function renderCenterActivity() {
  if (appState.activeCenter === 'topology') { import('./maintenanceHistory.js').then(module => module.loadMaintenanceHistory()).catch(() => { if (appState.activeCenter === 'topology') $('#center-activity').textContent = 'Maintenance history could not be loaded.'; }); return; }
  const rows = eventsLog.slice(0,8).map((e) => `<article class="center-card"><strong>${escapeHtml(e.text)}</strong><p>${new Date(e.ts).toLocaleString()}</p></article>`).join('');
  $('#center-activity').innerHTML = `<div class="center-grid">${rows || '<div class="center-empty center-wide">No recent activity in this session.</div>'}</div>`;
}
export async function loadResourceCenter(kind) {
  appState.resourcesData = await api('GET', `/api/servers/${appState.currentServer}/resources`);
  const list = kind === 'networks' ? appState.resourcesData.networks : kind === 'storage' ? appState.resourcesData.pools : appState.resourcesData.profiles;
  if (kind === 'networks') {
    const managed = list.filter((n) => n.managed).length;
    $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Networks',list.length,'Available network definitions')}${centerMetric('Managed',managed,'Editable through Incus')}${centerMetric('Unmanaged',list.length-managed,'Host-provided connectivity')}<article class="center-card center-wide"><h3>Connectivity overview</h3><p>${list.length ? 'Network definitions are available and ready for workload attachment.' : 'No networks were returned by this environment.'}</p></article></div>`;
    $('#center-health-label').textContent = list.length ? 'Healthy' : 'Attention'; $('#center-health-score').textContent = list.length ? 'Good' : 'Review';
    $('#center-recommendation-title').textContent = list.length ? 'Connectivity is available' : 'No networks detected'; $('#center-recommendation-text').textContent = list.length ? `${managed} of ${list.length} networks are managed and can be configured here.` : 'Create or expose a network before launching connected workloads.';
    $('#center-health').innerHTML = `<div class="center-grid">${centerMetric('Managed coverage',`${list.length ? Math.round(managed/list.length*100) : 0}%`,'Managed networks can be inspected and edited')}${centerMetric('Network types',new Set(list.map(n=>n.type)).size,'Distinct connectivity models')}</div>`;
    $('#center-resources').innerHTML = resourceTable(kind,list);
  } else if (kind === 'storage') {
    const total = list.reduce((a,p)=>a+(Number(p.total)||0),0), used=list.reduce((a,p)=>a+(Number(p.used)||0),0), pct=total?Math.round(used/total*100):0;
    let cephHtml = '';
    try { cephHtml = cephHealthCardHtml(await api('GET', `/api/servers/${appState.currentServer}/ceph/health`)); } catch { /* no Ceph panel this refresh */ }
    $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Storage pools',list.length,'Available to workloads')}${centerMetric('Utilization',`${pct}%`,total?`${fmtBytes(used)} of ${fmtBytes(total)}`:'Capacity not reported')}${centerMetric('Free capacity',total?fmtBytes(Math.max(0,total-used)):'—','Across reported pools')}<article class="center-card center-wide"><h3>Capacity outlook</h3><p>${pct >= 85 ? 'Storage utilization is approaching a critical threshold. Plan expansion or cleanup soon.' : pct >= 70 ? 'Capacity is healthy, but growth should be watched.' : 'Storage capacity is within a comfortable operating range.'}</p></article>${cephHtml}</div>`;
    $('#center-health-label').textContent = pct>=85?'At risk':pct>=70?'Watch':'Healthy'; $('#center-health-score').textContent = total?`${100-pct}% free`:'Unknown';
    $('#center-recommendation-title').textContent = pct>=85?'Plan storage expansion':pct>=70?'Monitor capacity growth':'No immediate storage action'; $('#center-recommendation-text').textContent = pct>=85?'Reduce usage or expand the affected pool before it reaches full capacity.':pct>=70?'Review growth regularly and identify volumes that can be cleaned up.':'Current reported utilization does not require intervention.';
    $('#center-health').innerHTML = `<div class="center-grid">${list.map(p=>centerMetric(p.name, p.total?`${Math.round((p.used||0)/p.total*100)}% used`:'Usage unknown',p.driver||'storage pool')).join('') || '<div class="center-empty center-wide">No storage pools found.</div>'}</div>`;
    $('#center-resources').innerHTML = resourceTable(kind,list);
  } else {
    const assigned=list.reduce((a,p)=>a+(Number(p.usedBy)||0),0);
    $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Profiles',list.length,'Reusable workload blueprints')}${centerMetric('Assignments',assigned,'Instances using profiles')}${centerMetric('Unused',list.filter(p=>!p.usedBy).length,'Candidates for review')}<article class="center-card center-wide"><h3>Blueprint clarity</h3><p>Profiles centralize repeatable configuration so new workloads can start from a known, consistent baseline.</p></article></div>`;
    $('#center-health-label').textContent = 'Healthy'; $('#center-health-score').textContent = `${list.length} ready`;
    $('#center-recommendation-title').textContent = list.some(p=>!p.usedBy)?'Review unused profiles':'Profile assignments look intentional'; $('#center-recommendation-text').textContent = list.some(p=>!p.usedBy)?'Unused profiles may be old experiments or future templates. Review before removing them.':'Every profile currently has at least one assignment.';
    $('#center-health').innerHTML = `<div class="center-grid">${centerMetric('Assignment coverage',list.length?`${Math.round(list.filter(p=>p.usedBy).length/list.length*100)}%`:'—','Profiles currently used by workloads')}${centerMetric('Average assignments',list.length?(assigned/list.length).toFixed(1):'0','Instances per profile')}</div>`;
    $('#center-resources').innerHTML = resourceTable(kind,list);
  }
  const resourceLabel = kind === 'storage' ? 'pool' : kind === 'networks' ? 'network' : 'profile';
  $('#center-actions').innerHTML = `<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="primary admin-only" type="button" id="center-create-resource" data-resource-kind="${kind}">Create ${resourceLabel}</button><button class="ghost" type="button" id="center-refresh-resource" data-resource-kind="${kind}">Refresh workspace</button></div><p>Creation and editing remain focused dialogs so the operational workspace stays visible.</p></div>`;
}
export async function loadForwardsCenter() {
  appState.resourcesData = await api('GET', `/api/servers/${appState.currentServer}/resources`);
  const networks = appState.resourcesData.networks || [];
  let totalForwards = 0;
  const networkForwards = {};
  for (const net of networks) {
    if (!net.managed) continue;
    try {
      const forwards = await api('GET', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(net.name)}/forwards`);
      networkForwards[net.name] = forwards;
      totalForwards += forwards.length;
    } catch { networkForwards[net.name] = []; }
  }
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Networks with forwards',Object.keys(networkForwards).filter(k=>networkForwards[k].length).length,'Managed networks that have port forwards')}${centerMetric('Total forwards',totalForwards,'Port forwarding rules across all networks')}${centerMetric('Managed networks',networks.filter(n=>n.managed).length,'Networks that support forwards')}<article class="center-card center-wide"><h3>Network forwards overview</h3><p>${totalForwards ? 'Port forwards publish external ports to internal backends.' : 'No port forwards configured. Create forwards to expose services externally.'}</p></article></div>`;
  $('#center-health-label').textContent = totalForwards ? 'Active' : 'Empty'; $('#center-health-score').textContent = totalForwards ? `${totalForwards} rules` : 'No forwards';
  $('#center-recommendation-title').textContent = totalForwards ? 'Forwards are configured' : 'No forwards yet'; $('#center-recommendation-text').textContent = totalForwards ? `Review forward rules periodically to ensure they match current service topology.` : 'Create a forward on a managed network to publish a port to a backend.';
  $('#center-health').innerHTML = `<div class="center-grid">${Object.entries(networkForwards).map(([netName, forwards]) => centerMetric(netName, `${forwards.length} forwards`, forwards.map(f=>`${f.protocol}:${f.listenPort}->${f.targetAddress}:${f.targetPort}`).join(', '))).join('') || '<div class="center-empty center-wide">No managed networks with forwards.</div>'}</div>`;
  $('#center-resources').innerHTML = forwardsTable(networkForwards);
  $('#center-actions').innerHTML = `<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="primary op-only" type="button" id="center-create-forward">Create forward</button><button class="ghost" type="button" id="center-refresh-forwards">Refresh</button></div><p>Forwards are created on a specific managed network.</p></div>`;
}

export async function loadLoadBalancersCenter() {
  const lbs = await api('GET', `/api/servers/${appState.currentServer}/loadbalancers`);
  const active = lbs.filter(lb => lb.instanceStatus === 'Running').length;
  const totalBackends = lbs.reduce((sum, lb) => sum + (lb.backends?.length || 0), 0);
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Load balancers',lbs.length,'Deployed LB instances')}${centerMetric('Active',active,'Currently running')}${centerMetric('Backend pools',totalBackends,'Total backend targets')}<article class="center-card center-wide"><h3>Load balancer fleet</h3><p>${lbs.length ? 'Each load balancer runs as a dedicated instance with proxy devices for backends.' : 'No load balancers deployed. Create one from a template (Traefik, NGINX, HAProxy, Caddy) or custom image.'}</p></article></div>`;
  $('#center-health-label').textContent = lbs.length ? (active === lbs.length ? 'Healthy' : 'Degraded') : 'Empty'; $('#center-health-score').textContent = lbs.length ? `${active}/${lbs.length} running` : 'No LBs';
  $('#center-recommendation-title').textContent = lbs.length ? (active < lbs.length ? 'Some LBs are stopped' : 'All load balancers running') : 'Deploy your first load balancer'; $('#center-recommendation-text').textContent = lbs.length ? (active < lbs.length ? 'Investigate stopped LB instances.' : 'All LBs operational. Monitor backend health.') : 'Choose a template and network to deploy a load balancer.';
  $('#center-health').innerHTML = `<div class="center-grid">${lbs.map(lb => centerMetric(lb.name, lb.instanceStatus || 'Unknown', `${lb.template?.name || lb.templateId} · ${lb.backends?.length || 0} backends`)).join('') || '<div class="center-empty center-wide">No load balancers deployed.</div>'}</div>`;
  $('#center-resources').innerHTML = loadBalancersTable(lbs);
  $('#center-actions').innerHTML = `<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="primary op-only" type="button" id="center-create-lb">Deploy load balancer</button><button class="ghost" type="button" id="center-refresh-lbs">Refresh</button></div><p>Deploy creates a new instance from the selected template.</p></div>`;
}

export async function loadTopologyCenter() {
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Visualization', 'Dependencies', 'Prerequisite → consumer')}${centerMetric('Evidence', 'Source labelled', 'Observed, declared, or inferred')}<article class="center-card center-wide"><h3>Infrastructure Topology</h3><p>Select a resource to see its prerequisites and potential dependents. Impact previews cover loaded and declared relationships; they do not predict outages or assess failover.</p></article></div>`;
  $('#center-health-label').textContent = 'Ready'; $('#center-health-score').textContent = 'Graph view';
  $('#center-recommendation-title').textContent = 'Explore your topology'; $('#center-recommendation-text').textContent = 'Open the Map tab, select a resource, then choose Show potential impact. Administrators can declare public services and their dependencies.';
  $('#center-health').innerHTML = `<div class="center-grid"><div class="center-empty center-wide">The topology graph is available in the Map tab.</div></div>`;
  $('#center-resources').innerHTML = `<div class="center-card center-wide"><p class="muted">Open Map to inspect hosts, storage pools, networks, workloads, and declared services.</p></div>`;
  $('#center-actions').innerHTML = `<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="primary op-only" type="button" id="center-open-topology">Open Topology</button><button class="ghost" type="button" id="center-refresh-topology">Refresh</button></div><p>Opens the Map tab and refreshes the topology graph.</p></div>`;
  const { loadTopologyBoard } = await import('./topology.js');
  await loadTopologyBoard();
}

function forwardsTable(networkForwards) {
  const rows = [];
  for (const [netName, forwards] of Object.entries(networkForwards)) {
    if (!forwards.length) {
      rows.push(`<tr><td>${escapeHtml(netName)}</td><td colspan="4" class="muted">No forwards</td><td class="admin-only"></td></tr>`);
      continue;
    }
    for (const f of forwards) {
      const canEdit = document.body.dataset.role === 'admin';
      rows.push(`<tr class="center-resource-row" data-center-view="${escapeHtml(netName)}" data-forward-port="${f.listenPort}" data-forward-proto="${f.protocol}"><td>${escapeHtml(netName)}</td><td>${f.protocol.toUpperCase()}</td><td>${f.listenPort}</td><td>${escapeHtml(f.targetAddress)}:${f.targetPort}</td><td>${escapeHtml(f.description || '—')}</td><td class="admin-only">${canEdit ? `<button type="button" class="ghost compact danger" data-center-delete-forward="${escapeHtml(netName)}" data-forward-port="${f.listenPort}" data-forward-proto="${f.protocol}">Delete</button>` : ''}</td></tr>`);
    }
  }
  return `<div class="center-table-wrap"><table><thead><tr><th>Network</th><th>Protocol</th><th>Listen Port</th><th>Target</th><th>Description</th><th class="admin-only"></th></tr></thead><tbody>${rows.join('') || '<tr><td colspan="6" class="center-empty">No forwards configured.</td></tr>'}</tbody></table></div>`;
}

function loadBalancersTable(lbs) {
  const isAdmin = document.body.dataset.role === 'admin';
  const rows = lbs.map(lb => {
    const statusClass = lb.instanceStatus === 'Running' ? 'status-running' : lb.instanceStatus === 'Stopped' ? 'status-stopped' : 'status-unknown';
    return `<tr class="center-resource-row" data-center-view="${escapeHtml(lb.name)}"><td><strong>${escapeHtml(lb.name)}</strong></td><td>${lb.template?.icon || '⚙️'} ${escapeHtml(lb.template?.name || lb.templateId)}</td><td><span class="status-pill ${statusClass}">${escapeHtml(lb.instanceStatus || 'Unknown')}</td><td>${lb.network}</td><td>${lb.backends?.length || 0}</td><td>${lb.ports?.length || 0}</td><td class="admin-only">${isAdmin ? `<button type="button" class="ghost compact" data-center-edit-lb="${escapeHtml(lb.name)}">Edit</button><button type="button" class="ghost compact danger" data-center-delete-lb="${escapeHtml(lb.name)}">Delete</button>` : ''}</td></tr>`;
  }).join('');
  return `<div class="center-table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Status</th><th>Network</th><th>Backends</th><th>Ports</th><th class="admin-only"></th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="center-empty">No load balancers deployed.</td></tr>'}</tbody></table></div>`;
}
function resourceTable(kind,list) {
  // Rows are clickable (view/edit); Edit/Delete buttons are admin-only, matching the
  // existing Resources dialog's own gating (networks: managed only; storage/profiles: always).
  const rowHtml = (name, canEdit, cells) => {
    const tds = cells.map((c) => `<td>${escapeHtml(c)}</td>`).join('');
    const actions = `<td class="admin-only">${canEdit ? `<button type="button" class="ghost compact" data-center-edit="${escapeHtml(name)}">Edit</button><button type="button" class="ghost compact danger" data-center-delete="${escapeHtml(name)}">Delete</button>` : ''}</td>`;
    return `<tr class="center-resource-row" data-center-view="${escapeHtml(name)}">${tds}${actions}</tr>`;
  };
  let head='', rows='';
  if(kind==='networks'){head='<th>Name</th><th>Type</th><th>Managed</th>';rows=list.map(n=>rowHtml(n.name, !!n.managed, [n.name, n.type, n.managed?'Yes':'No'])).join('');}
  else if(kind==='storage'){head='<th>Name</th><th>Driver</th><th>Used</th><th>Total</th>';rows=list.map(p=>rowHtml(p.name, true, [p.name, p.driver, fmtBytes(p.used||0), p.total?fmtBytes(p.total):'—'])).join('');}
  else{head='<th>Name</th><th>Description</th><th>Used by</th>';rows=list.map(p=>rowHtml(p.name, true, [p.name, p.description||'—', String(p.usedBy)])).join('');}
  head += '<th class="admin-only"></th>';
  return `<div class="center-table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows || '<tr><td colspan="4" class="center-empty">No resources found.</td></tr>'}</tbody></table></div>`;
}
function newCenterResource(kind){ appState.rtab=kind; newResource(); }

// Row click in a resource center: admins reach the full editor (read-only for
// unmanaged networks, which Incus won't let anyone edit); everyone else gets a
// lightweight quick view built from data already visible in the table (no extra
// fetch, so it can't leak anything the admin-only detail endpoint protects).
async function viewOrEditResource(kind, name) {
  const type = typeForTab(kind);
  const isAdmin = document.body.dataset.role === 'admin';
  const listArr = kind === 'networks' ? appState.resourcesData.networks : kind === 'storage' ? appState.resourcesData.pools : appState.resourcesData.profiles;
  const item = (listArr || []).find((x) => x.name === name);
  const canEdit = isAdmin && (kind !== 'networks' || (item && item.managed));
  if (canEdit) return editResource(type, name);
  if (isAdmin) return viewResourceReadOnly(type, name);
  return openResourceQuickView(item);
}

function makeDialogReadOnly(dialogSel, keepId) {
  $(dialogSel).querySelectorAll('input,select,textarea,button').forEach((el) => { if (el.id !== keepId) el.disabled = true; });
}

async function viewResourceReadOnly(type, name) {
  if (type === 'storage-pools') { await openPoolEditor('edit', name); makeDialogReadOnly('#pool-editor-dialog', 'pool-ed-cancel'); $('#pool-ed-title').textContent += ' (view only)'; return; }
  if (type === 'networks') { await openNetworkEditor('edit', name); makeDialogReadOnly('#network-editor-dialog', 'net-ed-cancel'); $('#net-ed-title').textContent += ' (view only)'; return; }
  await openProfileEditor('edit', name); makeDialogReadOnly('#profile-editor-dialog', 'prof-ed-cancel'); $('#prof-ed-title').textContent += ' (view only)';
}

function openResourceQuickView(item) {
  if (!item) return;
  $('#rqv-title').textContent = item.name;
  const rowsHtml = Object.entries(item).filter(([k]) => k !== 'name').map(([k, v]) =>
    `<div class="status-row"><span class="status-key">${escapeHtml(k)}</span><span class="status-val">${escapeHtml(String(v))}</span></div>`).join('');
  $('#rqv-body').innerHTML = rowsHtml || '<p class="muted">No details available.</p>';
  $('#rqv-note').textContent = 'Sign in as an admin to see full configuration and make changes.';
  $('#resource-quickview-dialog').showModal();
}
export async function loadImageCenter() {
  const [remote,local] = await Promise.all([api('GET',`/api/servers/${appState.currentServer}/images/remote`),api('GET',`/api/servers/${appState.currentServer}/images/local`)]);
  appState.imagesCache={remote:Array.isArray(remote)?remote:[],local:Array.isArray(local)?local:[]};
  const remoteContainers=appState.imagesCache.remote.filter(i=>i.container).length;
  const remoteVms=appState.imagesCache.remote.filter(i=>i.vm).length;
  const localContainers=appState.imagesCache.local.filter(i=>i.type==='container').length;
  const localVms=appState.imagesCache.local.filter(i=>i.type==='virtual-machine').length;
  $('#center-overview').innerHTML=`<div class="center-grid">${centerMetric('Container images',remoteContainers,`${localContainers} available locally`)}${centerMetric('Virtual machine images',remoteVms,`${localVms} available locally`)}${centerMetric('Operating systems',new Set(appState.imagesCache.remote.map(i=>i.os).filter(Boolean)).size,'Represented in the remote catalog')}<article class="center-card center-wide"><h3>Purpose-built image catalogs</h3><p>Container and virtual machine images remain separate so administrators always know which workload type they are preparing to launch.</p></article></div>`;
  $('#center-health-label').textContent='Healthy'; $('#center-health-score').textContent=`${appState.imagesCache.local.length} local`;
  $('#center-recommendation-title').textContent=appState.imagesCache.local.length?'Local images are ready to launch':'Build a local image baseline'; $('#center-recommendation-text').textContent=appState.imagesCache.local.length?'Review older cached images periodically to keep both catalogs intentional.':'Choose a trusted remote image when creating your first workload.';
  $('#center-health').innerHTML=`<div class="center-grid">${centerMetric('Container catalog',remoteContainers,'Remote container images')}${centerMetric('Virtual machine catalog',remoteVms,'Remote VM images')}${centerMetric('Local containers',localContainers,'Cached container images')}${centerMetric('Local virtual machines',localVms,'Cached VM images')}</div>`;
  appState.imageCatalogSource='remote'; appState.imageCatalogWorkload='container';
  renderImageCatalog();
  $('#center-actions').innerHTML='<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="primary op-only" id="center-new-instance">Launch an instance</button><button class="ghost" id="center-refresh-images">Refresh catalog</button></div><p>Launching opens the focused creation workflow while keeping the selected image catalog as your operational context.</p></div>';
  $('#center-new-instance').onclick=()=>$('#new-instance').click(); $('#center-refresh-images').onclick=()=>openCenter('images');
}
function imageMatchesWorkload(image, source, workload) {
  if (source === 'remote') return workload === 'container' ? Boolean(image.container) : Boolean(image.vm);
  return workload === 'container' ? image.type === 'container' : image.type === 'virtual-machine';
}
function renderImageCatalog() {
  const isLocal = appState.imageCatalogSource === 'local';
  const isAdmin = document.body.dataset.role === 'admin';
  const list = (appState.imagesCache[appState.imageCatalogSource] || []).filter((i) => imageMatchesWorkload(i, appState.imageCatalogSource, appState.imageCatalogWorkload));
  const workloadType = appState.imageCatalogWorkload === 'container' ? 'container' : 'virtual-machine';
  const actionLabel = appState.imageCatalogWorkload === 'container' ? 'Launch container' : 'Launch VM';
  const workloadLabel = appState.imageCatalogWorkload === 'container' ? 'Container images' : 'Virtual machine images';
  const rows = list.slice(0, 200).map((i, index) => {
    const launch = `<button class="primary compact op-only" data-launch-image="${index}">${actionLabel}</button>`;
    if (!isLocal) {
      return `<tr><td>${escapeHtml(i.alias || i.fingerprint?.slice(0, 12) || '—')}</td><td>${escapeHtml(i.os || '—')}</td><td>${escapeHtml(i.release || '—')}</td><td>${escapeHtml(i.variant || i.type || '—')}</td><td class="catalog-action">${launch}</td></tr>`;
    }
    const del = isAdmin ? `<button class="ghost compact admin-only" data-delete-image="${escapeHtml(i.fingerprint)}">Delete</button>` : '';
    return `<tr><td>${escapeHtml(i.alias || i.fingerprint?.slice(0, 12) || '—')}</td><td>${escapeHtml(i.os || '—')}</td><td>${escapeHtml(i.release || '—')}</td><td>${escapeHtml(i.type || '—')}</td><td>${escapeHtml(fmtBytes(i.size))}</td><td>${escapeHtml(i.lastUsedAt ? fmtDate(i.lastUsedAt) : 'never')}</td><td class="catalog-action">${launch}${del}</td></tr>`;
  }).join('');
  const headCols = isLocal
    ? '<th>Alias</th><th>OS</th><th>Release</th><th>Type</th><th>Size</th><th>Last used</th><th><span class="sr-only">Actions</span></th>'
    : '<th>Alias</th><th>OS</th><th>Release</th><th>Type / variant</th><th><span class="sr-only">Actions</span></th>';
  const colspan = isLocal ? 7 : 5;
  const pruneBtn = (isLocal && isAdmin) ? '<button class="ghost admin-only" id="image-prune" type="button">Clean up cached images</button>' : '';
  $('#center-resources').innerHTML = `<div class="image-catalog-switcher"><div class="catalog-toolbar" aria-label="Workload type"><button class="tab ${appState.imageCatalogWorkload === 'container' ? 'active' : ''}" data-image-workload="container">Container images</button><button class="tab ${appState.imageCatalogWorkload === 'vm' ? 'active' : ''}" data-image-workload="vm">Virtual machine images</button></div><div class="catalog-toolbar" aria-label="Image source"><button class="tab ${appState.imageCatalogSource === 'remote' ? 'active' : ''}" data-image-source="remote">Remote catalog</button><button class="tab ${appState.imageCatalogSource === 'local' ? 'active' : ''}" data-image-source="local">Local images</button><span class="muted">${list.length} ${workloadLabel.toLowerCase()}</span>${pruneBtn}</div></div><div class="center-table-wrap"><table><thead><tr>${headCols}</tr></thead><tbody>${rows || `<tr><td colspan="${colspan}" class="center-empty">No ${workloadLabel.toLowerCase()} found in the ${isLocal ? 'local image store' : 'remote catalog'}.</td></tr>`}</tbody></table></div>`;
  document.querySelectorAll('[data-image-workload]').forEach((button) => button.addEventListener('click', () => { appState.imageCatalogWorkload = button.dataset.imageWorkload; renderImageCatalog(); }));
  document.querySelectorAll('[data-image-source]').forEach((button) => button.addEventListener('click', () => { appState.imageCatalogSource = button.dataset.imageSource; renderImageCatalog(); }));
  document.querySelectorAll('[data-launch-image]').forEach((button) => button.addEventListener('click', () => openImageLaunch(list[Number(button.dataset.launchImage)], appState.imageCatalogSource, workloadType)));
  document.querySelectorAll('[data-delete-image]').forEach((button) => button.addEventListener('click', () => deleteLocalImage(button.dataset.deleteImage)));
  const prune = $('#image-prune'); if (prune) prune.addEventListener('click', pruneImages);
}

// Reload only the local catalog and re-render, staying on the local view
// (loadImageCenter() resets the source to 'remote', which we don't want after a delete).
async function reloadLocalImages() {
  const local = await api('GET', `/api/servers/${appState.currentServer}/images/local`).catch(() => []);
  appState.imagesCache.local = Array.isArray(local) ? local : [];
  renderImageCatalog();
}

async function deleteLocalImage(fingerprint) {
  if (!fingerprint || !(await confirmDialog('Delete this local image? It can be re-downloaded later if still available upstream.'))) return;
  try {
    await api('DELETE', `/api/servers/${appState.currentServer}/images/${encodeURIComponent(fingerprint)}`);
    toast('Image deleted.', 'success');
    await reloadLocalImages();
  } catch (e) { toast(e.message, 'error'); }
}

async function pruneImages() {
  if (!(await confirmDialog('Remove all cached images that are not currently in use?'))) return;
  try {
    const r = await api('POST', `/api/servers/${appState.currentServer}/images/prune`);
    toast(`${r.removed} removed · ${fmtBytes(r.freed)} freed · ${r.skipped} in use skipped`, 'success');
    await reloadLocalImages();
  } catch (e) { toast(e.message, 'error'); }
}

function createNameBase(image = appState.selectedImage) {
  const raw = image?.alias || [image?.os, image?.release].filter(Boolean).join('-') || $('#c-image').value || 'instance';
  return String(raw)
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/(?:amd64|x86_64|arm64|aarch64|ppc64le|s390x)/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'instance';
}

function suggestCreateName(image = appState.selectedImage, startAt = 1) {
  const base = createNameBase(image);
  const used = new Set(appState.currentInstances.map((instance) => String(instance.name || '').toLowerCase()));
  for (let number = Math.max(1, startAt); number < 10000; number += 1) {
    const candidate = `${base}-${String(number).padStart(2, '0')}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}-${Date.now()}`;
}

export function applySuggestedCreateName({ force = false, next = false } = {}) {
  if (appState.createNameWasEdited && !force) return;
  const current = $('#c-name').value.trim();
  let startAt = 1;
  if (next && current) {
    const match = current.match(/-(\d+)$/);
    if (match) startAt = Number(match[1]) + 1;
  }
  $('#c-name').value = suggestCreateName(appState.selectedImage, startAt);
  appState.createNameWasEdited = false;
  $('#c-name-hint').textContent = 'Suggested from the selected image and checked against existing workload names. You can change it.';
  updateCreateReview();
}

export function updateCreateReview() {
  const isVm = $('#c-type').value === 'virtual-machine';
  const image = appState.selectedImage?.label || $('#c-image').value.trim() || 'Not selected';
  $('#create-title').textContent = isVm ? 'Launch virtual machine' : 'Launch container';
  $('#c-submit').textContent = isVm ? 'Launch VM' : 'Launch container';
  $('#review-workload').textContent = isVm ? 'Virtual machine' : 'Container';
  $('#review-image').textContent = image;
  $('#review-name').textContent = $('#c-name').value.trim() || 'Not named yet';
}

async function openImageLaunch(image, source, type) {
  if (!image) return;
  const isLocal = source === 'local';
  const label = image.alias || image.fingerprint?.slice(0,12) || 'Selected image';
  appState.selectedImage = isLocal
    ? { kind:'local', fingerprint:image.fingerprint, type, label, os:image.os, release:image.release }
    : { kind:'remote', alias:image.alias, server:'https://images.linuxcontainers.org', type, label, os:image.os, release:image.release };
  $('#create-form').reset();
  $('#c-source').value = 'linux';
  $('#c-type').value = type;
  $('#c-image').value = isLocal ? `(local) ${label}` : image.alias;
  $('#c-image').readOnly = isLocal;
  $('#c-start').checked = true;
  $('#create-error').textContent = '';
  $('#create-image-summary').textContent = `${isLocal?'Local image · ready now':'Remote catalog image · downloaded during launch'} · ${image.os||'Unknown OS'} ${image.release||''}`.trim();
  const sourceCard=$('#create-source-card'); sourceCard.classList.remove('hidden');
  sourceCard.innerHTML=`<strong>${escapeHtml(label)}</strong><span>${isLocal?'Local image':'Remote catalog'} · ${type==='virtual-machine'?'Virtual machine':'Container'}</span>`;
  applySourceMode();
  appState.createNameWasEdited = false;
  applySuggestedCreateName({ force: true });
  await populateCreateOptions();
  $('#create-dialog').showModal();
}
export async function loadHealthCenter() {
  const h=await api('GET',`/api/servers/${appState.currentServer}/health`); const memPct=h.memoryTotal?Math.round(h.memoryUsed/h.memoryTotal*100):0; const maxPool=Math.max(0,...h.pools.map(p=>p.total?Math.round(p.used/p.total*100):0)); const risk=Math.max(memPct,maxPool);
  $('#center-overview').innerHTML=`<div class="center-grid">${centerMetric('CPU capacity',h.cpuThreads,'Logical threads')}${centerMetric('Memory used',`${memPct}%`,`${fmtBytes(h.memoryUsed)} of ${fmtBytes(h.memoryTotal)}`)}${centerMetric('Storage pools',h.pools.length,'Available to workloads')}<article class="center-card center-wide"><h3>Host overview</h3><p>The host is reporting live capacity information for compute, memory, and storage.</p></article></div>`;
  $('#center-health-label').textContent=risk>=90?'At risk':risk>=75?'Watch':'Healthy'; $('#center-health-score').textContent=`${Math.max(0,100-risk)}/100`;
  $('#center-recommendation-title').textContent=risk>=90?'Capacity intervention recommended':risk>=75?'Watch host capacity':'Host capacity is comfortable'; $('#center-recommendation-text').textContent=risk>=90?'One or more resources are near exhaustion. Reduce load or add capacity.':risk>=75?'A resource is trending into a higher utilization band. Continue monitoring it.':'No immediate host capacity action is required.';
  $('#center-health').innerHTML=`<div class="center-grid">${centerMetric('Memory headroom',`${100-memPct}%`,'Reported available percentage')}${h.pools.map(p=>centerMetric(`Pool · ${p.name}`,p.total?`${Math.round(p.used/p.total*100)}% used`:'Unknown',p.driver)).join('')}</div>`;
  $('#center-resources').innerHTML=`<div class="center-card"><h3>Live utilization</h3><div class="health-utilization">${barElHtml('Memory',h.memoryUsed,h.memoryTotal)}${h.pools.map(p=>barElHtml(`Storage · ${p.name}`,p.used,p.total)).join('')}</div></div>`;
  $('#center-actions').innerHTML='<div class="center-card"><h3>Workspace actions</h3><div class="center-actions-list"><button class="ghost" id="center-health-refresh">Refresh health</button></div><p>Host Health remains read-only so diagnosis never changes the environment unexpectedly.</p></div>'; $('#center-health-refresh').onclick=()=>openCenter('health');
}
function barElHtml(label,value,total){const pct=total?Math.min(100,Math.round(value/total*100)):0;return `<div class="bar-row"><div><span>${escapeHtml(label)}</span><strong>${pct}%</strong></div><div class="bar"><span style="width:${pct}%"></span></div></div>`;}

export function wireCenters() {
  document.querySelectorAll('[data-center-tab]').forEach((b)=>b.addEventListener('click',()=>setCenterTab(b.dataset.centerTab)));

  // Center action panels are rendered dynamically. Delegate their actions from the
  // stable Center container so Networks, Storage, and Profiles always retain working
  // controls after tab switches and workspace refreshes.
  $('#operations-center')?.addEventListener('click', async (event) => {
    const createButton = event.target.closest('#center-create-resource');
    if (createButton) {
      event.preventDefault();
      newCenterResource(createButton.dataset.resourceKind || appState.activeCenter);
      return;
    }
    const refreshButton = event.target.closest('#center-refresh-resource');
    if (refreshButton) {
      event.preventDefault();
      openCenter(refreshButton.dataset.resourceKind || appState.activeCenter);
      return;
    }
    // Forwards center actions
    if (appState.activeCenter === 'forwards') {
      const createForwardBtn = event.target.closest('#center-create-forward');
      if (createForwardBtn) {
        event.preventDefault();
        try {
          const { openForwardEditor } = await import('./forwards.js');
          const net = appState.resourcesData.networks?.find(n => n.managed)?.name;
          if (net) openForwardEditor('new', net);
          else alertDialog('No managed networks available for port forwards.');
        } catch (e) {
          console.error('Create forward failed:', e);
          alertDialog(`Failed to open forward editor: ${e.message}`);
        }
        return;
      }
      const refreshForwardsBtn = event.target.closest('#center-refresh-forwards');
      if (refreshForwardsBtn) { event.preventDefault(); openCenter('forwards'); return; }
      const delForwardBtn = event.target.closest('[data-center-delete-forward]');
      if (delForwardBtn) { event.preventDefault(); event.stopPropagation(); const { alertDialog, confirmDialog, api } = await import('./core.js'); const netName = delForwardBtn.dataset.centerDeleteForward; const port = delForwardBtn.dataset.forwardPort; const proto = delForwardBtn.dataset.forwardProto; if (await confirmDialog(`Delete forward ${proto}:${port} on ${netName}?`)) { try { await api('DELETE', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(netName)}/forwards/${port}/${proto}`); openCenter('forwards'); } catch (e) { alertDialog(e.message); } } return; }
      const row = event.target.closest('[data-center-view]');
      if (row) { /* click on row - could show details */ }
    }
    // LoadBalancers center actions
    if (appState.activeCenter === 'loadbalancers') {
      const createLbBtn = event.target.closest('#center-create-lb');
      if (createLbBtn) { event.preventDefault(); const { openLBEditor } = await import('./loadBalancers.js'); openLBEditor('new'); return; }
      const refreshLbsBtn = event.target.closest('#center-refresh-lbs');
      if (refreshLbsBtn) { event.preventDefault(); openCenter('loadbalancers'); return; }
      const editLbBtn = event.target.closest('[data-center-edit-lb]');
      if (editLbBtn) { event.preventDefault(); event.stopPropagation(); const { openLBEditor } = await import('./loadBalancers.js'); openLBEditor('edit', editLbBtn.dataset.centerEditLb); return; }
      const delLbBtn = event.target.closest('[data-center-delete-lb]');
      if (delLbBtn) { event.preventDefault(); event.stopPropagation(); const { alertDialog, confirmDialog, api } = await import('./core.js'); const name = delLbBtn.dataset.centerDeleteLb; if (await confirmDialog(`Delete load balancer "${name}"?`)) { try { await api('DELETE', `/api/servers/${appState.currentServer}/loadbalancers/${encodeURIComponent(name)}`); openCenter('loadbalancers'); } catch (e) { alertDialog(e.message); } } return; }
      const row = event.target.closest('[data-center-view]');
      if (row) { /* click on row */ }
    }
    // Topology center actions
    if (appState.activeCenter === 'topology') {
      const openTopologyBtn = event.target.closest('#center-open-topology');
      if (openTopologyBtn) { event.preventDefault(); setCenterTab('map'); return; }
      const refreshTopologyBtn = event.target.closest('#center-refresh-topology');
      if (refreshTopologyBtn) { event.preventDefault(); setCenterTab('map'); const { loadTopologyBoard } = await import('./topology.js'); await loadTopologyBoard(); return; }
    }
    if (!['networks', 'storage', 'profiles'].includes(appState.activeCenter)) return;
    const editBtn = event.target.closest('[data-center-edit]');
    if (editBtn) { event.stopPropagation(); editResource(typeForTab(appState.activeCenter), editBtn.dataset.centerEdit); return; }
    const delBtn = event.target.closest('[data-center-delete]');
    if (delBtn) { event.stopPropagation(); deleteResource(typeForTab(appState.activeCenter), delBtn.dataset.centerDelete); return; }
    const row = event.target.closest('[data-center-view]');
    if (row) viewOrEditResource(appState.activeCenter, row.dataset.centerView);
  });
  $('#rqv-close').addEventListener('click', () => $('#resource-quickview-dialog').close());

  $('#nav-dashboard').addEventListener('click', () => { setCategoryFilter('all'); showDashboard(); });
  $('#nav-fleet').addEventListener('click', () => showFleet());
  $('#nav-cluster').addEventListener('click', () => showCluster());
  $('#nav-recovery')?.addEventListener('click', openGlobalRecoveryCenter);
  $('#global-recovery-refresh')?.addEventListener('click', loadGlobalRecoveryCenter);
  $('#global-recovery-search')?.addEventListener('input', renderGlobalRecoveryRows);
  $('#global-recovery-filter')?.addEventListener('change', renderGlobalRecoveryRows);
  $('#nav-workloads').addEventListener('click', () => {
    const wrap = $('#nav-workloads').parentElement;
    wrap.setAttribute('data-open', 'true');
    $('#nav-workloads').setAttribute('aria-expanded', 'true');
    showWorkloadCenter('all');
  });
  $('#nav-networks').addEventListener('click', () => openCenter('networks'));
  $('#nav-topology').addEventListener('click', () => openCenter('topology'));
  $('#nav-audit').addEventListener('click', () => openCenter('audit'));
  $('#nav-updates').addEventListener('click', () => openCenter('updates'));
  $('#nav-gitops').addEventListener('click', () => openCenter('gitops'));
  $('#nav-storage').addEventListener('click', () => openCenter('storage'));
  $('#nav-profiles').addEventListener('click', () => openCenter('profiles'));
  $('#nav-operations')?.addEventListener('click', () => openCenter('operations'));
  $('#nav-jarvis')?.addEventListener('click', () => showJarvisView());

  $('#mobile-nav-toggle').addEventListener('click', () => { const app = $('#app'); const open = app.classList.toggle('nav-open'); $('#mobile-nav-toggle').setAttribute('aria-expanded', String(open)); });
  document.querySelectorAll('.side-nav .nav-item, .side-nav .nav-subitem').forEach((button) => {
    if (button.id === 'nav-workloads') return; // expand/collapse toggle only — keep the mobile drawer open
    button.addEventListener('click', () => { $('#app').classList.remove('nav-open'); $('#mobile-nav-toggle').setAttribute('aria-expanded', 'false'); });
  });
  $('#server-select').addEventListener('change', async (e) => {
    switchDashboardServer(e.target.value);
    refreshForServerChange();
    await loadRecommendationStates();
  });

  document.addEventListener('visibilitychange', () => dashboardPoller.poke());

  $('#add-server').addEventListener('click', () => {
    $('#server-error').textContent = '';
    $('#server-dialog').showModal();
  });
  $('#s-cancel').addEventListener('click', () => $('#server-dialog').close());
  $('#server-form').addEventListener('submit', async (e) => {
    if (e.submitter && e.submitter.value === 'cancel') return;
    e.preventDefault();
    const body = {
      name: $('#s-name').value.trim(),
      apiUrl: $('#s-url').value.trim(),
      fingerprint: $('#s-fp').value.trim(),
    };
    try {
      const created = await api('POST', '/api/servers', body);
      $('#server-dialog').close();
      $('#server-form').reset();
      await loadServers(created.id);
      openConnectionDoctor({ serverId: created.id, reason: 'server-added' });
    } catch (err) { $('#server-error').textContent = err.message; }
  });
  $('#remove-server').addEventListener('click', async () => {
    if (!appState.currentServer) return;
    const name = appState.servers.find((s) => s.id === appState.currentServer)?.name || 'this server';
    if (!(await confirmDialog(`Remove server "${name}" from the registry? (Instances on it are not affected.)`))) return;
    try {
      await api('DELETE', `/api/servers/${appState.currentServer}`);
      await loadServers();
    } catch (e) { await alertDialog(e.message); }
  });

  $('#configure-ceph').addEventListener('click', () => {
    if (!appState.currentServer) return;
    const server = appState.servers.find((s) => s.id === appState.currentServer);
    $('#ceph-config-error').textContent = '';
    $('#ceph-url').value = server?.cephUrl || '';
    $('#ceph-fp').value = server?.cephFingerprint || '';
    $('#ceph-user').value = server?.cephApiUser || 'admin';
    $('#ceph-key').value = '';
    $('#ceph-config-dialog').showModal();
  });
  $('#ceph-config-cancel').addEventListener('click', () => $('#ceph-config-dialog').close());
  $('#ceph-config-form').addEventListener('submit', async (e) => {
    if (e.submitter && e.submitter.value === 'cancel') return;
    e.preventDefault();
    const body = {
      cephUrl: $('#ceph-url').value.trim(),
      cephFingerprint: $('#ceph-fp').value.trim(),
      cephApiUser: $('#ceph-user').value.trim(),
      cephApiKey: $('#ceph-key').value.trim(),
    };
    try {
      await api('PUT', `/api/servers/${appState.currentServer}`, body);
      $('#ceph-config-dialog').close();
      await loadServers(appState.currentServer);
      toast('Ceph configured for this server.', 'success');
    } catch (err) { $('#ceph-config-error').textContent = err.message; }
  });

  $('#new-instance').addEventListener('click', async () => {
    $('#create-error').textContent = '';
    appState.selectedImage = null;
    $('#create-form').reset();
    appState.createNameWasEdited = false;
    $('#c-source').value = appState.categoryFilter === 'oci' ? 'oci' : 'linux';
    $('#c-type').value = appState.categoryFilter === 'vm' ? 'virtual-machine' : 'container';
    $('#c-image').value = appState.categoryFilter === 'oci' ? 'docker.io/library/alpine:latest' : 'debian/12';
    $('#c-image').readOnly = false;
    $('#c-start').checked = true;
    $('#create-source-card').classList.add('hidden');
    $('#create-image-summary').textContent = 'Choose an image and configure the workload.';
    applySourceMode();
    applySuggestedCreateName({ force: true });
    populateCreateOptions();
    const templateSel = $('#c-template');
    templateSel.innerHTML = '<option value="">— none —</option>';
    try {
      appState.createTemplates = await api('GET', '/api/templates');
      for (const t of appState.createTemplates) {
        const o = document.createElement('option');
        o.value = t.id; o.textContent = t.name;
        templateSel.append(o);
      }
    } catch { appState.createTemplates = []; }
    $('#create-dialog').showModal();
  });
  $('#c-template').addEventListener('change', () => {
    const id = $('#c-template').value;
    if (!id) return;
    const found = appState.createTemplates.find((t) => t.id === id);
    if (found) applyTemplate(found.spec);
  });
}
