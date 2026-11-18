// Host access: the Dashboard side of Anvilonix Hosts, the headless runner that holds a
// dedicated SSH key and scans (and later updates) Incus hosts with fixed playbooks. The
// runner trusts the Dashboard's token; the administrator role is enforced here.
import express from 'express';
import {randomUUID} from 'node:crypto';

export const STANDALONE = '_server';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MEMBER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const validMember = v => v === STANDALONE || (typeof v === 'string' && MEMBER.test(v));
const text = (v, max = 256) => typeof v === 'string' ? v.slice(0, max) : null;
const bool = v => typeof v === 'boolean' ? v : null;
const count = v => Number.isInteger(v) && v >= 0 ? v : null;
const fail = (statusCode, message) => Object.assign(new Error(message), {expose: true, statusCode});
const RUN_ID = /^[0-9a-f-]{36}$/;
const REVIEW_MS = 10 * 60 * 1000;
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
export function runView(r) {
  if (!r || typeof r !== 'object' || !RUN_ID.test(r.id || '')) return null;
  return {id: r.id, kind: text(r.kind, 32), target: text(r.target, 128), user: text(r.user, 128), status: text(r.status, 32), startedAt: text(r.startedAt, 64), endedAt: text(r.endedAt, 64),
    version: text(r.version, 128), members: Array.isArray(r.members) ? r.members.filter(validMember).slice(0, 64) : null, skipped: Array.isArray(r.skipped) ? r.skipped.filter(validMember).slice(0, 64) : [], stopRequested: r.stopRequested === true};
}
const progressView = p => p && Array.isArray(p.hosts) ? {hosts: p.hosts.filter(h => validMember(h?.member)).slice(0, 64).map(h => ({member: h.member, state: text(h.state, 16)})), current: validMember(p.current) ? p.current : null} : null;
export const hostUpdatesView = raw => ({hosts: hostsView(raw), results: resultsView(raw?.results), scanning: raw?.scanning === true, activeRun: runView(raw?.activeRun)});

// Upstream errors the administrator can act on keep the runner's message.
function relay(e) {
  if (e.expose) return e;
  if (e.status === 401) return fail(502, 'Anvilonix Hosts refused the Dashboard token. Check that HOSTS_TOKEN matches on both.');
  if ([400, 404, 409, 502].includes(e.status) && e.upstreamMessage) return fail(e.status, e.upstreamMessage);
  // A route the runner does not have answers 404 with no JSON reason: it is older than this Dashboard.
  if (e.status === 404) return fail(502, 'Anvilonix Hosts does not support this yet. Update it to the latest version.');
  return fail(502, UNREACHABLE);
}

export function createHostsRouter({getClient, audit = async () => {}, clock = Date.now, log = message => console.log(message)}) {
  // Reviewed OS update plans, single use, per signed-in session.
  const reviews = new Map();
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
      const [key, hosts, runs, health] = await Promise.all([c.request('/api/key'), c.request('/api/hosts'), c.request('/api/runs').catch(() => []), c.request('/healthz').catch(() => null)]);
      res.json({configured: true, reachable: true, version: text(health?.version, 32), key: {publicKey: text(key.publicKey, 512), fingerprint: text(key.fingerprint, 128), sourceAddress: text(key.sourceAddress, 256), setupScript: text(key.setupScript, 4096)}, ...hostUpdatesView(hosts),
        runs: (Array.isArray(runs) ? runs : []).slice(0, 10).map(runView).filter(Boolean), connections: await conns});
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

  // Read-only scan. It can take minutes, so it runs in the background; the page polls
  // GET /scan for the session's latest scan.
  router.post('/scan', wrap(async (req, res) => {
    const {serverId, member} = req.body || {}, session = req.dashboard;
    if ((serverId !== undefined && !ID.test(serverId)) || (member !== undefined && (!serverId || !validMember(member)))) throw fail(400, 'Invalid connection or member');
    const c = client();
    if (session.hostScan?.status === 'running') throw fail(409, 'A scan you started is still running');
    const job = {status: 'running', startedAt: new Date(clock()).toISOString()};
    session.hostScan = job;
    c.request('/api/scan', {method: 'POST', body: JSON.stringify({...(serverId ? {connection: serverId} : {}), ...(member ? {member} : {}), user: session.user.username}), timeoutMs: 330000})
      .then(r => Object.assign(job, {status: 'done', runStatus: text(r.run?.status, 32), results: resultsView(r.results)}), e => Object.assign(job, {status: 'failed', error: relay(e).message}))
      .finally(() => { session.cache = null; });
    res.status(202).json({status: 'running'});
  }));
  router.get('/scan', (req, res) => res.json(req.dashboard.hostScan || {status: 'none'}));
  // Rolling OS update review. Hosts supplies the plan (scans current, every host set up);
  // the Dashboard adds what Control knows: member status, evacuation capacity and Ceph.
  // Control can be slow on a real cluster, so a review is prepared in the background and
  // the page polls for it: no request waits long enough for a reverse proxy to cut it off.
  async function prepareReview(session, serverId, c) {
    const control = session.control, path = `/api/servers/${encodeURIComponent(serverId)}`;
    const settle = p => p.then(value => ({value}), error => ({error}));
    // First what decides the plan: where Anvilonix Hosts runs, and the cluster's members.
    const [keyR, hostsR, clusterR, cephR, instancesR] = await Promise.all([
      settle(c.request('/api/key', {timeoutMs: 20000})),
      settle(c.request('/api/hosts', {timeoutMs: 20000})),
      settle(control.request(`${path}/cluster`, {timeoutMs: 40000})),
      settle(control.request(`${path}/ceph/health`, {timeoutMs: 25000})),
      settle(control.request(`${path}/instances`, {timeoutMs: 25000})),
    ]);
    if (keyR.error) throw keyR.error;
    if (hostsR.error) throw hostsR.error;
    if (clusterR.error) throw fail(502, 'Incus Control did not list the cluster members in time. Try again.');
    const cluster = clusterR.value, clustered = !!cluster?.enabled, problems = [], warnings = [], skipped = [];
    const instances = Array.isArray(instancesR.value) ? instancesR.value : [];
    // The instance running Anvilonix Hosts, by HOSTS_INSTANCE or else by its address.
    const key = keyR.value || {}, byName = key.instance ? instances.find(i => i?.name === key.instance) : null;
    const byAddress = !byName && key.sourceAddress && !key.sourceAddress.includes('/') ? instances.find(i => i?.ipv4 === key.sourceAddress) : null;
    const runner = byName || byAddress;
    if (runner && clustered && MEMBER.test(runner.host || '')) {
      skipped.push({member: runner.host, reason: `It runs ${runner.name}, the instance Anvilonix Hosts runs in (found by ${byName ? 'HOSTS_INSTANCE' : `its address ${key.sourceAddress}`}). Evacuating it would stop the update partway. Move ${runner.name} to an updated member and update this one in a second run, or update it by hand.`});
    } else if (runner && !clustered) {
      problems.push(`Anvilonix Hosts runs in ${runner.name} on this server. A reboot would stop the update partway, so update this server by hand.`);
    } else if (!runner) {
      warnings.push(key.instance
        ? `HOSTS_INSTANCE is ${key.instance}, but this connection has no instance by that name.`
        : 'Could not tell whether Anvilonix Hosts runs on this connection. If it runs in an instance here, set HOSTS_INSTANCE on Anvilonix Hosts so the update skips that instance\'s member.');
    }
    const skip = skipped.map(s => s.member);
    // Then the plan without the skipped member, and what evacuating each member would stop.
    const toUpdate = clustered ? (Array.isArray(cluster.members) ? cluster.members : []).map(m => m?.name).filter(n => MEMBER.test(n || '') && !skip.includes(n)) : [];
    const [planR, ...simulations] = await Promise.all([
      settle(c.request(`/api/plans/os-update?connection=${encodeURIComponent(serverId)}${skip.length ? `&skip=${skip.map(encodeURIComponent).join(',')}` : ''}`, {timeoutMs: 20000})),
      ...toUpdate.map(m => settle(control.request(`${path}/topology/failure-simulation?member=${encodeURIComponent(m)}`, {timeoutMs: 40000}))),
    ]);
    if (planR.error) throw planR.error;
    const plan = planR.value;
    problems.push(...(Array.isArray(plan.problems) ? plan.problems.map(p => text(p, 300)) : []));
    if (hostsR.value?.activeRun) problems.push('Another host run is in progress. Wait for it to finish.');
    const planned = (Array.isArray(plan.members) ? plan.members : []).filter(m => validMember(m?.member));
    const members = planned.map(m => ({member: m.member, pending: count(m.pending), security: count(m.security), rebootRequired: bool(m.rebootRequired), checkedAt: text(m.checkedAt, 64), status: null, displaced: null, stops: null}));
    if (clustered) {
      for (const m of Array.isArray(cluster.members) ? cluster.members : []) {
        const row = members.find(x => x.member === m?.name);
        if (!row && !skip.includes(m?.name)) problems.push(`${m?.name} is not set up in Host access. Set up every member before a rolling update.`);
        if (row) row.status = text(m.status, 32);
        if (m?.status !== 'Online') problems.push(`${m?.name} is ${m?.status || 'not online'}. Every member must be online.`);
      }
      toUpdate.forEach((member, i) => {
        const r = simulations[i], row = members.find(x => x.member === member);
        if (r.error) { problems.push(`${member}: what evacuation would stop could not be checked (${r.error.upstreamMessage || (r.error.name === 'TimeoutError' ? 'Incus Control took too long' : 'Incus Control did not answer')}). Try again.`); return; }
        const sum = r.value?.summary || {}, workloads = Array.isArray(r.value?.workloads) ? r.value.workloads : [];
        // Running instances that cannot simply move elsewhere stop while their host is updated.
        const stops = workloads.filter(w => w?.running === true && w.outcome !== 'relocatable').map(w => text(w.name, 128)).filter(Boolean);
        if (row) { row.displaced = count(sum.displaced); row.stops = stops.slice(0, 50); }
        if (count(sum.noCapacity)) problems.push(`${member}: ${sum.noCapacity} running instance${sum.noCapacity === 1 ? '' : 's'} would not fit on the other members.`);
        if (stops.length) warnings.push(`While ${member} is updated, these instances stop: ${stops.slice(0, 20).join(', ')}${stops.length > 20 ? ` and ${stops.length - 20} more` : ''}.`);
      });
    } else {
      const running = instances.filter(i => i?.status === 'Running').map(i => text(i.name, 128));
      if (running.length) warnings.push(`This is a standalone server. If a reboot is needed, its running instances stop and start again: ${running.slice(0, 20).join(', ')}${running.length > 20 ? ` and ${running.length - 20} more` : ''}.`);
    }
    try {
      if (cephR.error) throw cephR.error;
      const ceph = cephR.value;
      if (ceph?.configured === true && ceph.reachable !== true) problems.push('Ceph health could not be read. Check Ceph before evacuating hosts.');
      else if (ceph?.configured === true && ceph.overallStatus !== 'HEALTH_OK') problems.push(`Ceph reports ${text(ceph.overallStatus, 20) || 'an unknown state'}. Wait for HEALTH_OK before evacuating hosts.`);
    } catch { warnings.push('Ceph health could not be read from Incus Control.'); }
    return {revision: text(plan.revision, 64), clustered, members, skipped, skip, problems, warnings, ready: !problems.length};
  }

  // Incus upgrade review: every member together to the one version they all offer. Nothing
  // is evacuated, so nothing is skipped; every member Control lists must be set up and
  // online, or the cluster would end up on mixed versions.
  async function prepareIncusReview(session, serverId, c) {
    const control = session.control, path = `/api/servers/${encodeURIComponent(serverId)}`;
    const settle = p => p.then(value => ({value}), error => ({error}));
    const [planR, hostsR, clusterR] = await Promise.all([
      settle(c.request(`/api/plans/incus-upgrade?connection=${encodeURIComponent(serverId)}`, {timeoutMs: 20000})),
      settle(c.request('/api/hosts', {timeoutMs: 20000})),
      settle(control.request(`${path}/cluster`, {timeoutMs: 40000})),
    ]);
    if (planR.error) throw planR.error;
    if (hostsR.error) throw hostsR.error;
    if (clusterR.error) throw fail(502, 'Incus Control did not list the cluster members in time. Try again.');
    const plan = planR.value, cluster = clusterR.value, clustered = !!cluster?.enabled;
    const problems = [...(Array.isArray(plan.problems) ? plan.problems.map(p => text(p, 300)) : [])];
    if (hostsR.value?.activeRun) problems.push('Another host run is in progress. Wait for it to finish.');
    const members = (Array.isArray(plan.members) ? plan.members : []).filter(m => validMember(m?.member)).map(m => ({member: m.member, installed: text(m.incus?.installed, 128), candidate: text(m.incus?.candidate, 128), checkedAt: text(m.checkedAt, 64), status: null}));
    if (clustered) for (const m of Array.isArray(cluster.members) ? cluster.members : []) {
      const row = members.find(x => x.member === m?.name);
      if (!row) problems.push(`${m?.name} is not set up in Host access. Every member must be upgraded together, so set it up first.`);
      else row.status = text(m.status, 32);
      if (m?.status !== 'Online') problems.push(`${m?.name} is ${m?.status || 'not online'}. Every member must be online.`);
    }
    const warnings = ['Incus restarts on every member at about the same time. Running instances keep running, but for a minute or so the Incus API, and with it Control and this Dashboard, may report errors.'];
    return {kind: 'incus-upgrade', revision: text(plan.revision, 64), target: text(plan.target, 128), clustered, members, skipped: [], skip: [], problems, warnings, ready: !problems.length};
  }
  const KIND = ':kind(os-update|incus-upgrade)';
  const KIND_LABEL = {'os-update': 'OS update', 'incus-upgrade': 'Incus upgrade'};

  router.post(`/servers/:serverId/${KIND}/review`, wrap(async (req, res) => {
    const {serverId, kind} = req.params;
    if (!ID.test(serverId)) throw fail(400, 'Invalid connection');
    const c = client();
    const server = ((await req.dashboard.control.request('/api/servers')) || []).find(s => s?.id === serverId);
    if (!server) throw fail(404, 'That connection is not registered in Incus Control');
    for (const [id, r] of reviews) if (r.expires <= clock()) reviews.delete(id);
    if ([...reviews.values()].filter(r => r.session === req.dashboard && r.status === 'preparing').length >= 3) throw fail(429, 'Wait for the reviews already being prepared');
    const reviewId = randomUUID(), started = clock();
    const review = {session: req.dashboard, serverId, kind, name: text(server.name, 128) || serverId, status: 'preparing', expires: started + REVIEW_MS};
    reviews.set(reviewId, review);
    (kind === 'incus-upgrade' ? prepareIncusReview : prepareReview)(req.dashboard, serverId, c).then(data => {
      Object.assign(review, data, {kind, status: 'ready', expires: clock() + REVIEW_MS});
      log(`${KIND_LABEL[kind]} review for ${serverId} prepared in ${clock() - started} ms`);
    }, e => {
      Object.assign(review, {status: 'failed', error: relay(e).message});
      log(`${KIND_LABEL[kind]} review for ${serverId} failed after ${clock() - started} ms: ${review.error}`);
    });
    res.status(202).json({reviewId, status: 'preparing'});
  }));
  router.get(`/servers/:serverId/${KIND}/review/:reviewId`, wrap(async (req, res) => {
    const r = reviews.get(req.params.reviewId);
    if (!r || r.session !== req.dashboard || r.serverId !== req.params.serverId || r.kind !== req.params.kind || r.expires <= clock()) throw fail(404, 'That review expired. Open it again.');
    if (r.status !== 'ready') return res.json({reviewId: req.params.reviewId, status: r.status, ...(r.error ? {error: r.error} : {})});
    res.json({reviewId: req.params.reviewId, kind: r.kind, status: 'ready', expiresAt: new Date(r.expires).toISOString(), serverId: r.serverId, name: r.name, clustered: r.clustered, target: r.target || null, members: r.members, skipped: r.skipped, problems: r.problems, warnings: r.warnings, ready: r.ready});
  }));

  router.post(`/servers/:serverId/${KIND}`, wrap(async (req, res) => {
    const {serverId, kind} = req.params, {reviewId, confirmName} = req.body || {}, review = reviews.get(reviewId);
    if (!review || review.session !== req.dashboard || review.serverId !== serverId || review.kind !== kind || review.expires <= clock()) throw fail(409, 'The review expired or does not match. Review again.');
    if (review.status !== 'ready' || !review.ready) throw fail(409, 'The review found problems. Fix them and review again.');
    if (confirmName !== review.name) throw fail(400, `Type ${review.name} to confirm`);
    reviews.delete(reviewId);
    const run = runView(await client().request(`/api/runs/${kind}`, {method: 'POST', body: JSON.stringify({connection: serverId, revision: review.revision, skip: review.skip, user: req.dashboard.user.username})}));
    const names = review.members.map(m => m.member), target = names.length === 1 ? names[0] : `${names.length} hosts`;
    const message = kind === 'incus-upgrade'
      ? `Incus upgrade to ${review.target} started on ${names.join(', ')} through Anvilonix Hosts (run ${run?.id}).`
      : `Rolling OS update started on ${names.join(', ')} through Anvilonix Hosts (run ${run?.id})${review.skip.length ? `; skipped ${review.skip.join(', ')}, which runs Anvilonix Hosts` : ''}.`;
    await audit(req.dashboard, {kind: `host-${kind}`, serverId, target, message}).catch(() => {});
    req.dashboard.cache = null;
    res.status(202).json(run);
  }));

  router.get('/runs/:id', wrap(async (req, res) => {
    if (!RUN_ID.test(req.params.id)) throw fail(400, 'Invalid run');
    const r = await client().request(`/api/runs/${req.params.id}`);
    res.json({run: runView(r.run), progress: progressView(r.progress)});
  }));
  router.get('/runs/:id/output', wrap(async (req, res) => {
    if (!RUN_ID.test(req.params.id)) throw fail(400, 'Invalid run');
    const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    const r = await client().request(`/api/runs/${req.params.id}/output?offset=${offset}`);
    res.json({text: text(r.text, 300 * 1024) || '', offset: count(r.offset) ?? offset});
  }));
  router.post('/runs/:id/stop', wrap(async (req, res) => {
    if (!RUN_ID.test(req.params.id)) throw fail(400, 'Invalid run');
    res.json(runView(await client().request(`/api/runs/${req.params.id}/stop`, {method: 'POST', body: '{}'})));
  }));
  return router;
}
