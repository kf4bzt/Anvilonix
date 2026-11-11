import { layoutTopology, fitTopology, zoomTopology, topologyLabel } from '/topologyLayout.js';
import { loadTopologyData } from '/topologyData.js';
import { showDashboard } from './nav.js';
// Visual Topology — interactive infrastructure graph

import { appState } from './state.js';
import { $, api, escapeHtml } from './core.js';
import { openCenter } from './fleet.js';
import { openInstanceDrawer } from './drawer.js';

let topologyData = { nodes: [], edges: [] };
let selectedNodeId = null;
let layoutCache = null;
let nodeSpacing = 1.2;
let autoFit = true;
let pan = { x: 0, y: 0 };
let zoom = 1;
let isPanning = false;
let lastPanPoint = { x: 0, y: 0 };
let svg = null;
let container = null;

// ─── Data Fetching ───
async function fetchTopology() {
  if (!appState.currentServer) return { nodes: [], edges: [] };

  try {
    const serverId = appState.currentServer;
    const { instances, networks, loadbalancers: lbs, forwards, errors } = await loadTopologyData(api, serverId);
    if (appState.currentServer !== serverId) return topologyData;
    $('#topo-status').textContent = errors.length ? `Some data could not be loaded. ${errors.join('; ')}` : '';

    const nodes = [];
    const edges = [];

    // Networks as central hubs
    networks.forEach(n => {
      nodes.push({
        id: `net:${n.name}`,
        type: 'network',
        label: n.name,
        sublabel: `${n.type}${n.managed ? ' · managed' : ''}`,
        icon: '🌐',
        color: '#3b82f6',
        data: n,
      });
    });

    // Instances connected to their networks
    instances.forEach(i => {
      const nodeId = `inst:${i.name}`;
      nodes.push({
        id: nodeId,
        type: 'instance',
        label: i.name,
        sublabel: `${i.type} · ${i.status}`,
        icon: i.type === 'container' ? '📦' : '🖥️',
        color: i.status === 'Running' ? '#22c55e' : '#ef4444',
        data: i,
      });
      // Connect to networks
      (i.nics || []).forEach(nic => {
        if (nic.network || nic.parent) {
          edges.push({ source: `net:${nic.network || nic.parent}`, target: nodeId, type: 'nic' });
        }
      });
    });

    // Load Balancers connected to their network
    lbs.forEach(l => {
      const nodeId = `lb:${l.name}`;
      nodes.push({
        id: nodeId,
        type: 'loadbalancer',
        label: l.name,
        sublabel: `${l.templateId} · ${l.network}`,
        icon: '🔷',
        color: '#8b5cf6',
        data: l,
      });
      edges.push({ source: `net:${l.network}`, target: nodeId, type: 'lb' });
      // Backends
      (l.backends || []).forEach(b => {
        b.targets?.forEach(t => {
          edges.push({ source: nodeId, target: `inst:${t}`, type: 'backend' });
        });
      });
    });

    // Forwards connected to their network
    forwards.forEach(f => {
      const nodeId = `fwd:${f.name}`;
      nodes.push({
        id: nodeId,
        type: 'forward',
        label: f.listenAddress || `${f.network}:${f.listenPort}`,
        sublabel: `${f.listenPort}→${f.targetPort} (${f.protocol})`,
        icon: '🔀',
        color: '#f59e0b',
        data: f,
      });
      edges.push({ source: `net:${f.network}`, target: nodeId, type: 'forward' });
      const target = f.targetInstance || instances.find(i => i.ipv4 === f.targetAddress)?.name;
      if (target) edges.push({ source: nodeId, target: `inst:${target}`, type: 'target' });
    });

    topologyData = { nodes, edges };
    return topologyData;
  } catch (e) {
    topologyData = { nodes: [], edges: [] };
    $('#topo-status').textContent = `Unable to load topology: ${e.message}`;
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
  const nodeMap = new Map(layouted.map(n => [n.id, n]));

  // Clear
  svg.innerHTML = '';

  // Defs
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `
    <marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
      <path d="M0,0 L0,6 L9,3 z" fill="currentColor" />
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
    line.setAttribute('x1', source.x);
    line.setAttribute('y1', source.y);
    line.setAttribute('x2', target.x);
    line.setAttribute('y2', target.y);
    line.classList.add('topo-edge', `topo-edge-${e.type}`);
    if (e.type === 'backend' || e.type === 'target') {
      line.setAttribute('marker-end', 'url(#arrow)');
    }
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
    g.style.transform = `translate(${n.x}px, ${n.y}px)`;

    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `${n.label} — ${n.sublabel}`;
    g.appendChild(title);

    // Circle
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('r', '28');
    circle.setAttribute('fill', n.color);
    circle.setAttribute('stroke', 'var(--bg)');
    circle.setAttribute('stroke-width', '2');
    if (n.id === selectedNodeId) circle.setAttribute('filter', 'url(#glow)');
    g.appendChild(circle);

    // Icon
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'central');
    text.setAttribute('font-size', '20');
    text.textContent = n.icon;
    g.appendChild(text);

    // Label
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('x', '0');
    label.setAttribute('y', '42');
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', '11');
    label.setAttribute('fill', 'var(--text)');
    label.setAttribute('class', 'topo-label');
    label.textContent = topologyLabel(n.label);
    g.appendChild(label);

    // Sublabel
    const sub = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    sub.setAttribute('x', '0');
    sub.setAttribute('y', '56');
    sub.setAttribute('text-anchor', 'middle');
    sub.setAttribute('font-size', '9');
    sub.setAttribute('fill', 'var(--muted)');
    sub.setAttribute('class', 'topo-sublabel');
    sub.textContent = topologyLabel(n.sublabel, 36);
    g.appendChild(sub);

    // Click handler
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
  updateSidebar();
}

function updateSidebar() {
  const sidebar = $('#topo-sidebar');
  if (!sidebar) return;
  if (!selectedNodeId) {
    sidebar.innerHTML = '<p class="topo-sidebar-empty">Click a node to see details</p>';
    return;
  }
  const node = topologyData.nodes.find(n => n.id === selectedNodeId);
  if (!node) return;
  sidebar.innerHTML = `
    <div class="topo-sidebar-head">
      <span class="topo-sidebar-icon">${node.icon}</span>
      <div>
        <strong>${escapeHtml(node.label)}</strong>
        <span class="topo-sidebar-type">${node.type}</span>
      </div>
    </div>
    <div class="topo-sidebar-detail">${escapeHtml(node.sublabel)}</div>
    ${node.data ? Object.entries(node.data).filter(([k]) => !['nics', 'backends', 'profiles'].includes(k)).map(([k, v]) => `
      <div class="topo-sidebar-row"><span class="topo-sidebar-key">${k}</span><span>${escapeHtml(String(v))}</span></div>
    `).join('') : ''}
    <div class="topo-sidebar-actions">
      ${node.type === 'instance' ? `<button class="primary" data-action="instance:open">Open Instance</button>` : ''}
      ${node.type === 'network' ? `<button class="primary" data-action="network:open">Open Network</button>` : ''}
      ${node.type === 'loadbalancer' ? `<button class="primary" data-action="lb:open">Open LB</button>` : ''}
      ${node.type === 'forward' ? `<button class="primary" data-action="forward:open">Open Forward</button>` : ''}
    </div>
  `;
  sidebar.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.action;
      if (action === 'instance:open') {
        const instance = appState.currentInstances.find(item => item.name === node.data.name) || node.data;
        openInstanceDrawer(instance);
      }
      else if (action === 'network:open') openCenter('networks');
      else if (action === 'lb:open') openCenter('loadbalancers');
      else if (action === 'forward:open') openCenter('forwards');
    });
  });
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
    if (appState.activeCenter !== 'topology' || !$('#center-overview').classList.contains('active')) return;
    if (e.target.closest('input, select, textarea, [contenteditable]')) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomView(1.25); }
    if (e.key === '-') { e.preventDefault(); zoomView(0.8); }
    if (e.key === '0' || e.key === 'r') { e.preventDefault(); resetView(); }
    if (e.key === 'Escape' && selectedNodeId) { selectedNodeId = null; $('#topo-focus').disabled = true; renderTopology(); updateSidebar(); }
  });
}

function resetView() { fitView(); }

// ─── Public API ───
export async function openTopology() {
  return openCenter('topology');
}

export async function loadTopologyBoard() {
  $('#center-overview').prepend($('#topology-view'));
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
    await fetchTopology();
    renderTopology();
    fitView();
    $('#topo-focus').disabled = true;
    updateSidebar();
  } finally {
    $('#topo-loading').classList.add('hidden');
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
  $('#topo-reset')?.addEventListener('click', resetView);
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