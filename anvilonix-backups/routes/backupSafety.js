import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

// The backup queue lock. An export whose outcome is unknown (an error after
// dispatch, or the engine restarting mid-export) keeps the lock so nothing
// replays a heavy export on top of it. It never expires; an admin releases it
// here after checking Incus has no export running (`incus operation list`).
export function backupSafetyRoutes({ getBackupSafety }) {
  const router = Router();

  router.get('/api/backup-safety', asyncHandler(async (_req, res) => {
    res.json(await getBackupSafety().status());
  }));

  router.post('/api/backup-safety/release', requireRole('admin'), asyncHandler(async (req, res) => {
    const { leaseId, confirmInstance, note } = req.body || {};
    if (typeof leaseId !== 'string' || !leaseId) return res.status(400).json({ error: 'leaseId is required' });
    const status = await getBackupSafety().status();
    if (!status.active || status.active.leaseId !== leaseId) return res.status(409).json({ error: 'The backup lock changed; refresh and review it again' });
    if (confirmInstance !== status.active.instance) return res.status(400).json({ error: `Type the instance name (${status.active.instance}) to confirm` });
    if (typeof note !== 'string' || note.trim().length < 5 || note.length > 500) return res.status(400).json({ error: 'Say what you checked (5–500 characters), e.g. "incus operation list empty on incus-lab02"' });
    try {
      const release = await getBackupSafety().release({ leaseId, username: req.session.username, note: note.trim() });
      res.json({ ok: true, release });
    } catch (e) {
      if (e.expose) return res.status(e.statusCode || 409).json({ error: e.message });
      throw e;
    }
  }));

  return router;
}
