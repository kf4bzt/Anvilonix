import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { summarizeServer, buildFleetTotals } from '../lib/overview.js';

export function overviewRoutes({ getServerStore, clientFactory, getUpdatesStore, getConfidenceCache, getAlertStore }) {
  const router = Router();
  router.get('/api/overview', asyncHandler(async (_req, res) => {
    const servers = await getServerStore().list();
    const updatesSnap = await getUpdatesStore().snapshot();
    const summaries = await Promise.all(servers.map(async (s) => {
      try {
        const client = await clientFactory(s);
        const guestUpdatesByInstance = updatesSnap.guestUpdates[s.id] || {};
        const summary = await summarizeServer(client, s.name, guestUpdatesByInstance);
        getConfidenceCache?.().set(s.id, summary.confidence);
        return { id: s.id, name: s.name, ...summary };
      } catch {
        return { id: s.id, name: s.name, reachable: false };
      }
    }));
    const { active } = await getAlertStore().snapshot();
    const totals = buildFleetTotals(summaries, { updatesSnap, alertsActive: active });
    res.json({ totals, servers: summaries });
  }));
  return router;
}
