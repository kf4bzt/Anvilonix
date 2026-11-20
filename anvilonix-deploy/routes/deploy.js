import { readinessCheck } from '../lib/readiness.js';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { builtinTemplates } from '../lib/templates.js';
import { resolveAppAccess } from '../public/appAccess.js';
import { buildDeploySpec } from '../lib/templateSchema.js';
const handle = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

export function deployRoutes({ getDeployClient, getDeploymentStore, getTemplateStore, requireAuth, requireOperator, verifier }) {
  const router = Router();
  const deleting = new Set();

  // List Incus servers from Incus Control
  router.get('/api/servers', requireAuth, async (req, res) => {
    try {
      const client = getDeployClient();
      const servers = await client.listServers();
      res.json(servers);
    } catch (e) {
      res.status(502).json({ error: 'Failed to reach Incus Control', detail: e.message, ...(e.twoFactor ? { reason: 'control-two-factor' } : {}) });
    }
  });

  // List images on a server
  router.get('/api/servers/:serverId/images', requireAuth, async (req, res) => {
    try {
      const client = getDeployClient();
      const images = await client.listImages(req.params.serverId);
      res.json(images);
    } catch (e) {
      res.status(502).json({ error: 'Failed to list images', detail: e.message });
    }
  });

  // List profiles on a server
  router.get('/api/servers/:serverId/profiles', requireAuth, async (req, res) => {
    try {
      const client = getDeployClient();
      const profiles = await client.listProfiles(req.params.serverId);
      res.json(profiles);
    } catch (e) {
      res.status(502).json({ error: 'Failed to list profiles', detail: e.message });
    }
  });

  // List networks on a server
  router.get('/api/servers/:serverId/networks', requireAuth, async (req, res) => {
    try {
      const client = getDeployClient();
      const networks = await client.listNetworks(req.params.serverId);
      res.json(networks);
    } catch (e) {
      res.status(502).json({ error: 'Failed to list networks', detail: e.message });
    }
  });

  // Preview and submission use the same builder and validation.
  async function prepare(body) {
    const { templateId, serverId, instanceName, overrides, parameters } = body || {};
    if (typeof serverId !== 'string' || !serverId.trim()) throw Object.assign(new Error('serverId required'), { statusCode: 400 });
    const template = builtinTemplates.find(t => t.id === templateId) || await getTemplateStore.get(templateId);
    if (!template) throw Object.assign(new Error('Template not found'), { statusCode: 404 });
    return { template, serverId, parameters, spec: buildDeploySpec(template, instanceName, overrides, parameters) };
  }
  router.post('/api/deploy/preview', requireAuth, requireOperator, handle(async (req, res) => {
    const { spec } = await prepare(req.body);
    res.json(spec);
  }));
  router.post('/api/deploy', requireAuth, requireOperator, handle(async (req, res) => {
    const { template, serverId, spec, parameters } = await prepare(req.body);
    const client = getDeployClient();
    const record = {
      id: randomUUID(), templateId: template.id, templateName: template.name,
      serverId, controlUrl: client._baseUrl, instanceName: spec.name, status: 'submitting',
      deployedAt: new Date().toISOString(), deployedBy: req.user.username,
      serviceStatus: 'unverified', readinessCheck: readinessCheck(template, parameters),
      appAccess: resolveAppAccess(template.access, spec.ports, parameters?.[template.access?.hostnameInput]),
    };
    // Persist before submitting; a history write failure must not cause a second create.
    await getDeploymentStore.add(record);
    let result;
    try { result = await client.createInstance(serverId, spec); }
    catch (error) {
      await getDeploymentStore.update(record.id, { status: 'needs-attention', error: error.message });
      return res.status(502).json({ error: 'Creation could not be confirmed. Check Incus Control before retrying; an instance may already exist.', detail: error.message });
    }
    let warning;
    try { await getDeploymentStore.update(record.id, { status: 'created' }); }
    catch { warning = 'Instance created, but history could not be updated. Check Incus Control before retrying.'; }
    if (verifier) verifier.verify(record.id).catch(() => {});
    res.status(201).json({ ok: true, deployment: { ...record, status: 'created' }, result, ...(warning ? { warning } : {}) });
  }));

  router.post('/api/deployments/:id/verify', requireAuth, requireOperator, handle(async (req, res) => {
    const record = await getDeploymentStore.get(req.params.id);
    if (!record) return res.status(404).json({ error: 'Deployment not found' });
    if (!['created', 'deployed'].includes(record.status)) return res.status(409).json({ error: 'Only created deployments can be verified' });
    if (!verifier) return res.status(503).json({ error: 'Readiness verifier unavailable' });
    await verifier.verify(record.id, { manual: true });
    res.json(await getDeploymentStore.get(record.id));
  }));

  router.post('/api/deployments/refresh', requireAuth, handle(async (req, res) => {
    const records = await getDeploymentStore.list();
    const servers = [...new Set(records.filter(r => r.status !== 'deleted').map(r => r.serverId))];
    const errors = [];
    for (const serverId of servers) {
      try {
        const instances = await getDeployClient().listInstances(serverId);
        if (!Array.isArray(instances)) throw new Error('Unexpected instance response');
        for (const record of records.filter(r => r.serverId === serverId && r.status !== 'deleted')) {
          const instance = instances.find(i => i.name === record.instanceName);
          const template = builtinTemplates.find(t => t.id === record.templateId) || await getTemplateStore.get(record.templateId);
          const access = record.appAccess || template?.access;
          await getDeploymentStore.update(record.id, {
            ...(Array.isArray(instance?.ports) ? { appAccess: resolveAppAccess(access, instance.ports, access?.hostnameInput ? record.appAccess?.hostname : instance.ipv4) } : {}),
            instanceStatus: instance?.status || 'Not found',
            lastCheckedAt: new Date().toISOString(),
          });
        }
      } catch (error) { errors.push({ serverId, error: error.message }); }
    }
    res.json({ records: await getDeploymentStore.list(), errors });
  }));

  router.delete('/api/deployments/:id', requireAuth, requireOperator, handle(async (req, res) => {
    if (req.get('origin')) {
      try { if (new URL(req.get('origin')).host !== req.get('host')) return res.status(403).json({ error: 'Cross-origin deletion is not allowed' }); }
      catch { return res.status(403).json({ error: 'Invalid request origin' }); }
    }
    const record = await getDeploymentStore.get(req.params.id);
    if (!record) return res.status(404).json({ error: 'Deployment not found' });
    const { mode, confirmInstanceName, confirmControlUrl } = req.body || {};
    if (!['instance', 'history'].includes(mode) || confirmInstanceName !== record.instanceName) return res.status(400).json({ error: 'Choose a deletion action and type the exact instance name to confirm' });
    if (record.status === 'submitting') return res.status(409).json({ error: 'Creation is still in progress. Wait before deleting.' });
    const key = `${record.serverId}/${record.instanceName}`;
    if (deleting.has(key)) return res.status(409).json({ error: 'Deletion is already in progress for this instance' });
    deleting.add(key);
    try {
      if (mode === 'history') {
        await getDeploymentStore.remove(record.id);
        return res.json({ ok: true, removed: true, message: 'History entry removed. No instance was deleted.' });
      }
      // A deleted record must never delete a replacement with the same name.
      if (record.status === 'deleted') return res.json({ ok: true, deployment: record });
      const client = getDeployClient();
      if (!confirmControlUrl || confirmControlUrl !== client._baseUrl || (record.controlUrl && record.controlUrl !== client._baseUrl)) return res.status(409).json({ error: 'The Control connection changed. Reconnect to the original Control app before deleting this instance.' });
      const servers = await client.listServers();
      if (!Array.isArray(servers) || !servers.some(server => server.id === record.serverId)) return res.status(409).json({ error: 'The recorded server is not registered in the current Control connection' });
      const list = async () => {
        const instances = await client.listInstances(record.serverId);
        if (!Array.isArray(instances)) throw new Error('Unexpected instance list');
        return instances;
      };
      const instances = await list();
      await getDeploymentStore.update(record.id, { status: 'deleting', deleteRequestedAt: new Date().toISOString(), deleteRequestedBy: req.user.username, error: null });
      try {
        if (instances.some(instance => instance.name === record.instanceName)) {
          // Control stops a running instance and waits for the Incus deletion.
          // Never retry automatically after a timeout or upstream failure.
          await client.deleteInstance(record.serverId, record.instanceName);
          if ((await list()).some(instance => instance.name === record.instanceName)) throw new Error('Instance is still listed');
        }
      } catch {
        await getDeploymentStore.update(record.id, { status: 'delete-uncertain', error: 'Deletion could not be confirmed. Check Incus Control before retrying.' });
        return res.status(502).json({ error: 'Deletion could not be confirmed. History has been retained. Check Incus Control before retrying.' });
      }
      const patch = { status: 'deleted', instanceStatus: 'Deleted', appAccess: null, deletedAt: new Date().toISOString(), deletedBy: req.user.username, error: null };
      let warning;
      try { await getDeploymentStore.update(record.id, patch); }
      catch { warning = 'Instance deletion verified, but history could not be updated. Refresh or retry to reconcile the record.'; }
      return res.json({ ok: true, deployment: { ...record, ...patch }, ...(warning ? { warning } : {}) });
    } finally { deleting.delete(key); }
  }));

  // List deployment history
  router.get('/api/deployments', requireAuth, handle(async (req, res) => {
    const records = await getDeploymentStore.list();
    res.json(records);
  }));

  // Incus Control health check
  router.get('/api/incus-control/health', requireAuth, handle(async (req, res) => {
    const client = getDeployClient();
    const ok = await client.health();
    res.json({ ok, url: client._baseUrl });
  }));

  return router;
}