import { alertContextFreshness, mapTopologyAlerts } from '/topologyAlertContext.js';
import { renderTopologyHealth, topologyAlertDetails, topologySignalSummary } from './topologyHealth.js';
import { buildTopologyGraph, topologyDependencies } from '/topologyGraph.js';
import { layoutTopology, fitTopology, zoomTopology, topologyLabel } from '/topologyLayout.js';
import { loadTopologyData, loadTopologyAlertContext } from '/topologyData.js';
import { showDashboard } from './nav.js';
// Visual Topology — interactive infrastructure graph

import { appState, confidenceByInstance } from './state.js';
import { topologyEdgeStyles, topologyNodeSize, topologyEdgeEndpoints } from '/topologyPresentation.js';
import { $, api, confirmDialog, escapeHtml } from './core.js';
import { openCenter, setCenterTab } from './fleet.js';
import { openInstanceDrawer } from './drawer.js';

let topologyData = { nodes: [], edges: [] };
let topologyAlerts = { status: 'unavailable', items: [] };
let alertModel = { byNode: new Map(), mapped: [], environment: [], unmatched: [] };
let showAlertSignals = true;
let alertAgeTimer = null;
let alertFreshnessState = 'unavailable';
let topologyServer = null;
let selectedNodeId = null;
let topologyRequest = 0;
let layoutCache = null;
let nodeSpacing = 1.2;
let autoFit = true;
let impactMode = false;
let includeInferred = false;
let declarationServer = null;
let editingService = null;
let pan = { x: 0, y: 0 };
let zoom = 1;
let isPanning = false;
let lastPanPoint = { x: 0, y: 0 };
let svg = null;
let container = null;

// ─── Data Fetching ───
async function fetchTopology(request) {
  if (!appState.currentServer) return { nodes: [], edges: [] };

  try {
    const serverId = appState.currentServer;
    const [result, alerts] = await Promise.all([loadTopologyData(api, serverId).then(value => ({ value }), error => ({ error })), loadTopologyAlertContext(api, serverId)]);
    const snapshot = result.value;
    if (appState.currentServer !== serverId || request !== topologyRequest || appState.activeCenter !== 'topology') return null;
    topologyData = snapshot ? buildTopologyGraph(snapshot) : { nodes: [], edges: [], warnings: [] };
    topologyServer = serverId; topologyAlerts = alerts; alertModel = mapTopologyAlerts(topologyData, alerts);
    updateTopologyHealth();
    if (result.error) throw result.error;
    const issues = Object.values(snapshot.sources).filter(source => source.status !== 'available');
    $('#topo-status').textContent = [...issues.map(source => source.message || `${source.label} is incomplete.`), ...topologyData.warnings].join(' ');
    $('#topo-alert-source').textContent = topologySignalSummary(topologyAlerts);
    $('#topo-observed-at').textContent = `Snapshot: ${new Date(snapshot.generatedAt).toLocaleString()}. Impact covers loaded and declared relationships; unmapped external services are not included.`;
    const jump = $('#topo-node-jump');
    jump.replaceChildren();
    const blank = document.createElement('option'); blank.value = ''; blank.textContent = 'Inspect a resource…'; jump.append(blank);
    for (const node of [...topologyData.nodes].sort((a, b) => a.type.localeCompare(b.type) || a.label.localeCompare(b.label))) {
      const option = document.createElement('option'); option.value = node.id; option.textContent = `${node.type}: ${node.label}`; jump.append(option);
    }
    return topologyData;
  } catch (e) {
    if (request !== topologyRequest) return null;
    topologyData = { nodes: [], edges: [] };
    $('#topo-status').textContent = `Unable to load topology: ${e.message}`;
    $('#topo-observed-at').textContent = 'Topology snapshot unavailable; alert mapping may be incomplete.';
    $('#topo-node-jump').replaceChildren();
    return topologyData;
  }
}

// The layout uses a larger world; the viewport is a camera into that world.
function layoutForce(nodes, edges) {
  return layoutTopology(nodes, edges);
}

function displayedNodes() {
  return (layoutCache?.nodes || []).map(node => ({ ...node,
    x: node.x * nodeSpacing, y: node.y * nodeSpacing }));
}

function applyViewport() {
  svg?.querySelector('.topo-content')?.setAttribute('transform', `translate(${pan.x}, ${pan.y}) scale(${zoom})`);
  $('#topo-zoom-level').textContent = `${Math.round(zoom * 100)}%`;
}

function fitView() {
  const rect = container?.getBoundingClientRect();
  if (!rect?.width || !rect.height || !layoutCache) return;
  ({ pan, zoom } = fitTopology(displayedNodes(), rect.width, rect.height));
  autoFit = true;
  applyViewport();
}

function zoomView(factor, point) {
  const rect = container.getBoundingClientRect();
  const selected = displayedNodes().find(node => node.id === selectedNodeId);
  point ||= selected ? { x: selected.x * zoom + pan.x, y: selected.y * zoom + pan.y }
    : { x: rect.width / 2, y: rect.height / 2 };
  ({ pan, zoom } = zoomTopology({ pan, zoom }, factor, point));
  autoFit = false;
  applyViewport();
}

function focusSelected() {
  const node = displayedNodes().find(item => item.id === selectedNodeId);
  if (!node) return;
  const rect = container.getBoundingClientRect();
  zoom = Math.max(1, zoom);
  pan = { x: rect.width / 2 - node.x * zoom, y: rect.height / 2 - node.y * zoom };
  autoFit = false;
  applyViewport();
}

// ─── Rendering ───
function renderTopology() {
  if (!svg) return;
  $('#topo-analyze').disabled = !appState.assistantEnabled || !topologyData.nodes.length;
  svg.replaceChildren();
  if (!topologyData.nodes.length) {
    layoutCache = null;
    if (!$('#topo-status').textContent) $('#topo-status').textContent = 'No infrastructure found for this server.';
    return;
  }

  const rect = container.getBoundingClientRect();
  const width = rect.width;
  const height = rect.height;
  if (!width || !height) return;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

  // Layout
  // Resizing and camera movement leave world positions unchanged.
  if (!layoutCache || layoutCache.data !== topologyData) {
    layoutCache = { data: topologyData,
      nodes: layoutForce(topologyData.nodes, topologyData.edges) };
  }
  const layouted = displayedNodes();
  const affected = selectedNodeId && impactMode ? topologyDependencies(topologyData, selectedNodeId, { includeInferred }) : { dependents: [] };
  const affectedIds = new Set(affected.dependents.map(item => item.id));
  const affectedEdges = new Set(affected.dependents.flatMap(item => item.path.map(edge => edge.id)));
  const nodeMap = new Map(layouted.map(n => [n.id, n]));

  // Clear
  svg.innerHTML = '';

  // Defs
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `
    <marker id="arrow" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto" markerUnits="strokeWidth">
      <path d="M0,0 L0,6 L6,3 z" fill="context-stroke" />
    </marker>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="3" result="coloredBlur"/>
      <feMerge><feMergeNode in="coloredBlur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  `;
  svg.appendChild(defs);

  const content = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  content.classList.add('topo-content');
  svg.appendChild(content);

  // Edges
  const edgeGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  edgeGroup.classList.add('topo-edges');
  topologyData.edges.forEach(e => {
    const source = nodeMap.get(e.source);
    const target = nodeMap.get(e.target);
    if (!source || !target) return;

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    const endpoints = topologyEdgeEndpoints(source, target);
    if (!endpoints) return;
    for (const [key, value] of Object.entries(endpoints)) line.setAttribute(key, value);
    const style = topologyEdgeStyles[e.kind] || topologyEdgeStyles.inferred;
    line.style.setProperty('--topo-evidence-color', style.stroke);
    line.style.setProperty('--topo-evidence-dash', style.strokeDasharray);
    line.style.setProperty('--topo-evidence-opacity', style.opacity);
    line.classList.add('topo-edge', `topo-edge-${e.type}`, `topo-evidence-${e.kind}`);
    if (impactMode && selectedNodeId) line.classList.add(affectedEdges.has(e.id) ? 'topo-impact-edge' : 'topo-muted-edge');
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `${e.kind}: ${e.label}. ${(e.evidence || []).join(' ')}`;
    line.appendChild(title);
    line.setAttribute('marker-end', 'url(#arrow)');
    edgeGroup.appendChild(line);
  });
  content.appendChild(edgeGroup);

  // Nodes
  const nodeGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  nodeGroup.classList.add('topo-nodes');
  layouted.forEach(n => {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.classList.add('topo-node', `topo-node-${n.type}`);
    g.dataset.id = n.id;
    if (n.id === selectedNodeId) g.classList.add('selected');
    if (!n.known) g.classList.add('topo-node-unknown');
    if (impactMode && selectedNodeId && n.id !== selectedNodeId) g.classList.add(affectedIds.has(n.id) ? 'topo-node-affected' : 'topo-node-muted');
    g.setAttribute('role', 'button');
    g.setAttribute('tabindex', '0');
    g.setAttribute('aria-label', `${n.type}: ${n.label}`);
    g.setAttribute('aria-pressed', String(n.id === selectedNodeId));
    g.style.transform = `translate(${n.x}px, ${n.y}px)`;

    const nodeSignals = showAlertSignals ? alertModel.byNode.get(n.id) || [] : [];
    if (nodeSignals.length) {
      const severity = nodeSignals.some(signal => signal.severity === 'critical') ? 'critical' : nodeSignals.some(signal => signal.severity === 'warning') ? 'warning' : 'info';
      const badge = document.createElementNS('http://www.w3.org/2000/svg', 'g'); badge.classList.add('topo-alert-badge', `topo-alert-${severity}`);
      const badgeTitle = document.createElementNS('http://www.w3.org/2000/svg', 'title'); badgeTitle.textContent = `${nodeSignals.length} recorded direct alert signal(s). Source: ${alertContextFreshness(topologyAlerts)}. See Health for context.`; badge.appendChild(badgeTitle);
      if (alertContextFreshness(topologyAlerts) !== 'recent') badge.classList.add('topo-alert-unconfirmed');
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); dot.setAttribute('cx', '104'); dot.setAttribute('cy', '-44'); dot.setAttribute('r', '11');
      const count = document.createElementNS('http://www.w3.org/2000/svg', 'text'); count.setAttribute('x', '104'); count.setAttribute('y', '-40'); count.setAttribute('text-anchor', 'middle'); count.textContent = String(nodeSignals.length);
      badge.appendChild(dot); badge.appendChild(count); g.appendChild(badge);
      g.setAttribute('aria-label', `${n.type}: ${n.label}, ${nodeSignals.length} recorded direct alert signal(s)`);
    }
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `${n.label} — ${n.sublabel}`;
    g.appendChild(title);

    // Card surface; resource identity stays in the icon, label, and inspector.
    const card = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    card.setAttribute('class', 'topo-node-card');
    card.setAttribute('x', -topologyNodeSize.width / 2);
    card.setAttribute('y', -topologyNodeSize.height / 2);
    card.setAttribute('width', topologyNodeSize.width);
    card.setAttribute('height', topologyNodeSize.height);
    card.setAttribute('rx', '12');
    g.appendChild(card);

    // Icon
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'central');
    text.setAttribute('y', '-22');
    text.setAttribute('font-size', '20');
    text.textContent = n.icon;
    g.appendChild(text);

    // Label
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('x', '0');
    label.setAttribute('y', '8');
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', '11');
    label.setAttribute('fill', 'var(--text)');
    label.setAttribute('class', 'topo-label');
    label.textContent = topologyLabel(n.label);
    g.appendChild(label);

    // Sublabel
    const sub = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    sub.setAttribute('x', '0');
    sub.setAttribute('y', '28');
    sub.setAttribute('text-anchor', 'middle');
    sub.setAttribute('font-size', '9');
    sub.setAttribute('fill', 'var(--muted)');
    sub.setAttribute('class', 'topo-sublabel');
    sub.textContent = topologyLabel(n.sublabel, 36);
    g.appendChild(sub);

    const signalBadge = g.querySelector?.('.topo-alert-badge'); if (signalBadge) g.appendChild(signalBadge);

    // Click handler
    g.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectNode(n.id); }
    });
    g.addEventListener('click', (e) => {
      e.stopPropagation();
      selectNode(n.id);
    });

    nodeGroup.appendChild(g);
  });
  content.appendChild(nodeGroup);

  // Update transform for pan/zoom
  content.setAttribute('transform', `translate(${pan.x}, ${pan.y}) scale(${zoom})`);
}

function selectNode(id) {
  if (selectedNodeId === id) {
    selectedNodeId = null;
  } else {
    selectedNodeId = id;
  }
  renderTopology();
  $('#topo-focus').disabled = !selectedNodeId;
  $('#topo-impact').disabled = !selectedNodeId;
  $('#topo-node-jump').value = selectedNodeId || '';
  updateSidebar();
}

function updateSidebar() {
  const sidebar = $('#topo-sidebar');
  if (!sidebar) return;
  const node = topologyData.nodes.find(item => item.id === selectedNodeId);
  if (!node) {
    sidebar.innerHTML = '<p class="topo-sidebar-empty">Select a resource to inspect its prerequisites and potential dependents.</p>';
    return;
  }
  const relationships = topologyDependencies(topologyData, node.id, { includeInferred });
  const relatedList = items => items.length ? `<ul class="topo-related-list">${items.map(item => `
    <li><button type="button" data-topology-select="${escapeHtml(item.id)}"><strong>${escapeHtml(item.node.label)}</strong><span>${escapeHtml(item.node.type)} · ${item.depth === 1 ? 'direct' : `${item.depth} steps`} · ${item.kind}</span></button>
    <small>${item.path.map(edge => `${escapeHtml(edge.label)} (${edge.kind})`).join(' → ')}</small></li>`).join('')}</ul>`
    : '<p class="muted">No relationships found in the loaded scope.</p>';
  const direct = topologyData.edges.filter(edge => edge.target === node.id && (includeInferred || edge.kind !== 'inferred'));
  const details = Object.entries(node.data || {}).filter(([key, value]) => ['name','type','status','driver','network','ipv4','host','url','listenAddress','listenPort','targetAddress','targetPort','updatedAt'].includes(key)
    && ['string','number','boolean'].includes(typeof value));
  const confidence = node.type === 'instance' ? confidenceByInstance.get(node.data.name) : null;
  const confidenceScore = Number.isFinite(confidence?.score) ? `${Math.round(confidence.score)}/100` : '—/100';
  const adminService = node.type === 'service' && document.body.dataset.role === 'admin';
  let publicUrl = '';
  if (node.type === 'service' && node.data.url) {
    try { const parsed = new URL(node.data.url); if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) publicUrl = parsed.href; } catch { /* invalid stored URL */ }
  }
  sidebar.innerHTML = `
    <div class="topo-sidebar-head"><span class="topo-sidebar-icon">${node.icon}</span><div><strong>${escapeHtml(node.label)}</strong><span class="topo-sidebar-type">${node.type}</span></div></div>
    <div class="topo-sidebar-detail">${escapeHtml(node.sublabel)}</div>
    <div class="topo-sidebar-confidence"><span>Operational confidence</span><strong>${confidenceScore}</strong><small>${escapeHtml(confidence?.label || 'Not evaluated for this resource')}</small></div>
    ${!node.known ? '<p class="topo-scope-note">Referenced resource; live details or availability are not confirmed.</p>' : ''}
    ${node.placementUnknown ? '<p class="topo-scope-note">Host placement is unknown and is excluded from host-impact paths.</p>' : ''}
    ${details.map(([key, value]) => `<div class="topo-sidebar-row"><span class="topo-sidebar-key">${escapeHtml(key)}</span><span>${escapeHtml(value)}</span></div>`).join('')}
    <div class="topo-sidebar-actions">
      ${['host', 'instance'].includes(node.type) ? '<button class="primary" data-action="maintenance:plan">Plan maintenance</button>' : ''}
      ${node.type === 'instance' ? '<button class="primary" data-action="instance:open">Open Instance</button>' : ''}
      ${node.type === 'host' ? '<button class="primary" data-action="host:open">Inspect host</button>' : ''}
      ${node.type === 'pool' ? '<button class="primary" data-action="pool:open">Open Storage</button>' : ''}
      ${node.type === 'network' ? '<button class="primary" data-action="network:open">Open Networks</button>' : ''}
      ${node.type === 'loadbalancer' ? '<button class="primary" data-action="lb:open">Open Load Balancers</button>' : ''}
      ${node.type === 'forward' ? '<button class="primary" data-action="forward:open">Open Forwards</button>' : ''}
      ${publicUrl ? `<a class="topo-service-link" href="${escapeHtml(publicUrl)}" target="_blank" rel="noopener noreferrer">Open service URL ↗</a>` : ''}
      ${adminService ? '<button class="ghost" data-action="service:edit">Edit declaration</button><button class="ghost" data-action="service:remove">Remove declaration</button>' : ''}
    </div>
    ${topologyAlertDetails(topologyData, alertModel, topologyAlerts, node.id, { includeInferred })}
    <section class="topo-relationship-section"><h3>Depends on (${relationships.prerequisites.length})</h3>${relatedList(relationships.prerequisites)}</section>
    <section class="topo-relationship-section"><h3>Potentially affected (${relationships.dependents.length})</h3><p class="topo-scope-note">Dependency reachability, not an outage prediction. Redundancy, failover, and application health are not assessed.${includeInferred ? ' Inferred paths are included.' : ' Inferred paths are excluded.'}</p>${relatedList(relationships.dependents)}</section>
    <details class="topo-evidence-details"><summary>Direct dependency evidence (${direct.length})</summary>${direct.map(edge => `<p><strong>${edge.kind}: ${escapeHtml(edge.label)}</strong><br>${edge.evidence.map(escapeHtml).join('<br>')}</p>`).join('') || '<p>No direct dependency evidence in this snapshot.</p>'}</details>
  `;
  sidebar.querySelectorAll('[data-topology-select]').forEach(button => button.addEventListener('click', () => { selectNode(button.dataset.topologySelect); focusSelected(); }));
  sidebar.querySelectorAll('[data-action]').forEach(button => button.addEventListener('click', async () => {
    const action = button.dataset.action;
    if (action === 'maintenance:plan') { const serverId = appState.currentServer; const { openMaintenancePlan } = await import('./maintenance.js'); openMaintenancePlan({ serverId, nodeId: node.id, label: node.label, includeInferred }); }
    else if (action === 'instance:open') openInstanceDrawer(appState.currentInstances.find(item => item.name === node.data.name) || node.data);
    else if (action === 'network:open') openCenter('networks');
    else if (action === 'pool:open') openCenter('storage');
    else if (action === 'lb:open') openCenter('loadbalancers');
    else if (action === 'forward:open') openCenter('forwards');
    else if (action === 'host:open') {
      if (node.id === 'host:standalone') openCenter('health');
      else { const { showCluster } = await import('./cluster.js'); showCluster(); }
    } else if (action === 'service:edit') openServiceDeclaration(node.data);
    else if (action === 'service:remove') {
      const serverId = appState.currentServer;
      if (!await confirmDialog('Remove this declaration from the map? Workloads, DNS and gateway settings will not be changed.')) return;
      try { await api('DELETE', `/api/servers/${encodeURIComponent(serverId)}/topology/services/${encodeURIComponent(node.data.id)}`); if (appState.currentServer === serverId) await loadTopologyBoard(); }
      catch { $('#topo-status').textContent = 'The service declaration could not be removed. Refresh and retry.'; }
    }
  }));
}

function openServiceDeclaration(service = null) {
  declarationServer = appState.currentServer;
  editingService = service?.id || null;
  $('#topo-service-title').textContent = service ? 'Edit service declaration' : 'Declare a service dependency';
  $('#topo-service-label').value = service?.label || '';
  $('#topo-service-url').value = service?.url || '';
  $('#topo-service-error').textContent = '';
  const select = $('#topo-service-dependencies'); select.replaceChildren();
  for (const node of [...topologyData.nodes].sort((a, b) => a.type.localeCompare(b.type) || a.label.localeCompare(b.label))) {
    if (node.id === `service:${editingService}`) continue;
    const option = document.createElement('option'); option.value = node.id; option.textContent = `${node.type}: ${node.label}`;
    option.selected = service ? service.dependsOn.includes(node.id) : node.id === selectedNodeId;
    select.append(option);
  }
  $('#topo-service-dialog').showModal();
}

function updateTopologyHealth() {
  alertFreshnessState = alertContextFreshness(topologyAlerts);
  renderTopologyHealth(topologyData, alertModel, topologyAlerts, {
    refresh: loadTopologyBoard,
    inspect: id => {
      setCenterTab('map');
      if (selectedNodeId !== id) selectNode(id); else renderTopology();
      focusSelected();
    },
  });
  $('#topo-alert-source').textContent = topologySignalSummary(topologyAlerts);
}

// ─── Pan/Zoom ───
function initInteractions() {
  if (!svg || !container) return;

  // Wheel/pinch moves the map camera without zooming the browser page.
  container.addEventListener('wheel', e => {
    e.preventDefault();
    e.stopPropagation();
    const rect = container.getBoundingClientRect();
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1);
    zoomView(Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.003),
      { x: e.clientX - rect.left, y: e.clientY - rect.top });
  }, { passive: false });

  // Drag blank map space to pan; Shift+drag or middle-drag also works over nodes.
  container.addEventListener('mousedown', e => {
    if (e.button === 1 || (e.button === 0 && (e.shiftKey || !e.target.closest('.topo-node')))) {
      e.preventDefault();
      isPanning = true;
      lastPanPoint = { x: e.clientX, y: e.clientY };
      container.style.cursor = 'grabbing';
    }
  });
  window.addEventListener('mousemove', e => {
    if (!isPanning) return;
    pan.x += e.clientX - lastPanPoint.x;
    pan.y += e.clientY - lastPanPoint.y;
    lastPanPoint = { x: e.clientX, y: e.clientY };
    autoFit = false;
    applyViewport();
  });
  window.addEventListener('mouseup', () => {
    if (isPanning) {
      isPanning = false;
      container.style.cursor = '';
    }
  });

  // Double-click to reset
  container.addEventListener('dblclick', e => {
    if (e.target === container || e.target === svg) {
      resetView();
    }
  });

  // Keyboard
  document.addEventListener('keydown', e => {
    if (appState.activeCenter !== 'topology' || !$('#center-map').classList.contains('active')) return;
    if (e.target.closest('dialog, input, select, textarea, [contenteditable]')) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomView(1.25); }
    if (e.key === '-') { e.preventDefault(); zoomView(0.8); }
    if (e.key === '0' || e.key === 'r') { e.preventDefault(); resetView(); }
    if (e.key === 'Escape' && selectedNodeId) { selectedNodeId = null; $('#topo-focus').disabled = true; $('#topo-impact').disabled = true; $('#topo-node-jump').value = ''; renderTopology(); updateSidebar(); }
  });
}

function resetView() { fitView(); }

// ─── Public API ───
export async function openTopology() {
  return openCenter('topology');
}

export async function loadTopologyBoard() {
  const request = ++topologyRequest;
  $('#center-map').prepend($('#topology-view'));
  autoFit = true;
  $('#topology-view').classList.remove('hidden');
  selectedNodeId = null;
  if (!svg) {
    svg = $('#topo-svg');
    container = $('#topo-container');
    initInteractions();
    new ResizeObserver(() => {
      if (appState.activeCenter === 'topology') {
        renderTopology();
        if (autoFit) fitView(); else applyViewport();
      }
    }).observe(container);
  }
  $('#topo-loading').classList.remove('hidden');
  $('#topo-sidebar').innerHTML = '<p class="topo-sidebar-empty">Loading…</p>';
  try {
    const result = await fetchTopology(request);
    if (!result || request !== topologyRequest) return;
    renderTopology();
    fitView();
    $('#topo-focus').disabled = true;
    $('#topo-node-jump').value = '';
    $('#topo-impact').disabled = true;
    updateSidebar();
  } finally {
    if (request === topologyRequest) $('#topo-loading').classList.add('hidden');
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

export function closeTopology() {
  selectedNodeId = null;
  showDashboard();
}

export async function registerTopologyCommand() {
  // Will be called from commandPalette.js
  const { registerCommand } = await import('./commandPalette.js');
  registerCommand({
    id: 'topology:open',
    label: 'Infrastructure Topology',
    icon: '🕸️',
    category: 'Visualize',
    aliases: ['topo', 'topology', 'graph', 'map'],
    keywords: ['topology', 'graph', 'map', 'visualize', 'infrastructure'],
    handler: () => openTopology(),
  });
}

export function wireTopology() {
  $('#topo-close')?.addEventListener('click', closeTopology);
  $('#topo-refresh')?.addEventListener('click', loadTopologyBoard);
  $('#topo-analyze')?.addEventListener('click', async () => {
    if (!appState.assistantEnabled || !topologyData.nodes.length) return;
    const selected = topologyData.nodes.find(node => node.id === selectedNodeId);
    const relationships = selected ? topologyDependencies(topologyData, selected.id, { includeInferred }) : null;
    const context = {
      resource: selected ? { type: selected.type, label: selected.label } : null,
      nodes: topologyData.nodes.length,
      edges: Object.fromEntries(['observed', 'declared', 'inferred'].map(kind => [kind, topologyData.edges.filter(edge => edge.kind === kind).length])),
      includeInferred, alertSource: topologySignalSummary(topologyAlerts),
      prerequisites: relationships?.prerequisites.map(item => ({ label: item.node.label, evidence: item.kind })),
      dependents: relationships?.dependents.map(item => ({ label: item.node.label, evidence: item.kind })),
    };
    const { askJarvisAbout } = await import('./jarvis.js');
    askJarvisAbout(`Analyze this infrastructure topology context. Distinguish observed configuration, declared dependencies, and heuristic inference. Do not treat reachability as an outage prediction or configuration as live traffic. Suggest read-only checks.\n${JSON.stringify(context)}`);
  });
  $('#topo-show-alerts')?.addEventListener('change', event => { showAlertSignals = event.target.checked; renderTopology(); });
  clearInterval(alertAgeTimer); alertAgeTimer = setInterval(() => {
    if (appState.activeCenter !== 'topology' || appState.currentServer !== topologyServer) return;
    const freshness = alertContextFreshness(topologyAlerts);
    if (freshness !== alertFreshnessState) { updateTopologyHealth(); renderTopology(); updateSidebar(); }
  }, 15000);
  $('#topo-reset')?.addEventListener('click', resetView);
  $('#topo-impact')?.addEventListener('click', () => {
    impactMode = !impactMode;
    $('#topo-impact').setAttribute('aria-pressed', String(impactMode));
    renderTopology(); updateSidebar();
  });
  $('#topo-include-inferred')?.addEventListener('change', event => { includeInferred = event.target.checked; renderTopology(); updateSidebar(); });
  $('#topo-node-jump')?.addEventListener('change', event => { if (event.target.value) { selectNode(event.target.value); focusSelected(); } });
  $('#topo-add-service')?.addEventListener('click', () => openServiceDeclaration());
  $('#topo-service-cancel')?.addEventListener('click', () => $('#topo-service-dialog').close());
  $('#topo-service-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = $('#topo-service-save'); submit.disabled = true;
    try {
      const service = await api(editingService ? 'PUT' : 'POST', `/api/servers/${encodeURIComponent(declarationServer)}/topology/services${editingService ? `/${encodeURIComponent(editingService)}` : ''}`, {
        label: $('#topo-service-label').value.trim(), url: $('#topo-service-url').value.trim(),
        dependsOn: [...$('#topo-service-dependencies').selectedOptions].map(option => option.value),
      });
      $('#topo-service-dialog').close();
      if (appState.currentServer === declarationServer) {
        await loadTopologyBoard(); selectNode(`service:${service.id}`); focusSelected();
      }
    } catch (error) { $('#topo-service-error').textContent = error.message; }
    finally { submit.disabled = false; }
  });
  $('#topo-zoom-in')?.addEventListener('click', () => zoomView(1.25));
  $('#topo-zoom-out')?.addEventListener('click', () => zoomView(0.8));
  $('#topo-focus')?.addEventListener('click', focusSelected);
  $('#topo-spacing')?.addEventListener('input', event => {
    nodeSpacing = Number(event.target.value);
    renderTopology();
    fitView();
  });
  $('#topo-fullscreen')?.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement === $('#topology-view')) await document.exitFullscreen();
      else await $('#topology-view').requestFullscreen();
    } catch { $('#topo-status').textContent = 'Fullscreen is unavailable in this browser.'; }
  });
  document.addEventListener('fullscreenchange', () => {
    const expanded = document.fullscreenElement === $('#topology-view');
    $('#topo-fullscreen').textContent = expanded ? 'Exit fullscreen' : 'Fullscreen';
    $('#topo-fullscreen').setAttribute('aria-pressed', String(expanded));
  });
}