import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { normalizeLocalImage } from '../lib/imageNormalize.js';
import { incusArchToSimplestreams } from '../lib/archMap.js';
import { requireRole } from '../auth/auth.js';
import { pruneCachedImages } from '../lib/imagePrune.js';

const DEFAULT_IMAGE_SERVER = 'https://images.linuxcontainers.org';

export function imageRoutes({ getServerStore, clientFactory, fetchRemoteImages, invalidateDashboard = () => {} }) {
  const router = Router();
  const admin = requireRole('admin');
  const FINGERPRINT_RE = /^[a-f0-9]{6,64}$/i;

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/images/remote', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const info = await c.serverInfo();
    const arches = (info && info.environment && info.environment.architectures) || [];
    const arch = incusArchToSimplestreams(arches[0] || '');
    res.json(await fetchRemoteImages({ imageServer: DEFAULT_IMAGE_SERVER, arch }));
  }));

  router.get('/api/servers/:serverId/images/local', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const list = await c.listImages();
    res.json((Array.isArray(list) ? list : []).map(normalizeLocalImage));
  }));

  router.delete('/api/servers/:serverId/images/:fingerprint', admin, asyncHandler(async (req, res) => {
    if (!FINGERPRINT_RE.test(req.params.fingerprint)) return res.status(400).json({ error: 'invalid image fingerprint' });
    const c = await clientFor(req, res); if (!c) return;
    await c.deleteImage(req.params.fingerprint);
    invalidateDashboard(req.params.serverId);
    res.json({ ok: true });
  }));

  router.post('/api/servers/:serverId/images/prune', admin, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const result = await pruneCachedImages(c);
    invalidateDashboard(req.params.serverId);
    res.json(result);
  }));

  return router;
}
