// Shared by the deployment API and browser. Ports refer to the actual deployed
// mapping, never the template's default host port.
export function resolveAppAccess(access, ports, hostname) {
  if (!access || !['http', 'https'].includes(access.scheme)) return null;
  if (access.target === 'instance') return { ...access, hostPort: access.containerPort, ...(hostname ? { hostname } : {}) };
  const mapping = (ports || []).find(p => Number(p.container) === access.containerPort && (p.protocol || 'tcp') === 'tcp');
  const hostPort = Number(mapping?.host);
  if (!Number.isInteger(hostPort) || hostPort < 1 || hostPort > 65535) return null;
  return { ...access, hostPort };
}
export function appUrl(deployment, server) {
  if (!['created', 'deployed'].includes(deployment.status)) return null;
  if (deployment.instanceStatus && deployment.instanceStatus.toLowerCase() !== 'running') return null;
  const access = deployment.appAccess;
  if (!access || !['http', 'https'].includes(access.scheme) || !Number.isInteger(access.hostPort) || access.hostPort < 1 || access.hostPort > 65535) return null;
  try {
    let hostname;
    if (access.target === 'instance') {
      hostname = access.hostname;
      if (typeof hostname !== 'string' || hostname.length > 253 || !/^[a-zA-Z0-9.-]+$/.test(hostname)) return null;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
        const octets = hostname.split('.').map(Number);
        if (octets.some(n => n > 255) || [0, 127].includes(octets[0]) || octets[0] >= 224 || (octets[0] === 169 && octets[1] === 254)) return null;
      } else if (!/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(hostname)) return null;
    } else {
      const host = new URL(server?.apiUrl);
      if (!['http:', 'https:'].includes(host.protocol)) return null;
      hostname = host.hostname;
    }
    const base = new URL(`${access.scheme}://${hostname}:${access.hostPort}/`);
    const url = new URL(access.path || '/', base);
    if (url.origin !== base.origin || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}
