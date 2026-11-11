import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutTopology, fitTopology, zoomTopology, topologyLabel } from '../public/topologyLayout.js';

const nodes = Array.from({ length: 40 }, (_, index) => ({ id: `instance:${index}`,
  label: `long-workload-name-${index}`, sublabel: 'virtual-machine · Running' }));
const edges = nodes.slice(1).map(node => ({ source: nodes[0].id, target: node.id }));

test('dense graph gives nodes and labels their own space instead of clamping them into a viewport', () => {
  const layout = layoutTopology(nodes, edges);
  for (let i = 0; i < layout.length; i++) {
    assert.ok(Number.isFinite(layout[i].x) && Number.isFinite(layout[i].y));
    for (let j = i + 1; j < layout.length; j++) {
      assert.ok(Math.abs(layout[i].x - layout[j].x) >= 180 || Math.abs(layout[i].y - layout[j].y) >= 132,
        `labels overlap: ${layout[i].id}, ${layout[j].id}`);
    }
  }
  assert.ok(Math.max(...layout.map(node => node.x)) - Math.min(...layout.map(node => node.x)) > 800);
  assert.deepEqual(layoutTopology(nodes, edges), layout, 'layout must be repeatable');
});

test('Fit all includes every node and its label in a small viewport', () => {
  const layout = layoutTopology(nodes, edges);
  const { zoom, pan } = fitTopology(layout, 640, 400);
  for (const node of layout) {
    const x = node.x * zoom + pan.x, y = node.y * zoom + pan.y;
    assert.ok(x - 100 * zoom >= 0 && x + 100 * zoom <= 640);
    assert.ok(y - 66 * zoom >= 0 && y + 66 * zoom <= 400);
  }
  assert.ok(zoom < 1);
});

test('zoom moves the camera around the pointer without changing its world point', () => {
  const camera = { zoom: 0.7, pan: { x: 150, y: 75 } };
  const pointer = { x: 350, y: 220 };
  const world = { x: (pointer.x - camera.pan.x) / camera.zoom, y: (pointer.y - camera.pan.y) / camera.zoom };
  const closer = zoomTopology(camera, 1.25, pointer);
  assert.ok(closer.zoom > camera.zoom);
  assert.ok(Math.abs(world.x * closer.zoom + closer.pan.x - pointer.x) < 1e-8);
  assert.ok(Math.abs(world.y * closer.zoom + closer.pan.y - pointer.y) < 1e-8);
  const farther = zoomTopology(closer, 0.8, pointer);
  assert.ok(Math.abs(farther.zoom - camera.zoom) < 1e-8);
  assert.ok(Math.abs(farther.pan.x - camera.pan.x) < 1e-8);
});

test('single nodes, empty graphs, disconnected nodes and missing link endpoints remain usable', () => {
  assert.deepEqual(layoutTopology([], []), []);
  assert.equal(fitTopology([], 640, 400).zoom, 1);
  const layout = layoutTopology(nodes.slice(0, 3), [{ source: nodes[0].id, target: 'missing' }]);
  assert.equal(layout.length, 3);
  assert.ok(layout.every(node => Number.isFinite(node.x)));
  assert.ok(fitTopology(layout.slice(0, 1), 640, 400).zoom <= 1);
  assert.equal(topologyLabel('x'.repeat(60)).length, 32);
});
