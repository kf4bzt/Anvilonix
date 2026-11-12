import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName } from '../lib/validate.js';
import { classifyConnectionError, runConnectionDiagnostics } from '../lib/connectionDiagnostics.js';

export function connectionDiagnosticRoutes({ getServerStore, clientFactory, tickets, appVersion, consoleSessions }) {
  const router = Router();
  const operator = requireRole('operator');
  const inFlight = new Set();
  router.post('/api/connection-diagnostics/websocket-ticket', operator, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ticket: tickets.issue({ kind: 'connection-doctor' }), version: appVersion });
  });
  router.post('/api/servers/:serverId/instances/:name/console-diagnostic-ticket', operator, asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { serverId, name } = req.params;
    const mode = req.body?.mode || 'auto';
    if (!isValidInstanceName(name) || !['auto', 'shell', 'serial'].includes(mode)) return res.status(400).json({ code: 'invalid_target', error: 'valid instance name and console mode required' });
    const server = await getServerStore().get(serverId);
    if (!server) return res.status(404).json({ code: 'unknown_server', error: 'unknown server' });
    if (consoleSessions.busy(serverId, name)) return res.status(409).json({ code: 'console_session_busy', error: 'Close active dashboard consoles for this instance before running a full session test.' });
    try {
      const client = await clientFactory(server);
      const instance = await client.getInstance(name);
      if (instance?.name !== name || instance.status !== 'Running') return res.status(409).json({ code: 'instance_not_running', error: 'The selected instance must exist and be running.' });
      if (mode !== 'serial' && String(instance.config?.['image.os'] || '').toLowerCase().includes('windows')) return res.status(422).json({ code: 'shell_probe_unsupported', error: 'Use Serial console for this guest. The full shell probe requires a POSIX shell and stty.' });
      const nonce = randomBytes(16).toString('hex');
      res.json({ ticket: tickets.issue({ kind: 'console-session-doctor', serverId, name, mode, nonce }), nonce });
    } catch (error) {
      const classified = classifyConnectionError(error, 'instance');
      res.status(502).json({ code: classified.code, error: classified.summary });
    }
  }));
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
