/**
 * Generate a deterministic SVG avatar/icon based on text and seed
 * Creates a simple colored badge with initials or a pattern
 */
export function generateIconSVG(text, seed) {
  // Create a consistent color based on text and seed
  const hash = simpleHash(text + (seed || ''));
  const color = getColorFromHash(hash);

  // Get initials from text
  const initials = text
    .split(/\s+/)
    .slice(0, 2)
    .map(word => word[0])
    .join('')
    .toUpperCase()
    .slice(0, 2) || '?';

  // Generate SVG
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="40" height="40">
      <defs>
        <linearGradient id="grad-${hash}" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" style="stop-color:${color};stop-opacity:1" />
          <stop offset="100%" style="stop-color:${shiftColor(color, -20)};stop-opacity:1" />
        </linearGradient>
      </defs>
      <circle cx="50" cy="50" r="50" fill="url(#grad-${hash})" />
      <text x="50" y="50" font-size="40" font-weight="bold" fill="white" text-anchor="middle" dominant-baseline="central" font-family="Arial, sans-serif">
        ${escapeXml(initials)}
      </text>
    </svg>
  `.trim();

  return svg;
}

/**
 * Simple hash function for deterministic color generation
 */
function simpleHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash);
}

/**
 * Generate a neon-like color based on hash
 */
function getColorFromHash(hash) {
  const neonColors = [
    '#00ffff', // cyan
    '#ff00ff', // magenta
    '#00ff00', // green
    '#ffff00', // yellow
    '#ff0080', // pink
    '#00ff80', // bright green
    '#ff8000', // orange
    '#0080ff', // blue
  ];
  return neonColors[hash % neonColors.length];
}

/**
 * Shift a color slightly darker for gradient
 */
function shiftColor(color, percent) {
  const num = parseInt(color.replace('#', ''), 16);
  const amt = Math.round(2.55 * percent);
  const R = Math.max(0, Math.min(255, (num >> 16) + amt));
  const G = Math.max(0, Math.min(255, (num >> 8 & 0x00FF) + amt));
  const B = Math.max(0, Math.min(255, (num & 0x0000FF) + amt));
  return '#' + (0x1000000 + R * 0x10000 + G * 0x100 + B).toString(16).slice(1);
}

/**
 * Escape XML special characters
 */
function escapeXml(str) {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
