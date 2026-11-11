import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { loadTopologyData } from '../public/topologyData.js';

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
    classList: { add() {} }, addEventListener() {},
    setAttribute(name, value) { this.attrs[name] = value; },
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  });
  const svg = element();
  const context = {
    svg, container: { getBoundingClientRect: () => ({ width: 800, height: 600 }) },
    topologyData: { nodes: [{ id: 'n', label: 'web', type: 'instance', x: 200, y: 200 }], edges: [] },
    layoutForce: nodes => nodes, selectedNodeId: null, hoveredNodeId: null,
    document: { createElementNS: element }, pan: { x: 25, y: 40 }, zoom: 2,
  };
  const render = source.slice(source.indexOf('function renderTopology()'), source.indexOf('function selectNode('));
  vm.runInNewContext(render + '\nrenderTopology();', context);
  assert.equal(svg.attrs.viewBox, '0 0 800 600');
  const content = svg.children[1];
  assert.equal(content.attrs.transform, 'translate(25, 40) scale(2)');
  assert.equal(content.children.length, 2);
  assert.equal(content.children[1].children.length, 1);
  context.topologyData.nodes = [];
  context.$ = () => ({ textContent: '' });
  vm.runInNewContext('renderTopology();', context);
  assert.equal(svg.children.length, 0);
});
