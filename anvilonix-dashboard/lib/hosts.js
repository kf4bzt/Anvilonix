// Host access: the Dashboard side of Anvilonix Hosts, the headless runner that holds a
// dedicated SSH key and scans (and later updates) Incus hosts with fixed playbooks. The
// runner trusts the Dashboard's token; the administrator role is enforced here.
import express from 'express';

export const STANDALONE = '_server';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MEMBER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const validMember = v => v === STANDALONE || (typeof v === 'string' && MEMBER.test(v));
const text = (v, max = 256) => typeof v === 'string' ? v.slice(0, max) : null;
const bool = v => typeof v === 'boolean' ? v : null;
const count = v => Number.isInteger(v) && v >= 0 ? v : null;
const fail = (statusCode, message) => Object.assign(new Error(message), {expose: true, statusCode});
const UNREACHABLE = 'Anvilonix Hosts did not answer. Check HOSTS_URL and that the service is running.';

// Keeps only known fields of the expected types; anything missing stays missing.
export function resultsView(raw) {
  const out = {};
  for (const [connection, members] of Object.entries(raw && typeof raw === 'object' ? raw : {}).slice(0, 200)) {
    if (!ID.test(connection) || !members || typeof members !== 'object') continue;
    for (const [member, r] of Object.entries(members).slice(0, 500)) {
      if (!validMember(member) || !r || typeof r !== 'object') continue;
      (out[connection] ||= {})[member] = {
        checkedAt: text(r.checkedAt, 64), ok: r.ok === true, error: text(r.error, 300),
        packages: {pending: count(r.packages?.pending), security: count(r.packages?.security)},
        rebootRequired: bool(r.rebootRequired),
        incus: {installed: text(r.incus?.installed, 128), candidate: text(r.incus?.candidate, 128), running: text(r.incus?.running, 64), zabbly: bool(r.incus?.zabbly)},
        kernel: text(r.kernel, 128), uptimeSeconds: count(r.uptimeSeconds), serverName: text(r.serverName, 128), memberMatches: bool(r.memberMatches),
      };
    }
  }
  return out;
}
export function hostsView(raw) {
  return (Array.isArray(raw?.hosts) ? raw.hosts : []).slice(0, 1000).filter(h => ID.test(h?.connection || '') && validMember(h?.member)).map(h => ({
    connection: h.connection, member: h.member, address: text(h.address, 253), port: count(h.port),
    hostKey: {type: text(h.hostKey?.type, 32), fingerprint: text(h.hostKey?.fingerprint, 128)}, pinnedAt: text(h.pinnedAt, 64), pinnedBy: text(h.pinnedBy, 128),
  }));
}
export const hostUpdatesView = raw => ({hosts: hostsView(raw), results: resultsView(raw?.results), scanning: raw?.scanning === true});

// Upstream errors the administrator can act on keep the runner's message.
function relay(e) {
  if (e.expose) return e;
  if (e.status === 401) return fail(502, 'Anvilonix Hosts refused the Dashboard token. Check that HOSTS_TOKEN matches on both.');
  if ([400, 404, 409, 502].includes(e.status) && e.upstreamMessage) return fail(e.status, e.upstreamMessage);
  return fail(502, UNREACHABLE);
}

export function createHostsRouter({getClient}) {
  const router = express.Router();
  const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(e => next(relay(e)));
  const client = () => { const c = getClient(); if (!c) throw fail(404, 'Anvilonix Hosts is not configured. Set HOSTS_URL and HOSTS_TOKEN for the Dashboard.'); return c; };

  // Every Control connection with its member names, so each can be mapped to an SSH address.
  async function connections(session) {
    const servers = (await session.control.request('/api/servers').catch(() => [])) || [];
    return Promise.all((Array.isArray(servers) ? servers : []).filter(s => ID.test(s?.id || '')).slice(0, 50).map(async s => {
      try {
        const cluster = await session.control.request(`/api/servers/${encodeURIComponent(s.id)}/cluster`, {timeoutMs: 30000});
        const members = cluster?.enabled ? (Array.isArray(cluster.members) ? cluster.members : []).map(m => m?.name).filter(n => MEMBER.test(n || '')) : [STANDALONE];
        return {id: s.id, name: text(s.name, 128) || s.id, clustered: !!cluster?.enabled, members};
      } catch { return {id: s.id, name: text(s.name, 128) || s.id, clustered: null, members: null}; }
    }));
  }

  router.get('/', wrap(async (req, res) => {
    const c = getClient();
    if (!c) return res.json({configured: false});
    const conns = connections(req.dashboard);
    try {
      const [key, hosts] = await Promise.all([c.request('/api/key'), c.request('/api/hosts')]);
      res.json({configured: true, reachable: true, key: {publicKey: text(key.publicKey, 512), fingerprint: text(key.fingerprint, 128), sourceAddress: text(key.sourceAddress, 256), setupScript: text(key.setupScript, 4096)}, ...hostUpdatesView(hosts), connections: await conns});
    } catch (e) {
      await conns.catch(() => {});
      res.json({configured: true, reachable: false, error: relay(e).message});
    }
  }));

  router.post('/keyscan', wrap(async (req, res) => {
    const {address, port = 22} = req.body || {};
    if (typeof address !== 'string' || !address.trim() || address.length > 253 || !Number.isInteger(port)) throw fail(400, 'Enter a host name or IP address and a port');
    const r = await client().request('/api/keyscan', {method: 'POST', body: JSON.stringify({address: address.trim(), port}), timeoutMs: 30000});
    res.json({reviewId: text(r.reviewId, 64), address: text(r.address, 253), port: count(r.port), keys: (Array.isArray(r.keys) ? r.keys : []).slice(0, 5).map(k => ({type: text(k?.type, 32), fingerprint: text(k?.fingerprint, 128)}))});
  }));

  // Pins a reviewed host key to a member Control lists for that connection.
  router.put('/servers/:serverId/members/:member', wrap(async (req, res) => {
    const {serverId, member} = req.params, {reviewId, fingerprint} = req.body || {};
    if (!ID.test(serverId) || !validMember(member)) throw fail(400, 'Invalid connection or member');
    if (typeof reviewId !== 'string' || typeof fingerprint !== 'string') throw fail(400, 'Fetch the host key and choose one first');
    const conn = (await connections(req.dashboard)).find(s => s.id === serverId);
    if (!conn) throw fail(404, 'That connection is not registered in Incus Control');
    if (!conn.members) throw fail(502, 'Incus Control could not list this connection\'s members. Try again.');
    if (!conn.members.includes(member)) throw fail(409, conn.clustered ? `${member} is not a member of ${conn.name}` : `${conn.name} is a standalone server`);
    const saved = await client().request(`/api/hosts/${encodeURIComponent(serverId)}/${encodeURIComponent(member)}`, {method: 'PUT', body: JSON.stringify({reviewId, fingerprint, user: req.dashboard.user.username})});
    req.dashboard.cache = null;
    res.json(hostsView({hosts: [saved]})[0] || null);
  }));

  router.delete('/servers/:serverId/members/:member', wrap(async (req, res) => {
    const {serverId, member} = req.params;
    if (!ID.test(serverId) || !validMember(member)) throw fail(400, 'Invalid connection or member');
    await client().request(`/api/hosts/${encodeURIComponent(serverId)}/${encodeURIComponent(member)}`, {method: 'DELETE'});
    req.dashboard.cache = null;
    res.json({ok: true});
  }));

  // Read-only scan; waits for it to finish (a few minutes at most).
  router.post('/scan', wrap(async (req, res) => {
    const {serverId, member} = req.body || {};
    if ((serverId !== undefined && !ID.test(serverId)) || (member !== undefined && (!serverId || !validMember(member)))) throw fail(400, 'Invalid connection or member');
    const r = await client().request('/api/scan', {method: 'POST', body: JSON.stringify({...(serverId ? {connection: serverId} : {}), ...(member ? {member} : {}), user: req.dashboard.user.username}), timeoutMs: 330000});
    req.dashboard.cache = null;
    res.json({status: text(r.run?.status, 32), results: resultsView(r.results)});
  }));
  return router;
}
