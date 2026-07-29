// Incus instance names must be valid hostnames: start with a letter, then letters/digits/hyphens, <= 63 chars.
export const INSTANCE_NAME_RE = /^[a-zA-Z][a-zA-Z0-9-]{0,62}$/;

export function isValidInstanceName(name) {
  return typeof name === 'string' && INSTANCE_NAME_RE.test(name);
}

// Cluster member names are RFC-1123 hostnames — like instance names but MAY start with a digit.
export const MEMBER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/;

export function isValidMemberName(name) {
  return typeof name === 'string' && MEMBER_NAME_RE.test(name);
}

// A bare host:port (no scheme, no path) — e.g. cluster.https_address. Rejects full URLs.
export function isValidHostPort(value) {
  if (typeof value !== 'string') return false;
  const m = value.match(/^([A-Za-z0-9.-]+):(\d{1,5})$/);
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 65535;
}
