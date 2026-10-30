import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { LOAD_BALANCER_TEMPLATES, getTemplate } from '../lib/loadBalancerTemplates.js';
import { isValidInstanceName } from '../lib/validate.js';

export function loadBalancerRoutes({ getServerStore, clientFactory, getLoadBalancerStore, invalidateDashboard = () => {} }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  // List all load balancers for a server
  router.get('/api/servers/:serverId/loadbalancers', asyncHandler(async (req, res) => {
    const store = getLoadBalancerStore();
    const lbs = store.list().filter(lb => lb.serverId === req.params.serverId);
    res.json(lbs.map(enrichLB));
  }));

  // Get load balancer templates
  router.get('/api/loadbalancer-templates', asyncHandler(async (_req, res) => {
    res.json({ templates: LOAD_BALANCER_TEMPLATES });
  }));

  // Get single load balancer detail
  router.get('/api/servers/:serverId/loadbalancers/:name', asyncHandler(async (req, res) => {
    const store = getLoadBalancerStore();
    const lb = store.get(req.params.name);
    if (!lb || lb.serverId !== req.params.serverId) {
      return res.status(404).json({ error: 'load balancer not found' });
    }
    res.json(enrichLB(lb));
  }));

  // Create load balancer (deploys instance)
  router.post('/api/servers/:serverId/loadbalancers', operator, asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { name, templateId, network, ip, ports, backends, config, envVars, volumes } = body;

    if (!name || !isValidInstanceName(name)) {
      return res.status(400).json({ error: 'valid name required' });
    }
    if (!templateId || !getTemplate(templateId)) {
      return res.status(400).json({ error: 'valid templateId required' });
    }
    if (!network) {
      return res.status(400).json({ error: 'network required' });
    }

    const template = getTemplate(templateId);
    const c = await clientFor(req, res); if (!c) return;

    // Verify network exists
    try { await c.getNetwork(network); } catch { return res.status(400).json({ error: 'unknown network' }); }

    // Build instance spec from template + user overrides
    const spec = buildLBInstanceSpec({
      name, template, network, ip, ports, backends, config, envVars, volumes,
    });

    // Create instance
    await c.createInstance(spec);
    await c.instanceAction(name, 'start');

    // Save LB record
    const store = getLoadBalancerStore();
    const lbRecord = {
      name,
      serverId: req.params.serverId,
      templateId,
      network,
      ip,
      ports: spec.devices ? extractProxyPorts(spec.devices) : [],
      backends: backends || [],
      config: config || {},
      envVars: envVars || [],
      volumes: volumes || [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await store.save(lbRecord);

    invalidateDashboard(req.params.serverId);
    res.status(201).json({ ok: true, name, ...enrichLB(lbRecord) });
  }));

  // Update load balancer
  router.put('/api/servers/:serverId/loadbalancers/:name', operator, asyncHandler(async (req, res) => {
    const store = getLoadBalancerStore();
    const existing = store.get(req.params.name);
    if (!existing || existing.serverId !== req.params.serverId) {
      return res.status(404).json({ error: 'load balancer not found' });
    }

    const body = req.body || {};
    const { backends, config, envVars, volumes, ports } = body;

    const c = await clientFor(req, res); if (!c) return;

    // Update backends (proxy devices on LB instance)
    if (backends !== undefined) {
      await syncLBBackends(c, existing.name, backends, existing.ports);
      existing.backends = backends;
    }

    // Update config/env/volumes (requires restart)
    if (config !== undefined || envVars !== undefined || volumes !== undefined) {
      const updates = {};
      if (config !== undefined) updates.config = { ...existing.config, ...config };
      if (envVars !== undefined) updates.config = { ...updates.config, ...envVarsToConfig(envVars) };
      if (volumes !== undefined) {
        // Volumes need device updates - handled via instance config
        existing.volumes = volumes;
      }
      if (Object.keys(updates).length > 0) {
        await c.patchInstance(existing.name, updates);
        await c.instanceAction(existing.name, 'restart');
      }
    }

    if (ports !== undefined) {
      // Port changes require instance restart
      await syncLBPorts(c, existing.name, ports);
      existing.ports = ports;
    }

    existing.updatedAt = new Date().toISOString();
    await store.save(existing);

    invalidateDashboard(req.params.serverId);
    res.json({ ok: true, ...enrichLB(existing) });
  }));

  // Delete load balancer (stops and deletes instance)
  router.delete('/api/servers/:serverId/loadbalancers/:name', operator, asyncHandler(async (req, res) => {
    const store = getLoadBalancerStore();
    const existing = store.get(req.params.name);
    if (!existing || existing.serverId !== req.params.serverId) {
      return res.status(404).json({ error: 'load balancer not found' });
    }

    const c = await clientFor(req, res); if (!c) return;

    // Stop and delete the instance
    try {
      await c.instanceAction(existing.name, 'stop');
      await c.deleteInstance(existing.name);
    } catch (e) {
      // Instance might not exist, continue with store cleanup
    }

    await store.delete(req.params.name);
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true });
  }));

  // Add backend to load balancer
  router.post('/api/servers/:serverId/loadbalancers/:name/backends', operator, asyncHandler(async (req, res) => {
    const store = getLoadBalancerStore();
    const existing = store.get(req.params.name);
    if (!existing || existing.serverId !== req.params.serverId) {
      return res.status(404).json({ error: 'load balancer not found' });
    }

    const { name, targets, healthCheck, port } = req.body || {};
    if (!name || !targets || !Array.isArray(targets) || !targets.length) {
      return res.status(400).json({ error: 'name and targets[] required' });
    }

    const c = await clientFor(req, res); if (!c) return;

    // Add proxy devices for each target on the LB instance
    for (const target of targets) {
      const proxyKey = `lb-${name}-${target}`;
      await c.patchInstance(existing.name, {
        devices: { [proxyKey]: { type: 'proxy', listen: `tcp:0.0.0.0:${port}`, connect: `tcp:${target}:${port}` } }
      });
    }

    existing.backends = existing.backends || [];
    existing.backends.push({ name, targets, healthCheck, port });
    existing.updatedAt = new Date().toISOString();
    await store.save(existing);

    invalidateDashboard(req.params.serverId);
    res.json({ ok: true, ...enrichLB(existing) });
  }));

  // Remove backend from load balancer
  router.delete('/api/servers/:serverId/loadbalancers/:name/backends/:backendName', operator, asyncHandler(async (req, res) => {
    const store = getLoadBalancerStore();
    const existing = store.get(req.params.name);
    if (!existing || existing.serverId !== req.params.serverId) {
      return res.status(404).json({ error: 'load balancer not found' });
    }

    const c = await clientFor(req, res); if (!c) return;

    const backend = existing.backends.find(b => b.name === req.params.backendName);
    if (backend) {
      // Remove proxy devices
      for (const target of backend.targets) {
        const proxyKey = `lb-${backend.name}-${target}`;
        try {
          const inst = await c.getInstance(existing.name);
          if (inst.devices?.[proxyKey]) {
            const newDevices = { ...inst.devices };
            delete newDevices[proxyKey];
            await c.putInstance(existing.name, { ...inst, devices: newDevices });
          }
        } catch { /* ignore */ }
      }
    }

    existing.backends = existing.backends.filter(b => b.name !== req.params.backendName);
    existing.updatedAt = new Date().toISOString();
    await store.save(existing);

    invalidateDashboard(req.params.serverId);
    res.json({ ok: true, ...enrichLB(existing) });
  }));

  return router;
}

function enrichLB(lb) {
  return {
    ...lb,
    template: getTemplate(lb.templateId),
    status: 'unknown', // Will be populated by frontend from instance status
  };
}

function buildLBInstanceSpec({ name, template, network, ip, ports, backends, config, envVars, volumes }) {
  const devices = {};

  // Network interface
  devices.eth0 = { type: 'nic', network, name: 'eth0' };
  if (ip) devices.eth0.ipv4_address = ip;

  // Proxy ports (from template + user overrides)
  const allPorts = [...(template.defaultPorts || []), ...(ports || [])];
  for (const p of allPorts) {
    const key = `proxy-${p.protocol}-${p.hostPort}`;
    devices[key] = {
      type: 'proxy',
      listen: `${p.protocol}:0.0.0.0:${p.hostPort}`,
      connect: `${p.protocol}:127.0.0.1:${p.containerPort}`,
    };
  }

  // Backend proxy devices
  if (backends) {
    for (const backend of backends) {
      for (const target of backend.targets) {
        const key = `lb-${backend.name}-${target}`;
        devices[key] = {
          type: 'proxy',
          listen: `tcp:0.0.0.0:${backend.port}`,
          connect: `tcp:${target}:${backend.port}`,
        };
      }
    }
  }

  // Volumes
  if (volumes) {
    for (const [i, vol] of volumes.entries()) {
      devices[`vol-${i}`] = { type: 'disk', source: vol.hostPath, path: vol.containerPath };
    }
  }

  return {
    name,
    type: 'container',
    source: (() => {
      // For Docker Hub images, specify the 'docker' remote to avoid
      // "No fingerprint prefix specified for the image" error
      const isDockerImage = ['traefik', 'caddy', 'haproxy', 'nginx'].includes(template.id);
      return {
        type: 'image',
        alias: template.recommendedImage,
        mode: 'pull',
        ...(isDockerImage ? { server: 'docker' } : {}),
      };
    })(),
    config: {
      'limits.cpu': config?.cpu || template.defaultConfig.cpu,
      'limits.memory': config?.memory || template.defaultConfig.memory,
      'security.nesting': 'true',
      ...(template.profileConfig || {}),
      ...(config || {}),
    },
    devices,
    profiles: ['default'],
    ephemeral: false,
  };
}

function extractProxyPorts(devices) {
  if (!devices) return [];
  return Object.entries(devices)
    .filter(([, d]) => d.type === 'proxy')
    .map(([key, d]) => {
      const [, proto, port] = key.match(/proxy-(\w+)-(\d+)/) || [];
      return { hostPort: Number(port), protocol: proto, containerPort: parsePortFromConnect(d.connect) };
    })
    .filter(p => p.hostPort);
}

function parsePortFromConnect(connect) {
  const m = connect?.match(/:(\d+)$/);
  return m ? Number(m[1]) : 0;
}

function envVarsToConfig(envVars) {
  const config = {};
  for (const e of envVars) {
    if (e.key.startsWith('TRAEFIK_') || e.key.startsWith('CADDY_')) {
      config[`environment.${e.key}`] = e.value;
    }
  }
  return config;
}

async function syncLBBackends(client, instanceName, backends, ports) {
  const inst = await client.getInstance(instanceName);
  const currentDevices = inst.devices || {};
  const newDevices = { ...currentDevices };

  // Remove old LB proxy devices
  for (const key of Object.keys(currentDevices)) {
    if (key.startsWith('lb-')) delete newDevices[key];
  }

  // Add new backend proxy devices
  for (const backend of backends || []) {
    for (const target of backend.targets || []) {
      const key = `lb-${backend.name}-${target}`;
      newDevices[key] = { type: 'proxy', listen: `tcp:0.0.0.0:${backend.port}`, connect: `tcp:${target}:${backend.port}` };
    }
  }

  await client.putInstance(instanceName, { ...inst, devices: newDevices });
}

async function syncLBPorts(client, instanceName, ports) {
  const inst = await client.getInstance(instanceName);
  const currentDevices = inst.devices || {};
  const newDevices = { ...currentDevices };

  // Remove old proxy ports
  for (const key of Object.keys(currentDevices)) {
    if (key.startsWith('proxy-')) delete newDevices[key];
  }

  // Add new proxy ports
  for (const p of ports || []) {
    const key = `proxy-${p.protocol}-${p.hostPort}`;
    newDevices[key] = {
      type: 'proxy',
      listen: `${p.protocol}:0.0.0.0:${p.hostPort}`,
      connect: `${p.protocol}:127.0.0.1:${p.containerPort}`,
    };
  }

  await client.putInstance(instanceName, { ...inst, devices: newDevices });
}