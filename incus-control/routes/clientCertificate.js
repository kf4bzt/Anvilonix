import { Router } from 'express';
import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

// Control's Incus client certificate, for trusting it on an Incus server
// (`incus config trust add-certificate`). The certificate is public; the private key is
// never read here.
export function clientCertificateRoutes({ getConfig }) {
  const router = Router();
  router.get('/api/client-certificate', requireRole('admin'), asyncHandler(async (_req, res) => {
    const cfg = await getConfig();
    let pem;
    try {
      pem = await readFile(cfg.incus.clientCertPath, 'utf8');
    } catch {
      return res.status(404).json({ error: 'Incus Control has no client certificate yet. Create it (see the install guide) and restart Control.' });
    }
    let cert;
    try {
      cert = new X509Certificate(pem);
    } catch {
      return res.status(500).json({ error: 'Incus Control\'s client certificate could not be read.' });
    }
    res.set('Cache-Control', 'no-store').json({
      pem: cert.toString(),
      fingerprint: cert.fingerprint256.replace(/:/g, '').toLowerCase(),
      subject: cert.subject,
      validTo: new Date(cert.validTo).toISOString(),
    });
  }));
  return router;
}
