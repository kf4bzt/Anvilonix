import { describeRunLocation, remoteLocation } from '../lib/runLocations.js';
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { backupFileName, isValidBackupName, backupName as generateBackupName } from '../lib/backup.js';
import { performBackup, copyToRemote, pruneLocalRetention, pruneRemoteRetention } from '../lib/performBackup.js';
import { restoreBackup } from '../lib/restoreBackup.js';
import { dockerBackup } from '../lib/dockerBackup.js';
import { dockerRestore } from '../lib/dockerRestore.js';
import { parseSchedule, nextDue } from '../lib/backupSchedule.js';
import { decryptSecret } from '../lib/secretBox.js';
import { remoteDir, remoteKey } from '../lib/remoteKey.js';
import { makeUploader as realMakeUploader } from '../lib/backupTargets/index.js';
import { ensurePolicySchedules } from '../lib/policySync.js';

export function backupRoutes({ getSourceStore, incusClientFactory, dockerClientFactory, openBackupStream, storageTarget, getAnvilonixSecret, getBackupStore, makeUploader = realMakeUploader, tmpDir, runExport }) {
  const router = Router();
  const operator = requireRole('operator');

  async function clientFor(req, res) {
    const source = await getSourceStore().get(req.params.sourceId);
    if (!source) { res.status(404).json({ error: 'unknown source' }); return null; }
    const raw = await getSourceStore().getRaw(req.params.sourceId);
    const cred = decryptSecret(raw.credEnc, getAnvilonixSecret());
    // `source` (credential-stripped) is safe to hand to route logic/logging;
    // `sourceWithCred` is only for building a live connection (Incus/Docker
    // client, export stream) and must never be sent back in an HTTP response.
    const sourceWithCred = { ...source, ...cred };
    const factory = source.type === 'docker' ? dockerClientFactory : incusClientFactory;
    return { source, sourceWithCred, client: factory(sourceWithCred) };
  }

  // Reads Anvilonix's own storage, never the source: the on-source copy is
  // deleted right after export (see the create route below), so the source
  // itself has no record of a backup once it exists here. Anvilonix's storage
  // is the sole source of truth for what backups exist.
  router.get('/api/sources/:sourceId/instances/:name/backups', asyncHandler(async (req, res) => {
    const source = await getSourceStore().get(req.params.sourceId);
    if (!source) return res.status(404).json({ error: 'unknown source' });
    const prefix = remoteDir(source.id, req.params.name);
    const keys = await storageTarget.list(prefix);
    const backups = await Promise.all(keys.map(async (key) => {
      const info = await storageTarget.stat(key);
      const name = key.slice(prefix.length).replace(/\.tar\.gz$/, '');
      return { name, file: backupFileName(req.params.name, name), bytes: info.size, createdAt: info.mtime, expiresAt: '', instanceOnly: false, optimizedStorage: true };
    }));
    backups.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)); // newest first
    res.json({ backups });
  }));

  // Fire-and-poll, same pattern and same reason as routes/trigger.js: a large
  // instance's export plus an off-site upload can run well past any proxy's
  // request timeout (Cloudflare's edge included, but any reverse proxy or
  // even the browser's own fetch timeout can trip on this too) — holding the
  // response open for the whole pipeline reports a false failure to the
  // caller while the backup goes on to succeed (or, worse, silently hangs
  // against a slow/unresponsive remote target with no way to observe it, since
  // nothing gets logged until the promise actually settles). Record a
  // 'running' row and respond immediately; /api/backup-runs (already polled
  // by loadRuns() in the frontend) reflects the real outcome once it's done.
  router.post('/api/sources/:sourceId/instances/:name/backups', operator, asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    const instance = req.params.name;
    const targetId = req.body && req.body.targetId;
    const portable = !!(req.body && req.body.portable);
    const schedule = await getBackupStore().getSchedule(ctx.source.id, instance);

    const startedAt = new Date().toISOString();
    const run = await getBackupStore().recordRun({ sourceId: ctx.source.id, instance, startedAt, origin: 'backups', ...(req.session?.username ? { username: req.session.username } : {}), status: runExport ? 'queued' : 'running', destination: { mode: targetId ? 'target' : 'local', ...(targetId ? { targetId } : {}) }, bytes: 0, name: '', error: '', remoteStatus: '', remoteError: '' });
    res.json({ ok: true, runId: run.id, status: runExport ? 'queued' : 'running' });

    let localLocation;
    let status = 'success'; let bytes = 0; let name = ''; let error = ''; let remoteStatus = ''; let remoteError = ''; let remoteDestination = ''; let safeReason = null;
    try {
      const result = runExport ? await runExport({runId:run.id,source:ctx.sourceWithCred,instance,client:ctx.client,storageTarget,openBackupStream,portable:portable,onStart:()=>getBackupStore().updateRun(run.id,{status:'running'})}) : ctx.source.type === 'docker'
        ? await dockerBackup({ source: ctx.sourceWithCred, instance, backupName: generateBackupName(), client: ctx.client, storageTarget, tmpDir, runExport })
        : await performBackup({ source: ctx.sourceWithCred, instance, client: ctx.client, storageTarget, openBackupStream, portable });
      name = result.name; bytes = result.bytes; localLocation = result.localLocation;

      // Additional off-site copy, best-effort: never fails a backup that
      // already succeeded locally, and an unknown/deleted target is a no-op
      // rather than an error (the local copy is still the one that matters).
      if (targetId) {
        try {
          const target = await getBackupStore().getRawTarget(targetId);
          if (target) {
            remoteDestination = remoteLocation(target, ctx.source.id, instance, name);
            const secret = decryptSecret(target.secretEnc, getAnvilonixSecret());
            const remoteUploader = makeUploader(target, secret);
            await getBackupStore().appendBackupDiagnostic(run.id,{kind:'phase',phase:'offsite-copy'}).catch(()=>{});
            await copyToRemote({ sourceId: ctx.source.id, instance, backupName: name, storageTarget, remoteUploader });
            if (schedule) await pruneRemoteRetention({ sourceId: ctx.source.id, instance, remoteUploader, retention: schedule.retention });
            remoteStatus = 'success';
            await getBackupStore().appendBackupDiagnostic(run.id,{kind:'phase',phase:'offsite-copied'}).catch(()=>{});
          }
        } catch (err) {
          remoteStatus = 'failed';
          await getBackupStore().appendBackupDiagnostic(run.id,{kind:'phase',phase:'offsite-failed'}).catch(()=>{});
          remoteError = err.message || String(err);
          console.error(`[anvilonix-backups] remote copy to target ${targetId} failed for ${ctx.source.id}/${instance}: ${remoteError}`);
        }
      }
      if (schedule) await pruneLocalRetention({ sourceId: ctx.source.id, instance, storageTarget, retention: schedule.retention });
    } catch (err) {
      status = err.backupDeferred ? 'deferred' : err.backupUncertain ? 'needs-review' : 'failed'; safeReason = err.safeReason || null;
      error = err.message || String(err);
      console.error(`[anvilonix-backups] manual backup failed for ${ctx.source.id}/${instance}: ${error}`);
    }

    // Response was already sent above — a failure here must not reach
    // asyncHandler's next(), there'd be no client left to report it to.
    try {
      await getBackupStore().updateRun(run.id, { finishedAt: new Date().toISOString(), status, safetyReason: safeReason || (['deferred','needs-review'].includes(status)?error:null), bytes, name, error, remoteStatus, remoteError, localLocation, remoteDestination });
    } catch (err) {
      console.error(`[anvilonix-backups] manual backup: failed to record final status for run ${run.id} (${ctx.source.id}/${instance}): ${err.message || err}`);
    }
  }));

  router.get('/api/sources/:sourceId/instances/:name/backups/:backup/download', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    const stream = await storageTarget.download(remoteKey(req.params.sourceId, req.params.name, req.params.backup));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${backupFileName(req.params.name, req.params.backup)}"`);
    stream.on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'backup not found' }); else res.destroy(); });
    stream.pipe(res);
  }));

  router.delete('/api/sources/:sourceId/instances/:name/backups/:backup', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    await storageTarget.remove(remoteKey(req.params.sourceId, req.params.name, req.params.backup));
    res.json({ ok: true });
  }));

  // Restoring "in place" (the common case) is inherently destructive —
  // Incus refuses to import over an existing instance name, so restoreBackup()
  // deletes the current instance first. The UI's confirmation names exactly
  // what this does; nothing soft-fails here except the instance-stop step
  // inside restoreBackup() itself.
  router.post('/api/sources/:sourceId/instances/:name/backups/:backup/restore', operator, asyncHandler(async (req, res) => {
    if (!isValidBackupName(req.params.backup)) return res.status(400).json({ error: 'invalid backup name' });
    const ctx = await clientFor(req, res); if (!ctx) return;
    const body = req.body || {};
    const restoreAs = body.restoreAs ? String(body.restoreAs) : req.params.name;
    const target = body.target ? String(body.target) : '';
    if (ctx.source.type === 'docker') {
      if (restoreAs !== req.params.name) return res.status(400).json({ error: 'a docker restore replaces the same container' });
      await dockerRestore({ source: ctx.source, instance: req.params.name, backupName: req.params.backup, client: ctx.client, storageTarget, tmpDir, runExport });
    } else {
      const replacing = body.replace === false ? false : restoreAs === req.params.name;
      const result = await restoreBackup({ source: ctx.source, instance: req.params.name, backupName: req.params.backup, client: ctx.client, storageTarget, restoreAs, target, replace: replacing });
      return res.json({ ok: true, instance: result.instance });
    }
    res.json({ ok: true });
  }));

  router.get('/api/sources/:sourceId/instances/:name/backup-schedule', asyncHandler(async (req, res) => {
    res.json({ schedule: await getBackupStore().getSchedule(req.params.sourceId, req.params.name) });
  }));

  router.put('/api/sources/:sourceId/instances/:name/backup-schedule', operator, asyncHandler(async (req, res) => {
    const previous=await getBackupStore().getSchedule(req.params.sourceId,req.params.name);
    if(previous?.destinationMode==='s3'||req.body?.destinationMode==='s3')return res.status(409).json({error:'Manage S3-only schedules through the reviewed Dashboard workflow'});
    if(req.body?.pairIndependentData||req.body?.pairedVolumes)return res.status(409).json({error:'Manage paired data schedules in Dashboard Protection'});
    const parsed = parseSchedule(req.body || {});
    const nextDueAt = parsed.enabled ? nextDue(parsed, Date.now()) : null;
    const saved = await getBackupStore().setSchedule(req.params.sourceId, req.params.name, { ...parsed, origin: 'instance', nextDueAt });
    res.json({ ok: true, schedule: saved });
  }));

  router.get('/api/sources/:sourceId/backup-policy', asyncHandler(async (req, res) => {
    const source = await getSourceStore().get(req.params.sourceId);
    if (!source) return res.status(404).json({ error: 'unknown source' });
    res.json({ policy: await getBackupStore().getPolicy(req.params.sourceId) });
  }));

  router.put('/api/sources/:sourceId/backup-policy', operator, asyncHandler(async (req, res) => {
    const ctx = await clientFor(req, res); if (!ctx) return;
    if (ctx.source.type !== 'incus') return res.status(400).json({ error: 'a cluster policy applies to an Incus source' });
    if(req.body?.pairIndependentData||req.body?.pairedVolumes)return res.status(409).json({error:'Manage paired data schedules in Dashboard Protection'});
    const parsed = parseSchedule(req.body || {});
    if(parsed.destinationMode==='s3')return res.status(409).json({error:'S3-only backups require reviewed instance schedules in Dashboard Protection'});
    const policy = await getBackupStore().setPolicy(req.params.sourceId, parsed);
    const names = (await ctx.client.listInstances()).map((inst) => inst.name).filter(Boolean);
    await ensurePolicySchedules(getBackupStore(), req.params.sourceId, policy, names, Date.now());
    res.json({ ok: true, policy, instances: names.length });
  }));

  router.get('/api/backup-runs', asyncHandler(async (req, res) => {
    const runs = await getBackupStore().listRuns({ limit: Number(req.query.limit) || 100, sourceId: req.query.sourceId, instance: req.query.instance });
    // A failed run never produced an archive — nothing to build a filename from.
    res.json({ runs: await Promise.all(runs.map(async (r) => ({ ...r, file: r.name ? backupFileName(r.instance, r.name) : '', location: await describeRunLocation(r, storageTarget) }))) });
  }));

  return router;
}
