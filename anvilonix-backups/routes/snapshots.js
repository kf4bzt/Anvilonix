import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidSnapshotName } from '../lib/snapshotName.js';
import { performSnapshot as incusPerformSnapshot, restoreSnapshot as incusRestoreSnapshot } from '../lib/incusSnapshot.js';
import { performSnapshot as dockerPerformSnapshot, restoreSnapshot as dockerRestoreSnapshot, listSnapshots as dockerListSnapshots } from '../lib/dockerSnapshot.js';
import { parseSchedule, nextDue } from '../lib/backupSchedule.js';
import { decryptSecret } from '../lib/secretBox.js';

export function snapshotRoutes({ getSourceStore, incusClientFactory, dockerClientFactory, getAnvilonixSecret, getSnapshotStore }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const source = await getSourceStore().get(req.params.sourceId);
    if (!source) { res.status(404).json({ error: 'unknown source' }); return null; }
    const raw = await getSourceStore().getRaw(req.params.sourceId);
    const cred = decryptSecret(raw.credEnc, getAnvilonixSecret());
    const sourceWithCred = { ...source, ...cred };
    const factory = source.type === 'docker' ? dockerClientFactory : incusClientFactory;
    return { source, sourceWithCred, client: factory(sourceWithCred) };
  }

  // Snapshots never leave the source (Incus keeps them on the Incus host,
  // Docker snapshots are locally tagged images) — unlike backups, there is no
  // Anvilonix-owned storage to list from. The source itself is authoritative.
  router.get('/api/sources/:sourceId/instances/:name/snapshots', asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    const snapshots = ctx.source.type === 'docker'
      ? await dockerListSnapshots({ client: ctx.client, instance: req.params.name })
      : (await ctx.client.listSnapshots(req.params.name) || []).map((s) => ({ name: s.name, createdAt: s.created_at || '' }));
    snapshots.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.json({ snapshots });
  }));

  router.post('/api/sources/:sourceId/instances/:name/snapshots', operator, asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    const result = ctx.source.type === 'docker'
      ? await dockerPerformSnapshot({ client: ctx.client, instance: req.params.name })
      : await incusPerformSnapshot({ client: ctx.client, instance: req.params.name });
    res.json({ ok: true, name: result.name });
  }));

  router.delete('/api/sources/:sourceId/instances/:name/snapshots/:snapshot', operator, asyncHandler(async (req, res) => {
    if (!isValidSnapshotName(req.params.snapshot)) return res.status(400).json({ error: 'invalid snapshot name' });
    const ctx = await clientFor(req, res); if (!ctx) return;
    if (ctx.source.type === 'docker') {
      const existing = await dockerListSnapshots({ client: ctx.client, instance: req.params.name });
      const match = existing.find((s) => s.name === req.params.snapshot);
      if (match) await ctx.client.removeImage(match.id);
    } else {
      await ctx.client.deleteSnapshot(req.params.name, req.params.snapshot);
    }
    res.json({ ok: true });
  }));

  // Incus restores a snapshot in place (no delete/recreate); Docker still has
  // to recreate the container from the committed image, and volumes are not
  // part of a snapshot in the first place — the UI's confirmation names this
  // difference explicitly rather than using one generic warning for both.
  router.post('/api/sources/:sourceId/instances/:name/snapshots/:snapshot/restore', operator, asyncHandler(async (req, res) => {
    if (!isValidSnapshotName(req.params.snapshot)) return res.status(400).json({ error: 'invalid snapshot name' });
    const ctx = await clientFor(req, res); if (!ctx) return;
    if (ctx.source.type === 'docker') {
      await dockerRestoreSnapshot({ client: ctx.client, instance: req.params.name, snapshotName: req.params.snapshot });
    } else {
      await incusRestoreSnapshot({ client: ctx.client, instance: req.params.name, snapshotName: req.params.snapshot });
    }
    res.json({ ok: true });
  }));

  router.get('/api/sources/:sourceId/instances/:name/snapshot-schedule', asyncHandler(async (req, res) => {
    res.json({ schedule: await getSnapshotStore().getSchedule(req.params.sourceId, req.params.name) });
  }));

  router.put('/api/sources/:sourceId/instances/:name/snapshot-schedule', operator, asyncHandler(async (req, res) => {
    const parsed = parseSchedule(req.body || {});
    const nextDueAt = parsed.enabled ? nextDue(parsed, Date.now()) : null;
    const saved = await getSnapshotStore().setSchedule(req.params.sourceId, req.params.name, { ...parsed, nextDueAt });
    res.json({ ok: true, schedule: saved });
  }));

  router.get('/api/snapshot-runs', asyncHandler(async (req, res) => {
    const runs = await getSnapshotStore().listRuns({ limit: Number(req.query.limit) || 100, sourceId: req.query.sourceId, instance: req.query.instance });
    res.json({ runs });
  }));

  return router;
}
