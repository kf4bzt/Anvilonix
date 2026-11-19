import { imageCleanupOptions, imageCleanupPreview, applyImageCleanup } from '../lib/reviewedImagePrune.js';
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { normalizeLocalImage } from '../lib/imageNormalize.js';
import { incusArchToSimplestreams } from '../lib/archMap.js';
import { requireRole } from '../auth/auth.js';
import { pruneCachedImages } from '../lib/imagePrune.js';
import { publishPreview, publishImage } from '../lib/publishImage.js';
import { isValidInstanceName } from '../lib/validate.js';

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

  // Golden images: publish an instance's disk as a local image (see lib/publishImage.js).
  const publishing = new Set();
  const publishPath = '/api/servers/:serverId/instances/:name/publish-image';
  router.post(publishPath + '/preview', admin, asyncHandler(async (req, res) => {
    if (!isValidInstanceName(req.params.name)) return res.status(400).json({ error: 'invalid instance name' });
    const c = await clientFor(req, res); if (!c) return;
    res.set('Cache-Control', 'no-store').json(await publishPreview(c, req.params.name, req.body?.alias));
  }));
  router.post(publishPath, admin, asyncHandler(async (req, res) => {
    if (!isValidInstanceName(req.params.name)) return res.status(400).json({ error: 'invalid instance name' });
    const key = `${req.params.serverId}/${req.params.name}`;
    if (publishing.has(key)) return res.status(409).json({ error: 'An image is already being published from this instance' });
    const c = await clientFor(req, res); if (!c) return;
    publishing.add(key);
    try {
      const b = req.body || {};
      const result = await publishImage(c, req.params.name, { alias: b.alias, description: b.description ?? '', prepare: b.prepare !== false, uuid: b.uuid, user: req.session?.username });
      invalidateDashboard(req.params.serverId);
      res.status(201).json(result);
    } finally { publishing.delete(key); }
  }));
  router.get('/api/servers/:serverId/images/published', admin, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const list = await c.listImages();
    res.set('Cache-Control', 'no-store').json((Array.isArray(list) ? list : []).filter((i) => i?.properties?.['anvilonix.source']).map((i) => ({
      alias: i.aliases?.[0]?.name || '', fingerprint: i.fingerprint || '', type: i.type || 'container',
      description: i.properties.description || '', source: i.properties['anvilonix.source'], sourceUuid: i.properties['anvilonix.source-uuid'] || '',
      publishedBy: i.properties['anvilonix.published-by'] || '', prepared: i.properties['anvilonix.prepared'] === 'true',
      size: Number(i.size) || 0, uploadedAt: i.uploaded_at || '',
    })));
  }));

  const cleanupPath='/api/servers/:serverId/image-cleanup',cleaning=new Set();
  router.get(cleanupPath+'/options',admin,asyncHandler(async(req,res)=>{
    const c=await clientFor(req,res);if(c)res.set('Cache-Control','no-store').json(await imageCleanupOptions(c));
  }));
  router.post(cleanupPath+'/preview',admin,asyncHandler(async(req,res)=>{
    const c=await clientFor(req,res);if(c)res.set('Cache-Control','no-store').json(await imageCleanupPreview(c));
  }));
  router.post(cleanupPath,admin,asyncHandler(async(req,res)=>{
    if(req.body?.confirmServerId!==req.params.serverId)return res.status(400).json({error:'Confirm the exact connection ID'});
    if(cleaning.has(req.params.serverId))return res.status(409).json({error:'Image cleanup is already running'});
    const c=await clientFor(req,res);if(!c)return;
    cleaning.add(req.params.serverId);
    try{res.json(await applyImageCleanup(c,req.body));}finally{invalidateDashboard(req.params.serverId);cleaning.delete(req.params.serverId);}
  }));

  return router;
}
