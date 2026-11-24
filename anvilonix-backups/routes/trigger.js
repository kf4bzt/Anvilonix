import { remoteLocation } from '../lib/runLocations.js';
import { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { asyncHandler } from '../lib/asyncHandler.js';
import { performBackup, copyToRemote, pruneLocalRetention, pruneRemoteRetention } from '../lib/performBackup.js';
import { dockerBackup } from '../lib/dockerBackup.js';
import { backupName as generateBackupName } from '../lib/backup.js';
import { decryptSecret } from '../lib/secretBox.js';
import { makeUploader as realMakeUploader } from '../lib/backupTargets/index.js';

function tokensMatch(provided, expected) {
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Separately token-gated (not the admin session cookie), same pattern as
// routes/status.js — meant to be called machine-to-machine by Incus Control's
// "Create Backup" button, not opened by a browser session. Mounted before the
// session-cookie middleware in server.js so it never depends on one.
//
// Deliberately its OWN token (ANVILONIX_TRIGGER_TOKEN), not the existing
// ANVILONIX_STATUS_TOKEN: that token is documented and handled everywhere
// else as read-only (status polling, Prometheus scraping, Jarvis snapshots).
// Silently letting it also kick off real backup work would be a meaningful,
// unannounced widening of what a leaked status token can do.
export function triggerRoutes({ getSourceStore, incusClientFactory, dockerClientFactory, openBackupStream, storageTarget, getAnvilonixSecret, getBackupStore, makeUploader = realMakeUploader, tmpDir, getAnvilonixTriggerToken, runExport }) {
  const router = Router();

  router.post('/api/trigger/sources/:sourceId/instances/:name/backup', asyncHandler(async (req, res) => {
    const token = getAnvilonixTriggerToken();
    if (!token) return res.status(501).json({ error: 'trigger API disabled: ANVILONIX_TRIGGER_TOKEN is not set' });
    const auth = req.headers.authorization || '';
    const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!provided || !tokensMatch(provided, token)) return res.status(401).json({ error: 'unauthorized' });

    const source = await getSourceStore().get(req.params.sourceId);
    if (!source) return res.status(404).json({ error: 'unknown source' });
    const instance = req.params.name;
    const destination = req.body?.destination === undefined ? { mode: 'policy' } : req.body.destination;
    if (!destination || typeof destination !== 'object' || !['policy', 'local', 'target'].includes(destination.mode) || (destination.mode === 'target' && (typeof destination.targetId !== 'string' || !destination.targetId)) || (destination.mode !== 'target' && destination.targetId !== undefined)) return res.status(400).json({ error: 'Invalid backup destination' });
    const schedule = await getBackupStore().getSchedule(source.id, instance);
    const targetId = destination.mode === 'target' ? destination.targetId : destination.mode === 'policy' ? schedule?.targetId : null;
    const selectedTarget = targetId ? await getBackupStore().getRawTarget(targetId) : null;
    if (targetId && (!selectedTarget || !['s3', 'sftp'].includes(selectedTarget.type))) return res.status(400).json({ error: 'Selected backup target is unavailable; refresh the destinations' });


    // Large instances can take well over a minute to export — long enough that
    // an intervening proxy (Cloudflare's edge included) times out the request
    // and reports failure even though the backup goes on to succeed. Record a
    // 'running' row and respond immediately; the actual work continues below
    // and updates the same row in place once it finishes, so callers (Incus
    // Control's "Create Backup" button, or a poll of /api/status) see the real
    // outcome without holding the connection open for it.
    const startedAt = new Date().toISOString();
    const run = await getBackupStore().recordRun({ sourceId: source.id, instance, startedAt, origin: 'control', status: runExport ? 'queued' : 'running', destination: { mode: destination.mode, ...(targetId ? { targetId } : {}) }, bytes: 0, name: '', error: '', remoteStatus: '', remoteError: '' });
    res.json({ ok: true, runId: run.id, status: runExport ? 'queued' : 'running' });

    let localLocation;
    let status = 'success'; let bytes = 0; let name = ''; let error = ''; let remoteStatus = ''; let remoteError = ''; let remoteDestination = ''; let safeReason = null;
    try {
      const raw = await getSourceStore().getRaw(source.id);
      const cred = decryptSecret(raw.credEnc, getAnvilonixSecret());
      const sourceWithCred = { ...source, ...cred };
      const factory = source.type === 'docker' ? dockerClientFactory : incusClientFactory;
      const client = factory(sourceWithCred);

      const result = runExport ? await runExport({runId:run.id,source:sourceWithCred,instance,client:client,storageTarget,openBackupStream,portable:!!schedule?.portable,onStart:()=>getBackupStore().updateRun(run.id,{status:'running'})}) : source.type === 'docker'
        ? await dockerBackup({ source: sourceWithCred, instance, backupName: generateBackupName(), client, storageTarget, tmpDir })
        : await performBackup({ source: sourceWithCred, instance, client, storageTarget, openBackupStream });
      name = result.name; bytes = result.bytes; localLocation = result.localLocation;

      // Mirrors the scheduler's own behavior (server.js#runScheduledBackup):
      // if this instance already has a schedule with an off-site target
      // configured, an on-demand trigger does the same off-site copy a
      // scheduled run would — the caller (Incus Control) shouldn't need to
      // know about target ids just to get the backup it already asked for.
      if (selectedTarget) {
        try {
          const target = selectedTarget;
          if (target) {
            remoteDestination = remoteLocation(target, source.id, instance, name);
            const secret = decryptSecret(target.secretEnc, getAnvilonixSecret());
            const remoteUploader = makeUploader(target, secret);
            await getBackupStore().appendBackupDiagnostic(run.id,{kind:'phase',phase:'offsite-copy'}).catch(()=>{});
            await copyToRemote({ sourceId: source.id, instance, backupName: name, storageTarget, remoteUploader });
            if (destination.mode === 'policy' && schedule) await pruneRemoteRetention({ sourceId: source.id, instance, remoteUploader, retention: schedule.retention });
            remoteStatus = 'success';
            await getBackupStore().appendBackupDiagnostic(run.id,{kind:'phase',phase:'offsite-copied'}).catch(()=>{});
          }
        } catch (err) {
          remoteStatus = 'failed';
          await getBackupStore().appendBackupDiagnostic(run.id,{kind:'phase',phase:'offsite-failed'}).catch(()=>{});
          remoteError = err.message || String(err);
          console.error(`[anvilonix-backups] triggered backup: remote copy to target ${targetId} failed for ${source.id}/${instance}: ${remoteError}`);
        }
      }
      if (schedule) await pruneLocalRetention({ sourceId: source.id, instance, storageTarget, retention: schedule.retention });
    } catch (err) {
      status = err.backupDeferred ? 'deferred' : err.backupUncertain ? 'needs-review' : 'failed'; safeReason = err.safeReason || null;
      error = err.message || String(err);
      console.error(`[anvilonix-backups] triggered backup failed for ${source.id}/${instance}: ${error}`);
    }

    // Updates the same run row created above (unlike the browser-facing manual
    // "Back up now" route) so a button-triggered backup also feeds lastRun —
    // the same signal incus-control's offsiteBackup confidence factor and
    // backup-failed alert already read. Best-effort: the response was already
    // sent above, so a failure here must not reach asyncHandler's next() —
    // there'd be no way to report it to a client that's already moved on.
    try {
      await getBackupStore().updateRun(run.id, { finishedAt: new Date().toISOString(), status, safetyReason: safeReason || (['deferred','needs-review'].includes(status)?error:null), bytes, name, error, remoteStatus, remoteError, localLocation, remoteDestination });
    } catch (err) {
      console.error(`[anvilonix-backups] triggered backup: failed to record final status for run ${run.id} (${source.id}/${instance}): ${err.message || err}`);
    }
  }));

  return router;
}
