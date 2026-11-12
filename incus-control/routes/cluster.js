import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { normalizeMember, sumMemberStorage } from '../lib/clusterView.js';
import { isValidMemberName, isValidHostPort } from '../lib/validate.js';
import { buildJoinToken } from '../lib/clusterToken.js';

export function clusterRoutes({ maintenanceActions, getServerStore, clientFactory, discoverFingerprint, getUpdatesStore }) {
  const router = Router();
  const admin = requireRole('admin');

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/cluster', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const cluster = await c.getCluster().catch(() => ({ enabled: false }));
    if (!cluster || !cluster.enabled) return res.json({ enabled: false });
    const raw = await c.listClusterMembers().catch(() => []);
    const memberVersions = (await getUpdatesStore().snapshot()).daemon[req.params.serverId]?.members || {};
    // Pool list is cluster-wide (same pools exist on every member by name), fetched once
    // and reused per member below — each member still needs its OWN resources call per
    // pool since usage differs per member, but this avoids re-listing pools N times.
    const pools = await c.listStoragePools().catch(() => []);
    const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
      const name = m.server_name || m.name;
      // In parallel, not sequential — same reasoning as the existing state fetch: this
      // route already fans out one call per member, more alongside it doesn't add a
      // round-trip. Best-effort: an offline member or an older Incus without the
      // resources_cpu_flags extension just gets empty cpuVendor/cpuModel, not a failure.
      const [state, resources, poolSpaces] = await Promise.all([
        c.getClusterMemberState(name).catch(() => null),
        c.getResources(name).catch(() => null),
        Promise.all((Array.isArray(pools) ? pools : []).map((p) => c.storagePoolResources(p.name, name).catch(() => null))),
      ]);
      return normalizeMember(m, state, memberVersions[name], resources, sumMemberStorage(poolSpaces));
    }));
    res.json({ enabled: true, members });
  }));

  for (const action of ['evacuate', 'restore']) {
    router.post(`/api/servers/:serverId/cluster/members/:member/${action}`, admin, asyncHandler(async (req, res) => {
      if (req.body?.maintenanceReviewToken !== undefined) return res.json(await maintenanceActions.execute({ token: req.body.maintenanceReviewToken,
        username: req.session.username, serverId: req.params.serverId, nodeId: `host:${encodeURIComponent(req.params.member)}`,
        action, confirmMember: req.body.confirmMember }, async server => (await clientFactory(server)).updateClusterMemberState(req.params.member, action)));
      const c = await clientFor(req, res); if (!c) return;
      res.json(await c.updateClusterMemberState(req.params.member, action));
    }));
  }

  router.post('/api/servers/:serverId/cluster/enable', admin, asyncHandler(async (req, res) => {
    const serverName = ((req.body && req.body.serverName) || '').trim();
    const httpsAddress = ((req.body && req.body.httpsAddress) || '').trim();
    if (!isValidMemberName(serverName)) return res.status(400).json({ error: 'invalid member name' });
    if (httpsAddress && !isValidHostPort(httpsAddress)) return res.status(400).json({ error: 'cluster address must be host:port (no scheme)' });
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const c = await clientFactory(server);
    const existing = await c.getCluster().catch(() => null);
    if (existing && existing.enabled) return res.status(409).json({ error: 'clustering is already enabled' });
    if (httpsAddress) await c.setServerConfig({ 'cluster.https_address': httpsAddress });
    await c.enableCluster(serverName);
    // Enabling clustering rotates the server cert (and may move the API to cluster.https_address).
    // Update THIS environment in place so it keeps working — no re-adding. Best-effort: if the
    // new endpoint isn't reachable yet, leave the fingerprint and let the admin use Refresh.
    const patch = {};
    const newApiUrl = httpsAddress ? `https://${httpsAddress}` : server.apiUrl;
    if (httpsAddress && newApiUrl !== server.apiUrl) patch.apiUrl = newApiUrl;
    let fingerprintError = null;
    if (discoverFingerprint) {
      try { patch.fingerprint = await discoverFingerprint(newApiUrl); }
      catch (e) { fingerprintError = e.message; }
    }
    if (Object.keys(patch).length) await getServerStore().update(req.params.serverId, patch);
    res.json({ ok: true, updated: patch, fingerprintError });
  }));

  router.post('/api/servers/:serverId/refresh-fingerprint', admin, asyncHandler(async (req, res) => {
    if (!discoverFingerprint) return res.status(501).json({ error: 'fingerprint discovery not available' });
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const fingerprint = await discoverFingerprint(server.apiUrl);
    await getServerStore().update(req.params.serverId, { fingerprint });
    res.json({ ok: true, fingerprint });
  }));

  router.post('/api/servers/:serverId/cluster/members', admin, asyncHandler(async (req, res) => {
    const serverName = ((req.body && req.body.serverName) || '').trim();
    if (!isValidMemberName(serverName)) return res.status(400).json({ error: 'invalid member name' });
    const c = await clientFor(req, res); if (!c) return;
    const result = await c.createClusterMember(serverName);
    // Incus returns the join-token components in the operation's `metadata`; the pasteable
    // token is that struct base64-encoded (same as `incus cluster add`).
    const token = buildJoinToken(result);
    if (!token) return res.status(502).json({ error: 'Incus did not return a join token' });
    res.json({ member: serverName, token });
  }));

  router.delete('/api/servers/:serverId/cluster/members/:member', admin, asyncHandler(async (req, res) => {
    const force = req.query.force === '1' || req.query.force === 'true';
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.deleteClusterMember(req.params.member, force));
  }));

  return router;
}
