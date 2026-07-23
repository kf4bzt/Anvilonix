import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { normalizeLocalImage } from '../lib/imageNormalize.js';
import { incusArchToSimplestreams } from '../lib/archMap.js';

const DEFAULT_IMAGE_SERVER = 'https://images.linuxcontainers.org';

export function imageRoutes({ getServerStore, clientFactory, fetchRemoteImages }) {
  const router = Router();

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

  return router;
}
