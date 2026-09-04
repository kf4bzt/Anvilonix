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
    const { name, type, apiUrl, fingerprint, host, port, ca, clientCert, clientKey } = req.body || {};
    if (type !== 'incus' && type !== 'docker') return res.status(400).json({ error: 'unsupported source type' });
    if (!name || !clientCert || !clientKey) {
      return res.status(400).json({ error: 'name, clientCert, and clientKey are required' });
    }
    if (type === 'incus' && (!apiUrl || !fingerprint)) {
      return res.status(400).json({ error: 'apiUrl and fingerprint are required for an incus source' });
    }
    if (type === 'docker' && !host) {
      return res.status(400).json({ error: 'host is required for a docker source' });
    }
    if (!getAnvilonixSecret()) return res.status(501).json({ error: 'sources disabled: ANVILONIX_SECRET is not set' });
    const credEnc = encryptSecret({ clientCert, clientKey }, getAnvilonixSecret());
    const record = type === 'incus'
      ? { name: String(name).slice(0, 80), type, apiUrl, fingerprint, credEnc }
      : { name: String(name).slice(0, 80), type, host, port: port || 2376, ca, credEnc };
    const source = await getSourceStore().add(record);
    res.json({ ok: true, source });
  }));

  router.delete('/api/sources/:id', admin, asyncHandler(async (req, res) => {
    await getSourceStore().remove(req.params.id);
    res.json({ ok: true });
  }));

  return router;
}
