import { Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { collectFleet } from '../lib/liveMonitoring.js';

const digest = s => createHash('sha256').update(s).digest();
// Bearer MONITORING_TOKEN, shared with Anvilonix Monitoring.
export function monitoringAuth(token) {
  return (req,res,next) => {
    res.set('Cache-Control','no-store');
    if (token.length < 32) return res.status(503).json({error:'Monitoring integration is not configured'});
    const authorization = req.get('authorization') || '';
    const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!timingSafeEqual(digest(supplied), digest(token))) return res.status(401).json({error:'Authentication required'});
    next();
  };
}

export function liveMonitoringRoutes({ getServerStore, clientFactory, token = process.env.MONITORING_TOKEN || '', clock = Date.now }) {
  const router = Router();
  let cached, cachedAt = 0, pending;
  router.get('/api/integrations/monitoring/v1/snapshot', monitoringAuth(token), async (req,res) => {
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
