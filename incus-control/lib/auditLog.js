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

  // Settings changed through the Dashboard, named for its activity log.
  { re: /^\/api\/alert-config$/, type: 'alerts', action: () => 'alerts.config.update' },
  { re: /^\/api\/alert-config\/test$/, type: 'alerts', action: () => 'alerts.webhook.test' },
  { re: /^\/api\/alert-config\/digest\/send-now$/, type: 'alerts', action: () => 'alerts.digest.send' },
  { re: new RegExp(`^/api/alerts/${S}/ack$`), type: 'alerts', action: () => 'alerts.ack', resource: (x) => { try { return decodeURIComponent(x[1]); } catch { return x[1]; } } },
  { re: /^\/api\/notifications$/, type: 'alerts', action: () => 'notification.send' },
  { re: /^\/api\/tokens$/, type: 'token', action: () => 'token.create' },
  { re: new RegExp(`^/api/tokens/${S}$`), type: 'token', action: () => 'token.revoke', resource: (x) => x[1] },
  { re: /^\/api\/maintenance$/, type: 'maintenance', action: () => 'maintenance.create' },
  { re: new RegExp(`^/api/maintenance/${S}/end$`), type: 'maintenance', action: () => 'maintenance.end', resource: (x) => x[1] },
  { re: /^\/api\/push\/devices$/, type: 'push', action: () => 'push.device.save' },
  { re: new RegExp(`^/api/push/devices/${S}/test$`), type: 'push', action: () => 'push.device.test', resource: (x) => x[1] },
  { re: new RegExp(`^/api/push/devices/${S}$`), type: 'push', action: () => 'push.device.remove', resource: (x) => x[1] },
  { re: /^\/api\/me\/password$/, type: 'auth', action: () => 'auth.password' },
  { re: /^\/api\/me\/2fa\/(setup|enable|disable)$/, type: 'auth', action: (m, x) => `auth.2fa.${x[1]}` },

  { re: new RegExp(`^/api/operations/recommendations/${S}$`), type: 'recommendation', action: () => 'recommendation.update', resource: (x) => x[1] },

  // Fallback only — used when the route handler couldn't resolve the ticket (e.g. it
  // had already expired), so the real action kind is never known here. When the ticket
  // does resolve, the handler sets req.jarvisAudit and buildAuditEntry prefers that.
  { re: /^\/api\/assistant\/actions\/([^/]+)\/approve$/, type: 'assistant', action: () => 'jarvis.action.unresolved', resource: (x) => x[1] },
];

// Maps a resolved pending-action ticket (see lib/wsTickets.js) or an approved GitOps drift
// item to an audit entry. Mirrors the per-kind branches lib/executeApprovedAction.js handles
// so an approved action is attributed to what it actually did, not a generic "create" label.
// `actionGitOps` is only set on the kinds GitOps can ever produce (create_instance,
// create_profile, update_instance_config, delete_instance, create_network,
// create_storage_pool) — any other kind always uses the Jarvis label regardless of `data.via`,
// since GitOps never issues those kinds.
const JARVIS_KIND_MAP = {
  create_backup: { type: 'backup', action: 'backup.create.viaJarvis', resource: (d) => d.instance },
  create_snapshot: { type: 'snapshot', action: 'snapshot.create.viaJarvis', resource: (d) => d.instance },
  delete_snapshot: { type: 'snapshot', action: 'snapshot.delete.viaJarvis', resource: (d) => d.instance },
  restore_snapshot: { type: 'snapshot', action: 'snapshot.restore.viaJarvis', resource: (d) => d.instance },
  start_instance: { type: 'instance', action: 'instance.action.viaJarvis', resource: (d) => d.instance },
  stop_instance: { type: 'instance', action: 'instance.action.viaJarvis', resource: (d) => d.instance },
  restart_instance: { type: 'instance', action: 'instance.action.viaJarvis', resource: (d) => d.instance },
  delete_instance: { type: 'instance', action: 'instance.delete.viaJarvis', actionGitOps: 'instance.delete.viaGitOps', resource: (d) => d.instance },
  set_instance_profiles: { type: 'instance', action: 'instance.profiles.viaJarvis', resource: (d) => d.instance },
  update_instance_config: { type: 'instance', action: 'instance.config.viaJarvis', actionGitOps: 'instance.config.viaGitOps', actionAutoGitOps: 'instance.config.autoGitOps', resource: (d) => d.instance },
  create_network: { type: 'resource', action: 'resource.networks.create.viaJarvis', actionGitOps: 'resource.networks.create.viaGitOps', resource: (d) => d.spec.name },
  create_storage_pool: { type: 'resource', action: 'resource.storage-pools.create.viaJarvis', actionGitOps: 'resource.storage-pools.create.viaGitOps', resource: (d) => d.spec.name },
  create_profile: { type: 'resource', action: 'resource.profiles.create.viaJarvis', actionGitOps: 'resource.profiles.create.viaGitOps', resource: (d) => d.spec.name },
  create_instance: { type: 'instance', action: 'instance.create.viaJarvis', actionGitOps: 'instance.create.viaGitOps', resource: (d) => d.spec.name },
  recreate_instance: { type: 'instance', action: 'instance.recreate.viaJarvis', resource: (d) => d.spec?.name },
  move_instance: { type: 'instance', action: 'instance.move.viaJarvis', resource: (d) => d.instance },
  evacuate_member: { type: 'cluster', action: 'cluster.member.evacuate.viaJarvis', resource: (d) => d.member },
  restore_member: { type: 'cluster', action: 'cluster.member.restore.viaJarvis', resource: (d) => d.member },
};

export function classifyJarvisAction(data) {
  const entry = JARVIS_KIND_MAP[data.kind] || JARVIS_KIND_MAP.create_instance;
  // `via: 'gitops-auto'` is only ever set by the reconciler's own auto-apply step (never
  // persisted on a stored drift item) — checked before the plain 'gitops' branch so an
  // auto-applied change gets its own honest, clearly-non-human action string. Only
  // update_instance_config has an `actionAutoGitOps` entry today; any other kind falls through
  // to its Jarvis/GitOps label regardless of `via`, since auto-apply can't produce them.
  const action = data.via === 'gitops-auto' && entry.actionAutoGitOps ? entry.actionAutoGitOps
    : data.via === 'gitops' && entry.actionGitOps ? entry.actionGitOps
    : entry.action;
  return { type: entry.type, action, resource: entry.resource(data), serverId: data.serverId };
}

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
  // A route handler that resolved a Jarvis pending-action ticket sets req.jarvisAudit
  // with the real action kind before responding — prefer it over the path-based guess.
  const c = req.jarvisAudit || classification;
  return {
    type: c.type,
    action: c.action,
    resource: c.resource,
    serverId: c.serverId,
    path: req.path,
    method: req.method,
    status: res.statusCode,
    outcome: res.statusCode < 400 ? 'success' : 'failure',
    username: actor,
    role: (req.session && req.session.role) || null,
  };
}
