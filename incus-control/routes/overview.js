import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { summarizeServer, buildFleetTotals } from '../lib/overview.js';
import { matchSourceForServer } from '../lib/anvilonixStatus.js';

export function overviewRoutes({ getServerStore, clientFactory, getUpdatesStore, getConfidenceCache, getAlertStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken }) {
  const router = Router();
  router.get('/api/overview', asyncHandler(async (_req, res) => {
    const servers = await getServerStore().list();
    const updatesSnap = await getUpdatesStore().snapshot();
    // Fetched once for the whole fleet, not per-server — fetchAnvilonixStatus already
    // returns everything (all sources/resources) in one call.
    const anvilonixStatus = fetchAnvilonixStatus ? await fetchAnvilonixStatus({ url: getAnvilonixUrl?.(), token: getAnvilonixStatusToken?.() }) : null;
    const summaries = await Promise.all(servers.map(async (s) => {
      try {
        const client = await clientFactory(s);
        const guestUpdatesByInstance = updatesSnap.guestUpdates[s.id] || {};
        const anvilonixSource = matchSourceForServer(anvilonixStatus?.sources, s);
        const summary = await summarizeServer(client, s.name, guestUpdatesByInstance, { anvilonixStatus, anvilonixSource });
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
