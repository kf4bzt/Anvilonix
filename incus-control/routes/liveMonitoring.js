import { Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { collectFleet } from '../lib/liveMonitoring.js';

export function liveMonitoringRoutes({ getServerStore, clientFactory, token = process.env.MONITORING_TOKEN || '', clock = Date.now }) {
  const router = Router();
  let cached, cachedAt = 0, pending;
  const digest = s => createHash('sha256').update(s).digest();
  router.get('/api/integrations/monitoring/v1/snapshot', async (req,res) => {
    res.set('Cache-Control','no-store');
    if (token.length < 32) return res.status(503).json({error:'Monitoring integration is not configured'});
    const authorization = req.get('authorization') || '';
    const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!timingSafeEqual(digest(supplied), digest(token))) return res.status(401).json({error:'Authentication required'});
    try {
      if (!cached || clock() - cachedAt >= 10000) {
        if (!pending) pending = (async () => {
          const servers = await getServerStore().list();
          cached = await collectFleet({ servers, clientFactory }); cachedAt = clock(); return cached;
        })().finally(() => { pending = null; });
        await pending;
      }
      res.json(cached);
    } catch { res.status(502).json({error:'Monitoring snapshot unavailable'}); }
  });
  return router;
}
