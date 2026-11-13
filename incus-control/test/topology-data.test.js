import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { loadTopologyData } from '../public/topologyData.js';
import { topologyDependencies } from '../public/topologyGraph.js';
import { topologyLabel } from '../public/topologyLayout.js';
import { topologyNodeSize, topologyEdgeStyles, topologyEdgeEndpoints } from '../public/topologyPresentation.js';

const snapshot = () => ({ schemaVersion: 1, instances: [], networks: [], pools: [], members: [], loadbalancers: [], forwards: [], services: [], sources: { pools: { status: 'unavailable' } } });
test('loader preserves partial snapshot metadata', async () => {
  const data = snapshot(); data.instances.push({ name: 'web' });
  assert.equal(await loadTopologyData(async () => data, 'server'), data);
});
test('loader rejects malformed snapshots', async () => {
  await assert.rejects(loadTopologyData(async () => ({}), 'server'), /Invalid topology response/);
});
test('request carries a timeout signal and encoded server ID', async () => {
  await loadTopologyData(async (method, path, _body, { signal }) => {
    assert.equal(method, 'GET'); assert.equal(path, '/api/servers/a%2Fb/topology');
    assert.ok(signal instanceof AbortSignal); return snapshot();
  }, 'a/b');
});

const source = await readFile(new URL('../public/ui/topology.js', import.meta.url), 'utf8');
test('renderer sizes SVG to the container and transforms nodes and links together', () => {
  const element = () => ({ children: [], attrs: {}, style: {}, dataset: {},
    classList: { add() {} }, listeners: {},
    addEventListener(type, listener) { this.listeners[type] = listener; },
    setAttribute(name, value) { this.attrs[name] = value; },
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  });
  const svg = element();
  let layoutCalls = 0;
  let dimensions = { width: 800, height: 600 };
  const context = {
    appState: { assistantEnabled: false }, $: () => ({ disabled: false, textContent: '' }),
    topologyNodeSize, topologyEdgeStyles, topologyEdgeEndpoints,
    showAlertSignals: false, impactMode: false, includeInferred: false, svg, container: { getBoundingClientRect: () => dimensions },
    topologyData: { nodes: [{ id: 'n', label: 'web', type: 'instance', x: 200, y: 200 }], edges: [] },
    layoutForce: nodes => { layoutCalls++; return nodes; }, selectedNodeId: null, layoutCache: null,
    document: { createElementNS: element }, pan: { x: 25, y: 40 }, zoom: 2,
  };
  context.topologyLabel = topologyLabel;
  context.displayedNodes = () => context.layoutCache.nodes;
  const render = source.slice(source.indexOf('function renderTopology()'), source.indexOf('function selectNode('));
  vm.runInNewContext(render + '\nrenderTopology();', context);
  assert.equal(svg.attrs.viewBox, '0 0 800 600');
  const content = svg.children[1];
  assert.equal(content.attrs.transform, 'translate(25, 40) scale(2)');
  assert.equal(content.children.length, 2);
  assert.equal(content.children[1].children.length, 1);
  const originalNode = content.children[1].children[0];
  const originalPosition = originalNode.style.transform;
  originalNode.listeners.mouseenter?.();
  originalNode.listeners.mouseleave?.();
  assert.equal(svg.children[1].children[1].children[0], originalNode,
    'hover must keep the node under the pointer until click');
  context.selectedNodeId = 'n';
  context.pan = { x: 50, y: 60 };
  context.zoom = 1.5;
  vm.runInNewContext('renderTopology();', context);
  assert.equal(layoutCalls, 1, 'selection and viewport changes must not rerun layout');
  assert.equal(svg.children[1].children[1].children[0].style.transform, originalPosition);
  dimensions = { width: 900, height: 600 };
  vm.runInNewContext('renderTopology();', context);
  assert.equal(layoutCalls, 1, 'resizing changes the camera without moving nodes');
  context.topologyData = { ...context.topologyData };
  vm.runInNewContext('renderTopology();', context);
  assert.equal(layoutCalls, 2, 'new infrastructure data must update layout');
  context.topologyData.nodes = [];
  context.$ = () => ({ textContent: '' });
  vm.runInNewContext('renderTopology();', context);
  assert.equal(svg.children.length, 0);
});


for (const useSnapshot of [false, true]) {
  test(`Open Instance opens the selected node's drawer (${useSnapshot ? 'current snapshot' : 'topology data'})`, () => {
    let click;
    const sidebar = {
      querySelectorAll: selector => selector === '[data-topology-select]' ? [] : [{ dataset: { action: 'instance:open' },
        addEventListener: (_event, handler) => { click = handler; } }],
    };
    const selected = { name: 'chosen-vm', category: 'vm', status: 'Running' };
    const latest = { ...selected, status: 'Stopped' };
    let opened;
    const context = {
      confidenceByInstance: new Map(),
      topologyAlertDetails: () => '', alertModel: {}, topologyAlerts: {}, topologyDependencies, includeInferred: false, $: () => sidebar, selectedNodeId: 'inst:chosen-vm',
      topologyData: { edges: [], nodes: [{ id: 'inst:chosen-vm', type: 'instance',
        label: selected.name, sublabel: selected.status, data: selected }] },
      appState: { currentInstances: [{ name: 'other' }, ...(useSnapshot ? [latest] : [])] },
      escapeHtml: value => String(value),
      openInstanceDrawer: instance => { opened = instance; },
      openCenter: () => { assert.fail('Open Instance must open details without navigating away'); },
    };
    const sidebarSource = source.slice(source.indexOf('function updateSidebar()'), source.indexOf('// ─── Pan/Zoom'));
    vm.runInNewContext(sidebarSource + '\nupdateSidebar();', context);
    click();
    assert.equal(opened, useSnapshot ? latest : selected);
  });
}

test('a late refresh cannot replace a newer topology snapshot', async () => {
  const pending = [];
  const jump = { replaceChildren() {}, append() {} };
  const context = {
    appState: { currentServer: 'server', activeCenter: 'topology' }, topologyRequest: 1, topologyData: { nodes: [], edges: [] },
    loadTopologyAlertContext: async () => ({ status: 'unavailable', items: [] }), mapTopologyAlerts: () => ({}), updateTopologyHealth: () => {}, topologySignalSummary: () => '',
    api: () => {}, loadTopologyData: () => new Promise(resolve => pending.push(resolve)),
    buildTopologyGraph: data => ({ nodes: [], edges: [], warnings: [], marker: data.marker }),
    $: selector => selector === '#topo-node-jump' ? jump : { textContent: '' },
    document: { createElement: () => ({}) },
  };
  const fetchSource = source.slice(source.indexOf('async function fetchTopology('), source.indexOf('// The layout'));
  vm.runInNewContext(fetchSource, context);
  const first = context.fetchTopology(1);
  context.topologyRequest = 2;
  const second = context.fetchTopology(2);
  pending[1]({ ...snapshot(), generatedAt: new Date().toISOString(), marker: 'new' }); await second;
  pending[0]({ ...snapshot(), generatedAt: new Date().toISOString(), marker: 'old' }); await first;
  assert.equal(context.topologyData.marker, 'new');
});
