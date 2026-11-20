import { Router } from 'express';
const handle = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(error => [400, 422, 502].includes(error.statusCode) ? res.status(error.statusCode).json({ error: error.message }) : next(error));
export function settingsRoutes({ settings, requireAuth, requireAdmin }) {
  const router = Router();
  router.use('/api/settings/incus-control', requireAuth, requireAdmin);
  router.use('/api/settings/incus-control', (req, res, next) => {
    if (req.method !== 'GET' && req.get('origin')) {
      try { if (new URL(req.get('origin')).host !== req.get('host')) return res.status(403).json({ error: 'Cross-origin settings changes are not allowed' }); }
      catch { return res.status(403).json({ error: 'Invalid request origin' }); }
    }
    res.set('Cache-Control', 'no-store'); next();
  });
  router.get('/api/settings/incus-control', (req, res) => res.json(settings.describe()));
  router.post('/api/settings/incus-control/test', handle(async (req, res) => res.json(await settings.test(req.body))));
  router.put('/api/settings/incus-control', handle(async (req, res) => res.json(await settings.save(req.body))));
  router.delete('/api/settings/incus-control', handle(async (req, res) => res.json(await settings.disconnect())));
  return router;
}
