import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName, isValidMemberName } from '../lib/validate.js';
import { projectInstance, instancePorts } from '../lib/instanceView.js';
import { instanceCategory } from '../lib/instanceCategory.js';
import { proxyDeviceEntry } from '../lib/ports.js';
import { nicDeviceFor, instanceNics } from '../lib/nic.js';
import { validateConfigEdit, mergeConfig, changedKeys, restartRequired, validateDiskSize } from '../lib/instanceConfig.js';
import { detectPackageManagerCommand, packageManagerFromDetectOutput, updateCountCommand, parseUpdateCount } from '../lib/guestUpdateProbe.js';
import { instanceToTemplateSpec } from '../lib/instanceToTemplateSpec.js';
import { resolveCreateStorage } from '../lib/createStorageSelection.js';
import { buildCreateSpec } from '../lib/createInstanceSpec.js';
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';
import { matchSourceForServer } from '../lib/anvilonixStatus.js';

const ACTIONS = new Set(['start', 'stop', 'restart', 'freeze', 'unfreeze']);
const LOG_SOURCE_RE = /^[A-Za-z0-9._-]+$/;

// Fixed per-category log tabs. The console tab is always offered; a raw-file
// tab is included in the response only if Incus's listLogs call actually
// reports that file (see the /logs route below).
const LOG_TABS = {
  container: [{ source: 'console', label: 'Console output' }, { source: 'lxc.log', label: 'Startup' }],
  vm: [{ source: 'console', label: 'Boot output' }, { source: 'qemu.log', label: 'Hardware' }],
  oci: [{ source: 'console', label: 'Console (stdout/stderr)' }],
};

export function instanceRoutes({ maintenanceActions, getServerStore, clientFactory, getUpdatesStore, invalidateDashboard = () => {}, fetchAnvilonixStatus, triggerAnvilonixBackup, getAnvilonixUrl, getAnvilonixStatusToken, getAnvilonixTriggerToken }) {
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
    if (req.body?.maintenanceReviewToken !== undefined) {
      const result = await maintenanceActions.execute({ token: req.body.maintenanceReviewToken, username: req.session.username,
        serverId: req.params.serverId, nodeId: `inst:${encodeURIComponent(req.params.name)}`, action, force },
      async server => (await clientFactory(server)).instanceAction(req.params.name, action, { force, timeout }));
      invalidateDashboard(req.params.serverId); return res.json(result);
    }
    const c = await clientFor(req, res); if (!c) return;
    const result = await c.instanceAction(req.params.name, action, { force, timeout });
    invalidateDashboard(req.params.serverId);
    res.json(result);
  }));

  // Proxies to Anvilonix Backups' own machine-token-gated trigger endpoint
  // (routes/trigger.js there) — this route stays behind incus-control's own
  // session/operator auth like every other action here; the separate
  // trigger token only guards the outbound call to Anvilonix and is never
  // sent to the browser.
  router.get('/api/servers/:serverId/instances/:name/anvilonix-backup', operator, asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    if (!getAnvilonixUrl?.() || !getAnvilonixTriggerToken?.()) return res.status(501).json({ error: 'Anvilonix Backups trigger integration is not configured' });
    // Reads sources via the read-only status token, purely to correlate this
    // server to its Anvilonix source id — the actual backup call below uses
    // the separate write-capable trigger token.
    const status = await fetchAnvilonixStatus({ url: getAnvilonixUrl?.(), token: getAnvilonixStatusToken?.() });
    const anvilonixSource = matchSourceForServer(status?.sources, server);
    if (!anvilonixSource) return res.status(404).json({ error: 'no matching Anvilonix source is registered for this server' });
    if (!status?.capabilities?.backupDestinationSelection) return res.status(409).json({ error: 'Update Anvilonix Backups before choosing a backup destination.' });
    const schedule = status.schedules?.find(s => s.sourceId === anvilonixSource.id && s.instance === req.params.name)?.schedule;
    res.json({ ...status.backupDestinations, policyTargetId: schedule?.targetId || null });
  }));

  router.post('/api/servers/:serverId/instances/:name/anvilonix-backup', operator, asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    if (!getAnvilonixUrl?.() || !getAnvilonixTriggerToken?.()) return res.status(501).json({ error: 'Anvilonix Backups trigger integration is not configured' });
    // Reads sources via the read-only status token, purely to correlate this
    // server to its Anvilonix source id — the actual backup call below uses
    // the separate write-capable trigger token.
    const status = await fetchAnvilonixStatus({ url: getAnvilonixUrl?.(), token: getAnvilonixStatusToken?.() });
    const anvilonixSource = matchSourceForServer(status?.sources, server);
    if (!anvilonixSource) return res.status(404).json({ error: 'no matching Anvilonix source is registered for this server' });
    const destination = req.body?.destination;
    if (destination !== undefined) {
      if (!status?.capabilities?.backupDestinationSelection) return res.status(409).json({ error: 'Update Anvilonix Backups before choosing a backup destination.' });
      if (!destination || !['policy', 'local', 'target'].includes(destination.mode) || (destination.mode === 'target' && !status.backupDestinations?.targets?.some(t => t.id === destination.targetId)) || (destination.mode !== 'target' && destination.targetId !== undefined)) return res.status(400).json({ error: 'Invalid or unavailable backup destination' });
    }
    try {
      const result = await triggerAnvilonixBackup({ url: getAnvilonixUrl?.(), token: getAnvilonixTriggerToken?.(), sourceId: anvilonixSource.id, instance: req.params.name, ...(destination ? { destination } : {}) });
      res.json(result);
    } catch (err) {
      res.status(err.statusCode || 502).json({ error: err.message });
    }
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
    invalidateDashboard(req.params.serverId);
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
    const storageTarget = typeof body.target === 'string' && body.target !== 'auto' ? body.target : undefined;
    if (storageTarget && !isValidMemberName(storageTarget)) return res.status(400).json({ error: 'invalid target member' });
    try {
      const { poolName, rootDeviceName } = await resolveCreateStorage(c, body, storageTarget);
      spec = buildCreateSpec(body.disk || body.pool ? { ...body, pool: poolName } : body, { rootDeviceName });
    } catch (e) {
      if (e.statusCode && e.statusCode !== 404) throw e;
      return res.status(400).json({ error: e.statusCode === 404 ? 'Selected profile or storage pool does not exist.' : e.message });
    }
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
    invalidateDashboard(req.params.serverId);
    res.status(201).json({ ok: true, name: body.name });
  }));

  router.delete('/api/servers/:serverId/instances/:name', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const result = await deleteInstanceWithStop(c, req.params.name);
    invalidateDashboard(req.params.serverId);
    res.json(result);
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
    invalidateDashboard(req.params.serverId);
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
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true });
  }));

  router.get('/api/servers/:serverId/instances/:name/logs', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    let inst = {};
    try { inst = await c.getInstance(req.params.name); } catch { inst = {}; }
    const category = instanceCategory(inst);
    let files = [];
    try { files = await c.listLogs(req.params.name); } catch { files = []; }
    const names = new Set((Array.isArray(files) ? files : []).map((p) => String(p).split('/').pop()).filter(Boolean));
    const tabs = LOG_TABS[category].filter((tab) => tab.source === 'console' || names.has(tab.source));
    res.json({ category, tabs });
  }));

  router.get('/api/servers/:serverId/instances/:name/logs/:source', operator, asyncHandler(async (req, res) => {
    const { name, source } = req.params;
    if (source !== 'console' && (!LOG_SOURCE_RE.test(source) || source.includes('..'))) {
      return res.status(400).json({ error: 'invalid log source' });
    }
    const c = await clientFor(req, res); if (!c) return;
    const content = source === 'console' ? await c.getConsoleLog(name) : await c.getLogFile(name, source);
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
    invalidateDashboard(req.params.serverId);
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
    invalidateDashboard(req.params.serverId);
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
    invalidateDashboard(req.params.serverId);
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
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true, restartRequired: restartRequired({ type: inst.type, running: inst.status === 'Running', changed }) });
  }));

  router.put('/api/servers/:serverId/instances/:name/disk', operator, asyncHandler(async (req, res) => {
    const check = validateDiskSize(req.body && req.body.size);
    if (!check.ok) return res.status(400).json({ error: check.error });
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    // Root device may be inherited from a profile (not on the instance's own `devices`) —
    // read the effective one from expanded_devices for its pool/path, then write the merged
    // result onto the INSTANCE directly (a normal device override), never touching the
    // profile. Same "merge onto what exists" reasoning as the storage-pool per-member PUT
    // fix earlier — patchInstance's devices map merges by key, but each device's own value
    // is still replaced wholesale, so this app must send the whole merged root object.
    const base = (inst && inst.expanded_devices && inst.expanded_devices.root) || (inst && inst.devices && inst.devices.root) || { type: 'disk', pool: 'default', path: '/' };
    if (base.type !== 'disk') return res.status(400).json({ error: 'instance has no editable root disk device' });
    const nextRoot = { ...base };
    if (check.size) nextRoot.size = check.size; else delete nextRoot.size;
    await c.patchInstance(req.params.name, { devices: { root: nextRoot } });
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true });
  }));

  router.post('/api/servers/:serverId/instances/:name/move', operator, asyncHandler(async (req, res) => {
    const target = (req.body && req.body.target) || '';
    if (!isValidMemberName(target)) return res.status(400).json({ error: 'invalid target member' });
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const live = inst && inst.status === 'Running';
    const result = await c.moveInstance(req.params.name, target, live);
    invalidateDashboard(req.params.serverId);
    res.json(result);
  }));

  return router;
}
