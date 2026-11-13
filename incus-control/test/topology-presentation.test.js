import test from 'node:test';
import assert from 'node:assert/strict';
import { topologyEdgeEndpoints, topologyNodeSize } from '../public/topologyPresentation.js';

test('dependency arrows stop outside card borders in every direction', () => {
  const source = { x: 0, y: 0 };
  for (const target of [{ x: 400, y: 0 }, { x: -400, y: 0 }, { x: 0, y: 300 }, { x: 0, y: -300 }, { x: 400, y: 300 }]) {
    const edge = topologyEdgeEndpoints(source, target);
    assert.ok(edge);
    const outside = (x, y, node) => Math.abs(x - node.x) > topologyNodeSize.width / 2 || Math.abs(y - node.y) > topologyNodeSize.height / 2;
    assert.ok(outside(edge.x1, edge.y1, source), 'line starts outside the prerequisite card');
    assert.ok(outside(edge.x2, edge.y2, target), 'arrow ends outside the consumer card');
    assert.ok(Math.hypot(target.x - edge.x2, target.y - edge.y2) < Math.hypot(target.x - edge.x1, target.y - edge.y1), 'arrow points toward the consumer');
    assert.ok(Math.abs(edge.x1 * target.y - edge.y1 * target.x) < 1e-8, 'line follows the center-to-center direction');
  }
});

test('coincident and overlapping nodes do not produce reversed or invalid arrows', () => {
  assert.equal(topologyEdgeEndpoints({ x: 0, y: 0 }, { x: 0, y: 0 }), null);
  assert.equal(topologyEdgeEndpoints({ x: 0, y: 0 }, { x: 10, y: 20 }), null);
});
