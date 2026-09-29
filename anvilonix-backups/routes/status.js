import { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { asyncHandler } from '../lib/asyncHandler.js';
import { parseRemoteKey } from '../lib/remoteKey.js';

function tokensMatch(provided, expected) {
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Separately token-gated (not the admin session cookie) — meant to be polled
// machine-to-machine by Incus Control, not opened by a browser session. Mounted
// before the session-cookie middleware in server.js so it never depends on one.
export function statusRoutes({ getSourceStore, getBackupStore, storageTarget, getAnvilonixStatusToken }) {
  const router = Router();

  router.get('/api/status', asyncHandler(async (req, res) => {
    const token = getAnvilonixStatusToken();
    if (!token) return res.status(501).json({ error: 'status API disabled: ANVILONIX_STATUS_TOKEN is not set' });
    const auth = req.headers.authorization || '';
    const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!provided || !tokensMatch(provided, token)) return res.status(401).json({ error: 'unauthorized' });

    const sources = await getSourceStore().list();
    const entries = await storageTarget.listAll();

    // Schedules, independent of resources below: a freshly-created schedule with
    // no successful run yet has no local backup on disk (so it'd never appear in
    // `resources`, which is grouped from storage) but is still real configuration
    // a caller (incus-control's confidence scoring) needs to see, distinct from
    // "no off-site backup is configured for this workload at all".
    const scheduleMap = await getBackupStore().listSchedules();
    const schedules = Object.entries(scheduleMap).map(([key, schedule]) => {
      const spaceIdx = key.indexOf(' ');
      return { sourceId: key.slice(0, spaceIdx), instance: key.slice(spaceIdx + 1), schedule };
    });

    // Grouped from storage directly, not from schedules/runs — an on-demand
    // "Back up now" resource with no schedule (and therefore no recorded run,
    // see lib/backupScheduler.js) must still be reported.
    const grouped = new Map();
    let bytesUsed = 0;
    for (const entry of entries) {
      const parsed = parseRemoteKey(entry.key);
      if (!parsed) continue;
      bytesUsed += entry.size;
      const groupKey = `${parsed.sourceId} ${parsed.instance}`;
      const list = grouped.get(groupKey) || [];
      list.push({ ...parsed, size: entry.size, mtime: entry.mtime });
      grouped.set(groupKey, list);
    }

    const resources = await Promise.all([...grouped.values()].map(async (list) => {
      list.sort((a, b) => (a.mtime < b.mtime ? 1 : -1)); // newest first
      const { sourceId, instance } = list[0];
      const [schedule, runs] = await Promise.all([
        getBackupStore().getSchedule(sourceId, instance),
        getBackupStore().listRuns({ sourceId, instance, limit: 1 }),
      ]);
      return {
        sourceId, instance,
        latestBackup: { name: list[0].name, bytes: list[0].size, createdAt: list[0].mtime },
        backupCount: list.length,
        schedule: schedule || null,
        lastRun: runs[0] || null,
      };
    }));

    res.json({
      sources,
      capabilities: { backupDestinationSelection: true },
      backupDestinations: {
        local: storageTarget.location?.('') || 'Configured local storage',
        targets: (await getBackupStore().listTargets()).filter(t => ['s3', 'sftp'].includes(t.type)).map(t => ({ id: t.id, name: t.name, type: t.type })),
      },
      resources,
      schedules,
      storage: { bytesUsed, backupCount: entries.length },
    });
  }));

  return router;
}
