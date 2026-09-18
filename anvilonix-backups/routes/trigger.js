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
export function triggerRoutes({ getSourceStore, incusClientFactory, dockerClientFactory, openBackupStream, storageTarget, getAnvilonixSecret, getBackupStore, makeUploader = realMakeUploader, tmpDir, getAnvilonixTriggerToken }) {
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

    const startedAt = new Date().toISOString();
    let status = 'success'; let bytes = 0; let name = ''; let error = ''; let remoteStatus = ''; let remoteError = '';
    try {
      const raw = await getSourceStore().getRaw(source.id);
      const cred = decryptSecret(raw.credEnc, getAnvilonixSecret());
      const sourceWithCred = { ...source, ...cred };
      const factory = source.type === 'docker' ? dockerClientFactory : incusClientFactory;
      const client = factory(sourceWithCred);

      const result = source.type === 'docker'
        ? await dockerBackup({ source: sourceWithCred, instance, backupName: generateBackupName(), client, storageTarget, tmpDir })
        : await performBackup({ source: sourceWithCred, instance, client, storageTarget, openBackupStream });
      name = result.name; bytes = result.bytes;

      // Mirrors the scheduler's own behavior (server.js#runScheduledBackup):
      // if this instance already has a schedule with an off-site target
      // configured, an on-demand trigger does the same off-site copy a
      // scheduled run would — the caller (Incus Control) shouldn't need to
      // know about target ids just to get the backup it already asked for.
      const schedule = await getBackupStore().getSchedule(source.id, instance);
      if (schedule && schedule.targetId) {
        try {
          const target = await getBackupStore().getRawTarget(schedule.targetId);
          if (target) {
            const secret = decryptSecret(target.secretEnc, getAnvilonixSecret());
            const remoteUploader = makeUploader(target, secret);
            await copyToRemote({ sourceId: source.id, instance, backupName: name, storageTarget, remoteUploader });
            await pruneRemoteRetention({ sourceId: source.id, instance, remoteUploader, retention: schedule.retention });
            remoteStatus = 'success';
          }
        } catch (err) {
          remoteStatus = 'failed';
          remoteError = err.message || String(err);
          console.error(`[anvilonix-backups] triggered backup: remote copy to target ${schedule.targetId} failed for ${source.id}/${instance}: ${remoteError}`);
        }
      }
      if (schedule) await pruneLocalRetention({ sourceId: source.id, instance, storageTarget, retention: schedule.retention });
    } catch (err) {
      status = 'failed';
      error = err.message || String(err);
    }

    // Recorded as a real run (unlike the browser-facing manual "Back up now"
    // route) so a button-triggered backup also feeds lastRun — the same
    // signal incus-control's offsiteBackup confidence factor and
    // backup-failed alert already read.
    await getBackupStore().recordRun({ sourceId: source.id, instance, startedAt, finishedAt: new Date().toISOString(), status, bytes, name, error, remoteStatus, remoteError });

    if (status === 'failed') return res.status(500).json({ error });
    res.json({ ok: true, name, bytes, remoteStatus, remoteError });
  }));

  return router;
}
