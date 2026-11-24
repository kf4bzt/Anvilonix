// The activity log: one timeline of who changed what (Incus Control's audit trail, which
// includes everything done through this Dashboard), what alerts fired and cleared, and what
// Backups did (runs, cancels, schedule changes, recoveries). Each source is read separately;
// one that doesn't answer is reported, never hidden.
const text = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const when = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);

const LABELS = {
  'auth.login': 'Signed in', 'auth.logout': 'Signed out', 'auth.password': 'Changed their password',
  'auth.2fa.setup': 'Started two-factor setup', 'auth.2fa.enable': 'Turned on two-factor sign-in', 'auth.2fa.disable': 'Turned off two-factor sign-in',
  'server.add': 'Added an Incus connection', 'server.update': 'Changed an Incus connection', 'server.remove': 'Removed an Incus connection',
  'user.create': 'Created a user', 'user.update': 'Changed a user', 'user.delete': 'Deleted a user',
  'instance.create': 'Created an instance', 'instance.action': 'Started, stopped or restarted an instance', 'instance.config': 'Changed instance configuration',
  'instance.ports': 'Changed port forwards', 'instance.nics': 'Changed network interfaces', 'instance.profiles': 'Changed instance profiles',
  'instance.update': 'Changed an instance', 'instance.delete': 'Deleted an instance', 'instance.recreate': 'Recreated an instance', 'instance.move': 'Moved an instance',
  'snapshot.create': 'Took a snapshot', 'snapshot.delete': 'Deleted a snapshot', 'snapshot.restore': 'Restored a snapshot',
  'backup.create': 'Started a backup', 'cluster.member.evacuate': 'Evacuated a cluster member', 'cluster.member.restore': 'Restored a cluster member',
  'recommendation.update': 'Updated a recommendation',
  'alerts.config.update': 'Changed alert rules or notifications', 'alerts.webhook.test': 'Sent a test notification', 'alerts.digest.send': 'Sent the health digest',
  'alerts.ack': 'Acknowledged an alert', 'notification.send': 'Sent a notification',
  'token.create': 'Created an API token', 'token.revoke': 'Revoked an API token',
  'maintenance.create': 'Started a maintenance window', 'maintenance.end': 'Ended a maintenance window',
  'push.device.save': 'Turned on push notifications on a device', 'push.device.test': 'Sent a test push notification', 'push.device.remove': 'Removed a push notification device',
};
const RESOURCE = { profiles: 'profile', networks: 'network', 'storage-pools': 'storage pool' };

export function actionLabel(action) {
  if (typeof action !== 'string') return 'Change';
  const via = action.endsWith('.viaJarvis') ? ' (Jarvis)' : action.endsWith('.viaGitOps') ? ' (GitOps)' : action.endsWith('.autoGitOps') ? ' (GitOps, automatic)' : '';
  const base = via ? action.slice(0, action.lastIndexOf('.')) : action;
  const r = base.match(/^resource\.(profiles|networks|storage-pools)\.(create|update|delete)$/);
  if (r) return `${{ create: 'Created', update: 'Changed', delete: 'Deleted' }[r[2]]} a ${RESOURCE[r[1]]}${via}`;
  if (LABELS[base]) return LABELS[base] + via;
  return /^(POST|PUT|PATCH|DELETE) \//.test(action) ? 'Other change' : action.slice(0, 80);
}
const actor = (u) => (typeof u !== 'string' || !u ? 'unknown' : u.startsWith('token:') ? `API token ${u.slice(6)}` : u.slice(0, 80));

export function controlEvents(audit) {
  return (Array.isArray(audit) ? audit : []).map((e) => ({
    at: when(e.timestamp), source: 'control', actor: actor(e.username), action: actionLabel(e.action),
    subject: text(e.resource, 200), serverId: text(e.serverId, 100),
    outcome: e.outcome === 'failure' ? 'failure' : 'success',
    // An unnamed change shows its request ("POST /api/…") so it is still identifiable.
    detail: e.outcome === 'failure' ? `Refused (HTTP ${Number(e.status) || '?'})` : /^(POST|PUT|PATCH|DELETE) \//.test(String(e.action || '')) ? text(e.action, 200) : null,
  })).filter((e) => e.at);
}

export function alertEvents(history) {
  return (Array.isArray(history) ? history : []).map((h) => {
    const resolved = h.state === 'resolved';
    return {
      at: when(h.at || h.resolvedAt || h.firstSeen), source: 'alerts', actor: h.source === 'monitoring' ? 'Monitoring' : 'Incus Control',
      action: resolved ? 'Alert resolved' : 'Alert raised', subject: text(h.title, 200), serverId: text(h.serverId, 100),
      outcome: resolved ? 'success' : h.severity === 'critical' ? 'failure' : h.severity === 'warning' ? 'warning' : 'info',
      detail: text(h.message),
    };
  }).filter((e) => e.at);
}

export function backupEvents(events) {
  return (Array.isArray(events) ? events : []).map((e) => ({
    at: when(e.at), source: 'backups', actor: actor(e.actor), action: text(e.action, 80) || 'Backup activity', subject: text(e.subject, 200), serverId: null,
    outcome: ['success', 'failure', 'warning', 'info'].includes(e.outcome) ? e.outcome : 'info', detail: text(e.detail),
  })).filter((e) => e.at);
}

// Reads all three; returns the merged timeline (newest first) and each source's state.
export async function collectActivity({ control, backups, limit = 1000 }) {
  const state = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
  const [audit, alerts, backup] = await Promise.all([
    state(control.request('/api/operations/audit?limit=500')),
    state(control.request('/api/alerts')),
    backups ? state(backups.request('/api/status/activity?limit=500')) : Promise.resolve(null),
  ]);
  const sources = {
    control: audit.ok ? 'ok' : 'unavailable',
    alerts: alerts.ok ? 'ok' : 'unavailable',
    backups: !backup ? 'unconfigured' : backup.ok ? 'ok' : backup.e?.status === 404 ? 'update' : 'unavailable',
  };
  const events = [...(audit.ok ? controlEvents(audit.v) : []), ...(alerts.ok ? alertEvents(alerts.v?.history) : []), ...(backup?.ok ? backupEvents(backup.v?.events) : [])]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
  return { generatedAt: new Date().toISOString(), sources, events };
}
