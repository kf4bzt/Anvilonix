import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName, isValidMemberName } from '../lib/validate.js';
import { projectInstance, instancePorts } from '../lib/instanceView.js';
import { proxyDevicesFromPorts, proxyDeviceEntry } from '../lib/ports.js';
import { nicDeviceFor, instanceNics } from '../lib/nic.js';
import { validateConfigEdit, mergeConfig, changedKeys, restartRequired } from '../lib/instanceConfig.js';
import { detectPackageManagerCommand, packageManagerFromDetectOutput, updateCountCommand, parseUpdateCount } from '../lib/guestUpdateProbe.js';
import { instanceToTemplateSpec } from '../lib/instanceToTemplateSpec.js';

const ACTIONS = new Set(['start', 'stop', 'restart', 'freeze', 'unfreeze']);
const LOG_SOURCE_RE = /^[A-Za-z0-9._-]+$/;
const VAR_LOG_SOURCE_PREFIX = 'varlog:';
const VAR_LOG_FILE_RE = /^[A-Za-z0-9._-]+$/;
const TEXT_LOG_RE = /(?:\.log(?:\.\d+)?|syslog(?:\.\d+)?|messages(?:\.\d+)?|auth\.log(?:\.\d+)?|daemon\.log(?:\.\d+)?|kern\.log(?:\.\d+)?|user\.log(?:\.\d+)?|debug|dmesg|faillog|lastlog|wtmp|btmp)$/i;

// Build the create-instance spec sent to Incus from a small request body.
function buildCreateSpec(body) {
  const isOci = body.protocol === 'oci';
  const spec = {
    name: body.name,
    type: isOci ? 'container' : (body.type === 'virtual-machine' ? 'virtual-machine' : 'container'),
  };
  if (body.imageFingerprint) {
    spec.source = { type: 'image', fingerprint: body.imageFingerprint };
  } else if (isOci) {
    spec.source = { type: 'image', alias: body.image, server: body.imageServer || 'https://docker.io', protocol: 'oci' };
  } else {
    spec.source = {
      type: 'image',
      alias: body.image,
      server: body.imageServer || 'https://images.linuxcontainers.org',
      protocol: 'simplestreams',
    };
  }
  if (Array.isArray(body.profiles) && body.profiles.length) spec.profiles = body.profiles;
  const config = {};
  if (body.cpu) config['limits.cpu'] = String(body.cpu);
  if (body.memory) config['limits.memory'] = String(body.memory);
  if (Object.keys(config).length) spec.config = config;
  const devices = {};
  if (body.disk) devices.root = { type: 'disk', pool: body.pool || 'default', path: '/', size: String(body.disk) };
  Object.assign(devices, proxyDevicesFromPorts(body.ports));
  // VMs require the agent config drive or they refuse to start ("requires an
  // agent:config disk be added"). The incus CLI adds this automatically; the API
  // does not, so add it ourselves for VMs unless the caller already defined one.
  if (spec.type === 'virtual-machine' && !devices.config) devices.config = { source: 'agent:config', type: 'disk' };
  if (Object.keys(devices).length) spec.devices = devices;
  return spec;
}

export function instanceRoutes({ getServerStore, clientFactory, getUpdatesStore }) {
  const router = Router();
  const operator = requireRole('operator');

  // Resolve the registry entry → live client; writes 404 and returns null if unknown.
  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/instances', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const c = await clientFactory(server);
    const list = await c.listInstances();
    res.json((Array.isArray(list) ? list : []).map((i) => projectInstance(i, server.name)));
  }));

  router.get('/api/servers/:serverId/instances/:name', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.getInstance(req.params.name));
  }));

  router.post('/api/servers/:serverId/instances/:name/action', operator, asyncHandler(async (req, res) => {
    const { action, force, timeout } = req.body || {};
    if (!ACTIONS.has(action)) return res.status(400).json({ error: 'invalid action' });
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.instanceAction(req.params.name, action, { force, timeout }));
  }));

  router.post('/api/servers/:serverId/instances/:name/check-updates', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    if (!inst || inst.status !== 'Running') return res.status(400).json({ error: 'instance is not running' });
    const nowIso = new Date().toISOString();
    const detect = await c.execNonInteractive(req.params.name, detectPackageManagerCommand());
    const pm = packageManagerFromDetectOutput(detect.stdout);
    let entry;
    if (!pm) {
      entry = { checkedAt: nowIso, pending: null, available: false, os: '' };
    } else {
      const counted = await c.execNonInteractive(req.params.name, updateCountCommand(pm));
      const pending = parseUpdateCount(counted.stdout);
      entry = pending === null ? { checkedAt: nowIso, pending: null, available: false, os: pm } : { checkedAt: nowIso, pending, available: true, os: pm };
    }
    await getUpdatesStore().saveGuestUpdateEntry(req.params.serverId, req.params.name, entry);
    res.json(entry);
  }));

  router.get('/api/servers/:serverId/instances/:name/template-spec', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    res.json(instanceToTemplateSpec(inst));
  }));

  router.post('/api/servers/:serverId/instances', operator, asyncHandler(async (req, res) => {
    const body = req.body || {};
    if (!isValidInstanceName(body.name)) return res.status(400).json({ error: 'invalid instance name' });
    if (!body.image && !body.imageFingerprint) return res.status(400).json({ error: 'image or imageFingerprint required' });
    let spec;
    try { spec = buildCreateSpec(body); }
    catch (e) { return res.status(400).json({ error: e.message }); }
    const c = await clientFor(req, res); if (!c) return;
    if (body.network) {
      let net;
      try { net = await c.getNetwork(body.network); } catch { return res.status(400).json({ error: 'unknown network' }); }
      try { spec.devices = { ...(spec.devices || {}), eth0: nicDeviceFor(net, 'eth0') }; }
      catch (e) { return res.status(400).json({ error: e.message }); }
    }
    const target = (typeof body.target === 'string' && body.target && body.target !== 'auto') ? body.target : undefined;
    if (target && !isValidMemberName(target)) return res.status(400).json({ error: 'invalid target member' });
    await c.createInstance(spec, target);
    if (body.start) await c.instanceAction(body.name, 'start');
    res.status(201).json({ ok: true, name: body.name });
  }));

  router.delete('/api/servers/:serverId/instances/:name', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const name = req.params.name;
    // Incus refuses to delete a running instance; stop it first so Delete works regardless of state.
    const inst = await c.getInstance(name);
    if (inst && inst.status === 'Running') {
      // An OCI/app container whose process has exited can still report status "Running"
      // while Incus already considers it stopped, so force-stop throws "already stopped".
      // That's fine — it IS stopped — so swallow that and proceed to delete. Re-throw
      // anything else (e.g. a genuinely un-stoppable instance).
      try {
        await c.instanceAction(name, 'stop', { force: true });
      } catch (err) {
        if (!/already stopped/i.test((err && err.message) || '')) throw err;
      }
    }
    res.json(await c.deleteInstance(name));
  }));

  router.get('/api/servers/:serverId/instances/:name/ports', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    res.json(instancePorts(inst));
  }));

  router.post('/api/servers/:serverId/instances/:name/ports', operator, asyncHandler(async (req, res) => {
    let entry;
    try { entry = proxyDeviceEntry(req.body || {}); }
    catch (e) { return res.status(400).json({ error: e.message }); }
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    if (inst && inst.devices && entry.key in inst.devices) {
      return res.status(409).json({ error: 'port mapping already exists' });
    }
    await c.patchInstance(req.params.name, { devices: { [entry.key]: entry.device } });
    res.status(201).json({ ok: true, key: entry.key });
  }));

  router.delete('/api/servers/:serverId/instances/:name/ports/:key', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const devices = (inst && inst.devices) || {};
    const { key } = req.params;
    if (!devices[key] || devices[key].type !== 'proxy') {
      return res.status(404).json({ error: 'port mapping not found' });
    }
    const newDevices = { ...devices };
    delete newDevices[key];
    await c.putInstance(req.params.name, {
      architecture: inst.architecture,
      config: inst.config,
      devices: newDevices,
      ephemeral: inst.ephemeral,
      profiles: inst.profiles,
      description: inst.description,
    });
    res.json({ ok: true });
  }));

  router.get('/api/servers/:serverId/instances/:name/logs', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    let files = [];
    try { files = await c.listLogs(req.params.name); } catch { files = []; }
    const names = (Array.isArray(files) ? files : []).map((p) => String(p).split('/').pop()).filter(Boolean);
    let varLog = [];
    try {
      const entries = await c.listInstanceDirectory(req.params.name, '/var/log');
      varLog = entries
        .map((entry) => typeof entry === 'string' ? entry : (entry && (entry.name || entry.path)))
        .map((entry) => String(entry || '').split('/').pop())
        .filter((entry) => VAR_LOG_FILE_RE.test(entry) && TEXT_LOG_RE.test(entry) && !/\.(?:gz|xz|bz2|zip|zst)$/i.test(entry))
        .sort((a, b) => a.localeCompare(b));
    } catch { varLog = []; }
    res.json({ sources: ['console', ...names, ...varLog.map((file) => `${VAR_LOG_SOURCE_PREFIX}${file}`)] });
  }));

  router.get('/api/servers/:serverId/instances/:name/logs/:source', operator, asyncHandler(async (req, res) => {
    const { name, source } = req.params;
    const isVarLog = source.startsWith(VAR_LOG_SOURCE_PREFIX);
    const varLogFile = isVarLog ? source.slice(VAR_LOG_SOURCE_PREFIX.length) : '';
    if (source !== 'console' && !isVarLog && (!LOG_SOURCE_RE.test(source) || source.includes('..'))) {
      return res.status(400).json({ error: 'invalid log source' });
    }
    if (isVarLog && (!VAR_LOG_FILE_RE.test(varLogFile) || varLogFile.includes('..'))) {
      return res.status(400).json({ error: 'invalid /var/log file' });
    }
    const c = await clientFor(req, res); if (!c) return;
    let content;
    if (source === 'console') content = await c.getConsoleLog(name);
    else if (isVarLog) content = await c.getInstanceFile(name, `/var/log/${varLogFile}`);
    else content = await c.getLogFile(name, source);
    res.json({ content: content || '' });
  }));

  router.get('/api/servers/:serverId/instances/:name/net-config', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    res.json({ profiles: (inst && inst.profiles) || [], nics: instanceNics(inst) });
  }));

  router.put('/api/servers/:serverId/instances/:name/profiles', operator, asyncHandler(async (req, res) => {
    const { profiles } = req.body || {};
    if (!Array.isArray(profiles) || !profiles.length || !profiles.every((p) => typeof p === 'string' && p)) {
      return res.status(400).json({ error: 'profiles must be a non-empty array of names' });
    }
    const c = await clientFor(req, res); if (!c) return;
    await c.patchInstance(req.params.name, { profiles });
    res.json({ ok: true });
  }));

  router.post('/api/servers/:serverId/instances/:name/nics', operator, asyncHandler(async (req, res) => {
    const { network } = req.body || {};
    const name = (req.body && req.body.name) || 'eth0';
    if (!network || !LOG_SOURCE_RE.test(name)) return res.status(400).json({ error: 'invalid interface or network' });
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    if (inst && inst.devices && name in inst.devices) return res.status(409).json({ error: 'interface already exists' });
    let net;
    try { net = await c.getNetwork(network); } catch { return res.status(400).json({ error: 'unknown network' }); }
    let device;
    try { device = nicDeviceFor(net, name); } catch (e) { return res.status(400).json({ error: e.message }); }
    await c.patchInstance(req.params.name, { devices: { [name]: device } });
    res.status(201).json({ ok: true, key: name });
  }));

  router.delete('/api/servers/:serverId/instances/:name/nics/:key', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const devices = (inst && inst.devices) || {};
    const { key } = req.params;
    if (!devices[key] || devices[key].type !== 'nic') return res.status(404).json({ error: 'interface not found' });
    const newDevices = { ...devices };
    delete newDevices[key];
    await c.putInstance(req.params.name, {
      architecture: inst.architecture, config: inst.config, devices: newDevices,
      ephemeral: inst.ephemeral, profiles: inst.profiles, description: inst.description,
    });
    res.json({ ok: true });
  }));

  router.put('/api/servers/:serverId/instances/:name/config', operator, asyncHandler(async (req, res) => {
    let intent;
    try { intent = validateConfigEdit(req.body || {}); }
    catch (e) { return res.status(e.statusCode || 400).json({ error: e.message }); }
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const current = (inst && inst.config) || {};
    const nextConfig = mergeConfig(current, intent);
    const changed = changedKeys(current, nextConfig);
    await c.putInstance(req.params.name, {
      architecture: inst.architecture,
      config: nextConfig,
      devices: inst.devices,
      ephemeral: inst.ephemeral,
      profiles: inst.profiles,
      description: 'description' in intent ? intent.description : inst.description,
    });
    res.json({ ok: true, restartRequired: restartRequired({ type: inst.type, running: inst.status === 'Running', changed }) });
  }));

  router.post('/api/servers/:serverId/instances/:name/move', operator, asyncHandler(async (req, res) => {
    const target = (req.body && req.body.target) || '';
    if (!isValidMemberName(target)) return res.status(400).json({ error: 'invalid target member' });
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const live = inst && inst.status === 'Running';
    res.json(await c.moveInstance(req.params.name, target, live));
  }));

  return router;
}
