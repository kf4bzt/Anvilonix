// Pure audit helpers: classify a mutating request into a semantic event.
// No I/O — consumed by the audit middleware in server.js, unit-tested here.

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isAuditable(method, path) {
  if (!MUTATING.has(method)) return false;
  return path === '/login' || path === '/logout' || path.startsWith('/api/');
}

const S = '([^/]+)'; // one path segment
// Ordered rules; first match wins. action(method, match) -> string.
const RULES = [
  { re: /^\/login$/, type: 'auth', action: () => 'auth.login' },
  { re: /^\/logout$/, type: 'auth', action: () => 'auth.logout' },

  { re: /^\/api\/servers$/, type: 'server', action: () => 'server.add' },
  { re: new RegExp(`^/api/servers/${S}$`), type: 'server', action: (m) => (m === 'DELETE' ? 'server.remove' : 'server.update'), resource: (x) => x[1] },

  { re: /^\/api\/users$/, type: 'user', action: () => 'user.create' },
  { re: new RegExp(`^/api/users/${S}$`), type: 'user', action: (m) => (m === 'DELETE' ? 'user.delete' : 'user.update'), resource: (x) => x[1] },

  { re: new RegExp(`^/api/servers/${S}/instances$`), type: 'instance', action: () => 'instance.create', serverId: (x) => x[1] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/action$`), type: 'instance', action: () => 'instance.action', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/config$`), type: 'instance', action: () => 'instance.config', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/ports`), type: 'instance', action: () => 'instance.ports', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/nics`), type: 'instance', action: () => 'instance.nics', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/profiles$`), type: 'instance', action: () => 'instance.profiles', serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}/snapshots`), type: 'snapshot', action: (m) => (m === 'DELETE' ? 'snapshot.delete' : m === 'PUT' ? 'snapshot.restore' : 'snapshot.create'), serverId: (x) => x[1], resource: (x) => x[2] },
  { re: new RegExp(`^/api/servers/${S}/instances/${S}$`), type: 'instance', action: (m) => (m === 'DELETE' ? 'instance.delete' : 'instance.update'), serverId: (x) => x[1], resource: (x) => x[2] },

  { re: new RegExp(`^/api/servers/${S}/(profiles|networks|storage-pools)$`), type: 'resource', action: (m, x) => `resource.${x[2]}.create`, serverId: (x) => x[1] },
  { re: new RegExp(`^/api/servers/${S}/(profiles|networks|storage-pools)/${S}$`), type: 'resource', action: (m, x) => `resource.${x[2]}.${m === 'DELETE' ? 'delete' : 'update'}`, serverId: (x) => x[1], resource: (x) => x[3] },

  { re: new RegExp(`^/api/operations/recommendations/${S}$`), type: 'recommendation', action: () => 'recommendation.update', resource: (x) => x[1] },

  { re: /^\/api\/assistant\/actions\/([^/]+)\/approve$/, type: 'instance', action: () => 'instance.create.viaJarvis', resource: (x) => x[1] },
];

export function classifyAudit(method, path) {
  for (const rule of RULES) {
    const match = path.match(rule.re);
    if (match) {
      return {
        type: rule.type,
        action: rule.action(method, match),
        resource: rule.resource ? rule.resource(match) : undefined,
        serverId: rule.serverId ? rule.serverId(match) : undefined,
      };
    }
  }
  return { type: 'api', action: `${method} ${path}`, resource: undefined, serverId: undefined };
}

export function auditActor(req) {
  if (req.session && req.session.username) return req.session.username;
  if (req.path === '/login' && req.body && typeof req.body.username === 'string') return req.body.username;
  return 'anonymous';
}

export function buildAuditEntry(req, res, actor, classification) {
  return {
    type: classification.type,
    action: classification.action,
    resource: classification.resource,
    serverId: classification.serverId,
    path: req.path,
    method: req.method,
    status: res.statusCode,
    outcome: res.statusCode < 400 ? 'success' : 'failure',
    username: actor,
    role: (req.session && req.session.role) || null,
  };
}
