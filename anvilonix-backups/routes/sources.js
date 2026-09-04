import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret } from '../lib/secretBox.js';

export function sourceRoutes({ getSourceStore, getAnvilonixSecret }) {
  const router = Router();
  const admin = requireRole('admin');

  router.get('/api/sources', asyncHandler(async (_req, res) => {
    res.json({ sources: await getSourceStore().list() });
  }));

  router.post('/api/sources', admin, asyncHandler(async (req, res) => {
    const { name, type, apiUrl, fingerprint, clientCert, clientKey } = req.body || {};
    if (type !== 'incus') return res.status(400).json({ error: 'unsupported source type' });
    if (!name || !apiUrl || !fingerprint || !clientCert || !clientKey) {
      return res.status(400).json({ error: 'name, apiUrl, fingerprint, clientCert, and clientKey are required' });
    }
    if (!getAnvilonixSecret()) return res.status(501).json({ error: 'sources disabled: ANVILONIX_SECRET is not set' });
    const credEnc = encryptSecret({ clientCert, clientKey }, getAnvilonixSecret());
    const source = await getSourceStore().add({ name: String(name).slice(0, 80), type, apiUrl, fingerprint, credEnc });
    res.json({ ok: true, source });
  }));

  router.delete('/api/sources/:id', admin, asyncHandler(async (req, res) => {
    await getSourceStore().remove(req.params.id);
    res.json({ ok: true });
  }));

  return router;
}
