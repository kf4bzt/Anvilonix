import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';
import { LB_LABEL, validateLoadBalancer, renderHaproxyConfig, instanceSpec, applyCommands, statusCommands, parseStats, revisionOf } from '../lib/loadBalancerSpec.js';

const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode, expose: true }); };
const isLegacy = (lb) => !Array.isArray(lb.frontends);
const notFound = (err) => err?.statusCode === 404;

// HAProxy load balancers: a labelled system container whose whole configuration Control
// renders from a validated spec. Guest commands are fixed; only the rendered file varies.
export function loadBalancerRoutes({ getServerStore, clientFactory, getLoadBalancerStore, invalidateDashboard = () => {} }) {
  const router = Router();
  const admin = requireRole('admin');
  const busy = new Set();

  async function clientFor(req) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) fail('unknown server', 404);
    return clientFactory(server);
  }
  function recordFor(req) {
    const lb = getLoadBalancerStore().get(req.params.name);
    if (!lb || lb.serverId !== req.params.serverId) fail('load balancer not found', 404);
    return lb;
  }
  async function exclusive(key, task) {
    if (busy.has(key)) fail('Another change to this load balancer is in progress', 409);
    busy.add(key);
    try { return await task(); } finally { busy.delete(key); }
  }
  // Record view, plus compatibility fields for Control's own list screen.
  function view(lb, live) {
    const legacy = isLegacy(lb);
    return {
      name: lb.name, serverId: lb.serverId, network: lb.network || '', ipv4: lb.ipv4 || null, legacy,
      frontends: legacy ? [] : lb.frontends, revision: lb.revision || null,
      instanceUuid: live?.config?.['volatile.uuid'] ?? lb.instanceUuid ?? null, instanceStatus: live?.status || (live === null ? 'Missing' : 'Unknown'),
      address: live ? Object.values(live.state?.network || {}).flatMap((n) => n.addresses || []).find((a) => a.family === 'inet' && a.scope === 'global')?.address || null : null,
      template: legacy ? { name: lb.templateId || 'Legacy', icon: '⚙️' } : { name: 'HAProxy', icon: '⚖️' },
      backends: legacy ? (lb.backends || []) : lb.frontends.flatMap((f) => f.backends),
      ports: legacy ? (lb.ports || []) : lb.frontends.map((f) => ({ hostPort: f.listenPort, protocol: 'tcp' })),
      createdAt: lb.createdAt || null, updatedAt: lb.updatedAt || null,
    };
  }
  async function liveInstance(c, name) {
    try { return await c.getInstance(name); } catch (err) { if (notFound(err)) return null; throw err; }
  }
  const run = async (c, name, argv) => { try { return await c.execNonInteractive(name, argv); } catch { return null; } };

  router.get('/api/servers/:serverId/loadbalancers', asyncHandler(async (req, res) => {
    const c = await clientFor(req);
    const records = getLoadBalancerStore().list().filter((lb) => lb.serverId === req.params.serverId);
    let instances = null;
    try { instances = await c.listInstances(); } catch { /* status stays Unknown */ }
    res.set('Cache-Control', 'no-store').json(records.map((lb) => view(lb, instances ? (instances.find((i) => i.name === lb.name) || null) : undefined)));
  }));

  router.get('/api/servers/:serverId/loadbalancers/:name', asyncHandler(async (req, res) => {
    const lb = recordFor(req), c = await clientFor(req);
    res.set('Cache-Control', 'no-store').json({ ...view(lb, await liveInstance(c, lb.name)), config: isLegacy(lb) ? null : renderHaproxyConfig(lb).config });
  }));

  // Live state: provisioning (cloud-init), the applied revision and per-backend health.
  router.get('/api/servers/:serverId/loadbalancers/:name/status', asyncHandler(async (req, res) => {
    const lb = recordFor(req), c = await clientFor(req), live = await liveInstance(c, lb.name);
    const base = { name: lb.name, expectedRevision: lb.revision || null, checkedAt: new Date().toISOString(), instanceStatus: live?.status || 'Missing' };
    res.set('Cache-Control', 'no-store');
    if (isLegacy(lb)) return res.json({ ...base, state: 'legacy', cloudInit: null, liveRevision: null, health: null });
    if (!live || live.status !== 'Running') return res.json({ ...base, state: live ? 'stopped' : 'missing', cloudInit: null, liveRevision: null, health: null });
    const ci = await run(c, lb.name, statusCommands.cloudInit);
    const cloudInit = typeof ci?.stdout === 'string' ? ((ci.stdout.match(/status:\s*(\w+)/) || [])[1] || 'unknown') : 'unavailable';
    const rev = await run(c, lb.name, statusCommands.revision), stats = await run(c, lb.name, statusCommands.stats);
    const liveRevision = rev?.returnCode === 0 ? revisionOf(rev.stdout) : null;
    const health = stats?.returnCode === 0 ? parseStats(stats.stdout, lb) : null;
    const state = (cloudInit === 'running' || (cloudInit === 'unavailable' && !liveRevision)) ? 'provisioning' : (cloudInit === 'error' && !liveRevision) ? 'failed' : liveRevision === lb.revision ? 'ready' : 'drift';
    res.json({ ...base, state, cloudInit, liveRevision, health });
  }));

  // Side-effect-free render for reviews: the same validator and renderer as create/update.
  router.post('/api/servers/:serverId/loadbalancers/render', admin, asyncHandler(async (req, res) => {
    const spec = validateLoadBalancer(req.body || {}, { requireName: req.body?.name !== undefined });
    res.set('Cache-Control', 'no-store').json(renderHaproxyConfig(spec));
  }));

  router.post('/api/servers/:serverId/loadbalancers', admin, asyncHandler(async (req, res) => {
    const spec = validateLoadBalancer(req.body || {}), store = getLoadBalancerStore(), c = await clientFor(req);
    if (store.get(spec.name)) fail('A load balancer with this name already exists', 409);
    await exclusive(`${req.params.serverId}/${spec.name}`, async () => {
      let network;
      try { network = await c.getNetwork(spec.network); } catch (err) { if (notFound(err)) fail('Network not found'); throw err; }
      if (!network.managed || !['bridge', 'ovn'].includes(network.type)) fail('Choose a managed bridge or OVN network');
      if (await liveInstance(c, spec.name)) fail('An instance with this name already exists', 409);
      const rendered = renderHaproxyConfig(spec);
      await c.createInstance(instanceSpec(spec, rendered));
      const created = await c.getInstance(spec.name);
      const now = new Date().toISOString();
      const record = { ...spec, serverId: req.params.serverId, revision: rendered.revision, instanceUuid: created.config?.['volatile.uuid'] || null, createdAt: now, updatedAt: now };
      // Saved before start so a failed start can still be inspected and deleted.
      await store.save(record);
      await c.instanceAction(spec.name, 'start');
      invalidateDashboard(req.params.serverId);
      res.status(201).json(view(record, created));
    });
  }));

  // Replace the frontends. Validated with `haproxy -c` inside the balancer before reload.
  router.put('/api/servers/:serverId/loadbalancers/:name', admin, asyncHandler(async (req, res) => {
    const lb = recordFor(req), c = await clientFor(req);
    if (isLegacy(lb)) fail('Legacy load balancers cannot be edited. Delete it and create a new one.', 409);
    if (req.body?.expectedRevision !== lb.revision) fail('The load balancer changed since it was read. Reload it and review again.', 409);
    const spec = validateLoadBalancer(req.body || {}, { requireName: false }), next = { ...lb, frontends: spec.frontends }, rendered = renderHaproxyConfig(next);
    if (rendered.revision === lb.revision) return res.json({ ...view(lb), applied: false });
    await exclusive(`${req.params.serverId}/${lb.name}`, async () => {
      const live = await liveInstance(c, lb.name);
      if (!live || live.config?.[LB_LABEL] !== lb.name || (lb.instanceUuid && live.config?.['volatile.uuid'] !== lb.instanceUuid)) fail('The load balancer instance is missing or no longer matches its record', 409);
      if (live.status !== 'Running') fail('Start the load balancer before changing it', 409);
      const ci = await run(c, lb.name, statusCommands.cloudInit);
      if (!/status:\s*done/.test(ci?.stdout || '')) fail('The load balancer is still provisioning. Try again when its status is ready.', 409);
      const commands = applyCommands(rendered);
      const write = await run(c, lb.name, commands.write);
      if (write?.returnCode !== 0) fail('The new configuration could not be written into the load balancer', 502);
      const check = await run(c, lb.name, commands.validate);
      if (check?.returnCode !== 0) fail(`HAProxy rejected the configuration; the live configuration is unchanged. ${String(check?.stdout || '').slice(-1500)}`, 400);
      const activate = await run(c, lb.name, commands.activate);
      // A failed reload after the move leaves the new file in place with the old process running.
      const updated = { ...next, revision: rendered.revision, updatedAt: new Date().toISOString() };
      await getLoadBalancerStore().save(updated);
      invalidateDashboard(req.params.serverId);
      if (activate?.returnCode !== 0) fail('The configuration was installed but HAProxy did not reload. Check the load balancer status before retrying.', 502);
      res.json({ ...view(updated, live), applied: true });
    });
  }));

  router.delete('/api/servers/:serverId/loadbalancers/:name', admin, asyncHandler(async (req, res) => {
    const lb = recordFor(req), c = await clientFor(req), expectedUuid = req.body?.expectedUuid;
    await exclusive(`${req.params.serverId}/${lb.name}`, async () => {
      const live = await liveInstance(c, lb.name);
      if (live) {
        if (typeof expectedUuid !== 'string' || !expectedUuid || live.config?.['volatile.uuid'] !== expectedUuid) fail('Confirm the load balancer from a fresh list; its instance identity did not match', 409);
        if (!isLegacy(lb) && live.config?.[LB_LABEL] !== lb.name) fail('The instance is not labelled as this load balancer; it was not deleted', 409);
        await deleteInstanceWithStop(c, lb.name);
      }
      await getLoadBalancerStore().delete(lb.name);
      invalidateDashboard(req.params.serverId);
      res.json({ ok: true, instanceDeleted: !!live });
    });
  }));

  return router;
}
