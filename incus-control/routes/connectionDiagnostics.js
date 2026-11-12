import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName } from '../lib/validate.js';
import { runConnectionDiagnostics } from '../lib/connectionDiagnostics.js';

export function connectionDiagnosticRoutes({ getServerStore, clientFactory, tickets, appVersion }) {
  const router = Router();
  const operator = requireRole('operator');
  const inFlight = new Set();
  router.post('/api/connection-diagnostics/websocket-ticket', operator, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ticket: tickets.issue({ kind: 'connection-doctor' }), version: appVersion });
  });
  router.post('/api/servers/:serverId/connection-diagnostics', operator, asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const instanceName = req.body?.instanceName;
    if (instanceName !== undefined && !isValidInstanceName(instanceName)) {
      return res.status(400).json({ error: 'valid instance name required' });
    }
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const key = `${server.id}:${instanceName || ''}`;
    if (inFlight.has(key)) return res.status(409).json({ error: 'A check for this target is still running. Wait before retrying.' });
    inFlight.add(key);
    const pending = new Set();
    try {
      const report = await runConnectionDiagnostics({ server, instanceName, clientFactory, track: promise => {
        pending.add(promise);
        promise.then(() => pending.delete(promise), () => pending.delete(promise));
      } });
      res.json({ ...report, version: appVersion });
    } finally {
      // A timed-out upstream operation may still be winding down. Do not start
      // overlapping probes until it settles.
      if (pending.size) Promise.allSettled([...pending]).then(() => inFlight.delete(key));
      else inFlight.delete(key);
    }
  }));
  return router;
}
