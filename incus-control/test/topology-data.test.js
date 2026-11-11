import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { loadTopologyData } from '../public/topologyData.js';
import { topologyLabel } from '../public/topologyLayout.js';

test('failed optional request leaves instances and networks available', async () => {
  const result = await loadTopologyData(async (_method, path) => {
    if (path.endsWith('/forwards')) throw new Error('Forward API unavailable');
    if (path.endsWith('/instances')) return [{ name: 'web' }];
    if (path.endsWith('/networks')) return [{ name: 'br0' }];
    return [];
  }, 'server');
  assert.equal(result.instances[0].name, 'web');
  assert.equal(result.networks[0].name, 'br0');
  assert.deepEqual(result.forwards, []);
  assert.deepEqual(result.errors, ['forwards: Forward API unavailable']);
});

test('malformed responses are reported instead of breaking graph construction', async () => {
  const result = await loadTopologyData(async () => ({}), 'server');
  assert.equal(result.errors.length, 4);
  assert.deepEqual(result.instances, []);
});

test('requests carry a timeout signal and encoded server ID', async () => {
  const paths = [];
  await loadTopologyData(async (_method, path, _body, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    paths.push(path);
    return [];
  }, 'a/b');
  assert.ok(paths.every(path => path.startsWith('/api/servers/a%2Fb/')));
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
    svg, container: { getBoundingClientRect: () => dimensions },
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
      querySelectorAll: () => [{ dataset: { action: 'instance:open' },
        addEventListener: (_event, handler) => { click = handler; } }],
    };
    const selected = { name: 'chosen-vm', category: 'vm', status: 'Running' };
    const latest = { ...selected, status: 'Stopped' };
    let opened;
    const context = {
      $: () => sidebar, selectedNodeId: 'inst:chosen-vm',
      topologyData: { nodes: [{ id: 'inst:chosen-vm', type: 'instance',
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
