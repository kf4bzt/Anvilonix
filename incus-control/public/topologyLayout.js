import { topologyNodeSize } from './topologyPresentation.js';

export function topologyLabel(value, limit = 32) {
  const text = String(value || '');
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function footprint(node) {
  return {
    width: Math.max(topologyNodeSize.width, topologyLabel(node.label).length * 7, topologyLabel(node.sublabel, 36).length * 6) + 24,
    height: 132,
  };
}

// Lay out in world coordinates, independent of the visible canvas. A crowded
// graph can extend beyond the viewport instead of being squeezed into its edges.
export function layoutTopology(nodes, edges) {
  const ordered = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const positioned = ordered.map((node, index) => {
    const angle = index * Math.PI * (3 - Math.sqrt(5));
    const radius = 125 * Math.sqrt(index + 1);
    return { ...node, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius,
      vx: 0, vy: 0, footprint: footprint(node) };
  });
  const byId = new Map(positioned.map(node => [node.id, node]));
  const links = edges.map(edge => [byId.get(edge.source), byId.get(edge.target)])
    .filter(([source, target]) => source && target && source !== target);
  const separate = () => {
    let overlaps = 0;
    for (let i = 0; i < positioned.length; i++) {
      for (let j = i + 1; j < positioned.length; j++) {
        const a = positioned[i], b = positioned[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const overlapX = (a.footprint.width + b.footprint.width) / 2 + 24 - Math.abs(dx);
        const overlapY = (a.footprint.height + b.footprint.height) / 2 + 24 - Math.abs(dy);
        if (overlapX <= 0 || overlapY <= 0) continue;
        overlaps++;
        if (overlapX < overlapY) {
          const shift = (overlapX / 2 + 0.5) * (dx < 0 ? -1 : 1);
          a.x -= shift; b.x += shift;
        } else {
          const shift = (overlapY / 2 + 0.5) * (dy < 0 ? -1 : 1);
          a.y -= shift; b.y += shift;
        }
      }
    }
    return overlaps;
  };
  for (let iteration = 0; iteration < 220; iteration++) {
    for (let i = 0; i < positioned.length; i++) {
      for (let j = i + 1; j < positioned.length; j++) {
        const a = positioned[i], b = positioned[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const distance = Math.hypot(dx, dy) || 1;
        const force = 24000 / (distance * distance + 100);
        const fx = dx / distance * force, fy = dy / distance * force;
        a.vx -= fx; a.vy -= fy; b.vx += fx; b.vy += fy;
      }
    }
    for (const [a, b] of links) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const distance = Math.hypot(dx, dy) || 1;
      const force = (distance - 250) * 0.012;
      const fx = dx / distance * force, fy = dy / distance * force;
      a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
    }
    for (const node of positioned) {
      node.vx = (node.vx - node.x * 0.0008) * 0.75;
      node.vy = (node.vy - node.y * 0.0008) * 0.75;
      node.x += node.vx; node.y += node.vy;
    }
    separate();
  }
  for (let pass = 0; pass < 100; pass++) {
    if (!separate()) break;
  }
  return positioned.map(({ vx: _vx, vy: _vy, footprint: _footprint, ...node }) => node);
}

export function fitTopology(nodes, width, height, padding = 48) {
  if (!nodes.length || width <= 0 || height <= 0) return { pan: { x: 0, y: 0 }, zoom: 1 };
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const node of nodes) {
    const box = footprint(node);
    left = Math.min(left, node.x - box.width / 2);
    right = Math.max(right, node.x + box.width / 2);
    top = Math.min(top, node.y - box.height / 2);
    bottom = Math.max(bottom, node.y + box.height / 2);
  }
  const zoom = Math.max(0.02, Math.min(1, Math.max(1, width - padding * 2) / (right - left),
    Math.max(1, height - padding * 2) / (bottom - top)));
  return { zoom, pan: { x: width / 2 - (left + right) / 2 * zoom, y: height / 2 - (top + bottom) / 2 * zoom } };
}

// Keep the world point under the pointer still while moving the camera.
export function zoomTopology({ pan, zoom }, factor, point) {
  const nextZoom = Math.min(4, Math.max(0.02, zoom * factor));
  const ratio = nextZoom / zoom;
  return { zoom: nextZoom, pan: {
    x: point.x - (point.x - pan.x) * ratio,
    y: point.y - (point.y - pan.y) * ratio,
  } };
}
