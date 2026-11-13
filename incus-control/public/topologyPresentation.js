// Shared presentation contract for SVG and adapters in other graph renderers.
export const topologyEdgeStyles = Object.freeze({
  observed: { stroke: 'var(--primary)', strokeDasharray: 'none', opacity: 0.8 },
  declared: { stroke: 'var(--infrastructure)', strokeDasharray: '6 4', opacity: 0.8 },
  inferred: { stroke: 'var(--intelligence)', strokeDasharray: '2 4', opacity: 0.8 },
});

export const topologyNodeSize = Object.freeze({ width: 224, height: 96 });

// End arrows outside rectangular cards, including for diagonal relationships.
export function topologyEdgeEndpoints(source, target) {
  const dx = target.x - source.x, dy = target.y - source.y;
  if (!dx && !dy) return null;
  const distance = padding => Math.min(
    dx ? (topologyNodeSize.width / 2 + padding) / Math.abs(dx) : Infinity,
    dy ? (topologyNodeSize.height / 2 + padding) / Math.abs(dy) : Infinity,
  );
  const start = distance(2), end = distance(8);
  if (start + end >= 1) return null;
  return { x1: source.x + dx * start, y1: source.y + dy * start,
    x2: target.x - dx * end, y2: target.y - dy * end };
}
