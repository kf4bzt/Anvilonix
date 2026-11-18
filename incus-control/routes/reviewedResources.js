import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName } from '../lib/validate.js';
import { networkAddresses } from '../lib/networkAddresses.js';
import { profileLimitsView, profileLimitsPreview, applyProfileLimits } from '../lib/profileLimits.js';
import { resourceProfileOptions, resourceProfilePreview, createResourceProfile, instanceResourceProfiles, resourceAssignmentPreview, applyResourceAssignment } from '../lib/resourceProfiles.js';
import { nicOptions, nicPreview, applyNic } from '../lib/reviewedNics.js';
import { rootDiskOptions, rootDiskPreview, expandRootDisk, stateQuotaPreview, setStateQuota } from '../lib/rootDiskExpansion.js';
import { startupOptions, startupPreview, applyStartup } from '../lib/startupSettings.js';

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

// Reviewed resource changes the Dashboard drives: network address evidence, profile limits,
// resource profiles, NICs, root disk and VM state quota, and startup settings. Every route is
// administrator-only. Previews only read; each apply re-reads and is bound to the reviewed
// revision or ETag inside its helper, and an uncertain write is reported, never retried.
export function reviewedResourceRoutes({ getServerStore, clientFactory, invalidateDashboard = () => {} }) {
  const router = Router();
  const admin = requireRole('admin');

  async function clientFor(req, res) {
    if (req.params.name !== undefined && !NAME_RE.test(req.params.name)) { res.status(400).json({ error: 'invalid name' }); return null; }
    if (req.params.instance !== undefined && !isValidInstanceName(req.params.instance)) { res.status(400).json({ error: 'invalid instance name' }); return null; }
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }
  // read: GET/POST that never writes. write: invalidates the dashboard cache after success.
  const read = (fn) => asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.set('Cache-Control', 'no-store').json(await fn(c, req));
  });
  const write = (fn) => asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const result = await fn(c, req);
    invalidateDashboard(req.params.serverId);
    res.set('Cache-Control', 'no-store').json(result);
  });
  const body = (req) => req.body || {};
  const instancePath = '/api/servers/:serverId/instances/:instance';

  router.get('/api/servers/:serverId/networks/:name/address-inventory', admin, read((c, req) => networkAddresses(c, req.params.name)));

  const limits = '/api/servers/:serverId/profiles/:name/limits';
  router.get(limits, admin, read(async (c, req) => profileLimitsView(await c.getProfileVersion(req.params.name), req.params.name)));
  router.post(`${limits}/preview`, admin, read(async (c, req) => profileLimitsPreview(await c.getProfileVersion(req.params.name), req.params.name, body(req))));
  router.put(limits, admin, write((c, req) => applyProfileLimits(c, req.params.name, body(req))));

  router.get('/api/servers/:serverId/resource-profiles/options', admin, read((c) => resourceProfileOptions(c)));
  router.post('/api/servers/:serverId/resource-profiles/preview', admin, read((c, req) => resourceProfilePreview(c, body(req))));
  router.post('/api/servers/:serverId/resource-profiles', admin, write((c, req) => createResourceProfile(c, body(req))));
  router.get(`${instancePath}/resource-profiles/options`, admin, read((c, req) => instanceResourceProfiles(c, req.params.instance)));
  router.post(`${instancePath}/resource-profiles/preview`, admin, read((c, req) => resourceAssignmentPreview(c, req.params.instance, body(req))));
  router.post(`${instancePath}/resource-profiles`, admin, write((c, req) => applyResourceAssignment(c, req.params.instance, body(req))));

  router.get(`${instancePath}/network-interfaces/options`, admin, read((c, req) => nicOptions(c, req.params.instance)));
  router.post(`${instancePath}/network-interfaces/preview`, admin, read((c, req) => nicPreview(c, req.params.instance, body(req))));
  router.post(`${instancePath}/network-interfaces`, admin, write((c, req) => applyNic(c, req.params.instance, body(req))));

  router.get(`${instancePath}/root-disk/options`, admin, read((c, req) => rootDiskOptions(c, req.params.instance)));
  router.post(`${instancePath}/root-disk/preview`, admin, read((c, req) => rootDiskPreview(c, req.params.instance, body(req))));
  router.post(`${instancePath}/root-disk`, admin, write((c, req) => expandRootDisk(c, req.params.instance, body(req))));
  router.post(`${instancePath}/root-disk/state-quota/preview`, admin, read((c, req) => stateQuotaPreview(c, req.params.instance, body(req))));
  router.post(`${instancePath}/root-disk/state-quota`, admin, write((c, req) => setStateQuota(c, req.params.instance, body(req))));

  router.get(`${instancePath}/startup-settings/options`, admin, read((c, req) => startupOptions(c, req.params.instance)));
  router.post(`${instancePath}/startup-settings/preview`, admin, read((c, req) => startupPreview(c, req.params.instance, body(req))));
  router.post(`${instancePath}/startup-settings`, admin, write((c, req) => applyStartup(c, req.params.instance, body(req))));

  return router;
}
