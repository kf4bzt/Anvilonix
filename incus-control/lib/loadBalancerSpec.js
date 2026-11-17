// Load balancer spec, HAProxy rendering and health parsing. Pure functions: the routes
// handle Incus. The rendered file is the only thing written into the balancer, and its
// SHA-256 is the configuration revision.
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

export const LB_LABEL = 'user.anvilonix.loadbalancer';
export const LB_IMAGE = 'debian/12/cloud';
const NAME_RE = /^[A-Za-z][A-Za-z0-9-]{0,62}$/;
const NETWORK_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const FRONTEND_RE = /^[a-z][a-z0-9-]{0,30}$/;
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode, expose: true }); };
const port = (v, what) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 65535) fail(`${what} must be a port between 1 and 65535`); return n; };

export function validateLoadBalancer(input = {}, { requireName = true } = {}) {
  const spec = {};
  if (requireName) {
    if (typeof input.name !== 'string' || !NAME_RE.test(input.name)) fail('Name must start with a letter and use letters, digits or hyphens (at most 63)');
    if (typeof input.network !== 'string' || !NETWORK_RE.test(input.network)) fail('Choose a network');
    if (input.ipv4 !== undefined && input.ipv4 !== null && input.ipv4 !== '' && isIP(String(input.ipv4)) !== 4) fail('Static address must be an IPv4 address');
    Object.assign(spec, { name: input.name, network: input.network, ipv4: input.ipv4 || null });
  }
  if (!Array.isArray(input.frontends) || !input.frontends.length || input.frontends.length > 20) fail('Add 1–20 frontends');
  const ports = new Set(), names = new Set();
  spec.frontends = input.frontends.map((f, i) => {
    const label = `Frontend ${i + 1}`;
    if (typeof f?.name !== 'string' || !FRONTEND_RE.test(f.name)) fail(`${label}: name must be lowercase letters, digits or hyphens`);
    if (names.has(f.name)) fail(`${label}: frontend names must be unique`); names.add(f.name);
    if (!['http', 'tcp'].includes(f.mode)) fail(`${label}: mode must be http or tcp`);
    const listenPort = port(f.listenPort, `${label} listen port`);
    if (ports.has(listenPort)) fail(`${label}: listen port ${listenPort} is already used`); ports.add(listenPort);
    const balance = f.balance ?? 'roundrobin';
    if (!['roundrobin', 'leastconn', 'source'].includes(balance)) fail(`${label}: balance must be roundrobin, leastconn or source`);
    const hc = f.healthCheck ?? { type: 'tcp', intervalSeconds: 5 };
    if (!['http', 'tcp', 'none'].includes(hc.type)) fail(`${label}: health check must be http, tcp or none`);
    const intervalSeconds = hc.type === 'none' ? null : Number(hc.intervalSeconds ?? 5);
    if (intervalSeconds !== null && (!Number.isInteger(intervalSeconds) || intervalSeconds < 2 || intervalSeconds > 60)) fail(`${label}: health check interval must be 2–60 seconds`);
    const path = hc.type === 'http' ? (hc.path ?? '/') : null;
    if (path !== null && (typeof path !== 'string' || !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,199}$/.test(path))) fail(`${label}: health check path must start with / and contain no spaces`);
    if (!Array.isArray(f.backends) || !f.backends.length || f.backends.length > 50) fail(`${label}: add 1–50 backends`);
    const seen = new Set();
    const backends = f.backends.map((b, j) => {
      const what = `${label} backend ${j + 1}`;
      if (!isIP(String(b?.address ?? ''))) fail(`${what}: address must be an IPv4 or IPv6 address`);
      const backendPort = port(b.port, `${what} port`), weight = b.weight === undefined ? 100 : Number(b.weight);
      if (!Number.isInteger(weight) || weight < 1 || weight > 256) fail(`${what}: weight must be 1–256`);
      const key = `${b.address}:${backendPort}`; if (seen.has(key)) fail(`${what}: ${key} is listed twice`); seen.add(key);
      return { address: String(b.address), port: backendPort, weight };
    });
    return { name: f.name, mode: f.mode, listenPort, balance, healthCheck: { type: hc.type, path, intervalSeconds }, backends };
  });
  return spec;
}

const serverAddress = (b) => (isIP(b.address) === 6 ? `ipv6@${b.address}:${b.port}` : `${b.address}:${b.port}`);
function body(spec) {
  const lines = ['global', '  log /dev/log local0', '  stats socket /run/haproxy/admin.sock mode 660 level operator', '  maxconn 4096', '',
    'defaults', '  log global', '  timeout connect 5s', '  timeout client 60s', '  timeout server 60s', ''];
  for (const f of spec.frontends) {
    lines.push(`frontend fe_${f.name}`, `  bind :${f.listenPort}`, `  mode ${f.mode}`, ...(f.mode === 'http' ? ['  option forwardfor'] : []), `  default_backend be_${f.name}`, '');
    lines.push(`backend be_${f.name}`, `  mode ${f.mode}`, `  balance ${f.balance}`);
    if (f.healthCheck.type === 'http') lines.push(`  option httpchk GET ${f.healthCheck.path}`);
    const check = f.healthCheck.type === 'none' ? '' : ` check inter ${f.healthCheck.intervalSeconds}s`;
    f.backends.forEach((b, i) => lines.push(`  server s${i + 1} ${serverAddress(b)} weight ${b.weight}${check}`));
    lines.push('');
  }
  return lines.join('\n');
}
export function renderHaproxyConfig(spec) {
  const content = body(spec), revision = createHash('sha256').update(content).digest('hex');
  return { revision, config: `# anvilonix-revision ${revision}\n# Generated by Anvilonix. Changes made inside this container are replaced on the next apply.\n${content}` };
}
export const revisionOf = (text) => (String(text || '').match(/^# anvilonix-revision ([a-f0-9]{64})$/m) || [])[1] || null;

export function cloudInitFor(rendered) {
  return ['#cloud-config', 'package_update: true', 'packages:', '  - haproxy', '  - socat', 'write_files:', '  - path: /etc/anvilonix/haproxy.cfg', '    permissions: "0644"', '    encoding: b64',
    `    content: ${Buffer.from(rendered.config).toString('base64')}`,
    'runcmd:', '  - [sh, -c, "haproxy -c -f /etc/anvilonix/haproxy.cfg && install -m 0644 /etc/anvilonix/haproxy.cfg /etc/haproxy/haproxy.cfg && systemctl enable haproxy && systemctl restart haproxy"]', ''].join('\n');
}

export function instanceSpec(spec, rendered) {
  return {
    name: spec.name, type: 'container',
    source: { type: 'image', alias: LB_IMAGE, server: 'https://images.linuxcontainers.org', protocol: 'simplestreams', mode: 'pull' },
    config: { 'limits.cpu': '1', 'limits.memory': '256MiB', 'cloud-init.user-data': cloudInitFor(rendered), [LB_LABEL]: spec.name },
    devices: { eth0: { type: 'nic', network: spec.network, name: 'eth0', ...(spec.ipv4 ? { 'ipv4.address': spec.ipv4 } : {}) } },
    profiles: ['default'],
  };
}

// Fixed guest commands; only the base64 payload produced by renderHaproxyConfig varies.
export const applyCommands = (rendered) => ({
  write: ['sh', '-c', 'umask 022; printf %s "$1" | base64 -d > /etc/haproxy/haproxy.cfg.new', 'sh', Buffer.from(rendered.config).toString('base64')],
  validate: ['sh', '-c', 'haproxy -c -f /etc/haproxy/haproxy.cfg.new 2>&1'],
  activate: ['sh', '-c', 'mv /etc/haproxy/haproxy.cfg.new /etc/haproxy/haproxy.cfg && systemctl reload haproxy'],
});
export const statusCommands = {
  cloudInit: ['cloud-init', 'status'],
  revision: ['head', '-n', '1', '/etc/haproxy/haproxy.cfg'],
  stats: ['sh', '-c', 'echo "show stat" | socat stdio /run/haproxy/admin.sock'],
};

// `show stat` CSV -> per-frontend backend health, in backend order (servers are s1..sN).
export function parseStats(csv, spec) {
  const lines = String(csv || '').split('\n').filter(Boolean);
  if (!lines.length || !lines[0].startsWith('# ')) return null;
  const header = lines[0].slice(2).split(','), col = (name) => header.indexOf(name);
  const [px, sv, st, check] = [col('pxname'), col('svname'), col('status'), col('check_status')];
  if (px < 0 || sv < 0 || st < 0) return null;
  const rows = lines.slice(1).map((l) => l.split(','));
  return spec.frontends.map((f) => ({ frontend: f.name, backends: f.backends.map((b, i) => {
    const row = rows.find((r) => r[px] === `be_${f.name}` && r[sv] === `s${i + 1}`);
    const raw = row ? row[st] : '', word = raw.split(' ')[0];
    const status = raw.startsWith('no check') ? 'no check' : ['UP', 'DOWN', 'MAINT', 'NOLB', 'DRAIN'].includes(word) ? word : 'unknown';
    return { address: b.address, port: b.port, status, check: row && check >= 0 ? row[check] : '' };
  }) }));
}

// Topology keeps its { backends: [{ targets }] } shape for both record generations.
export function topologyBackends(lb) {
  if (Array.isArray(lb.frontends)) return lb.frontends.map((f) => ({ targets: (f.backends || []).map((b) => b.address) }));
  return (lb.backends || []).map((b) => ({ targets: b.targets || [] }));
}
