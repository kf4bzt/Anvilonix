import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

// Thin, read-only proxy onto Anvilonix Backups' status API — this dashboard
// never talks to Anvilonix's storage or scheduler directly, only reads its
// published summary. Never a 500: an unconfigured or unreachable Anvilonix
// degrades to {reachable:false}, since this panel must not break the rest
// of the dashboard it lives on.
export function backupStatusRoutes({ getServerStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken, getAnvilonixPublicUrl }) {
  const router = Router();

  router.get('/api/backup-status', asyncHandler(async (_req, res) => {
    // Static config, not live status — included even when Anvilonix is
    // unreachable/unconfigured, since that's exactly when a human most
    // wants a link to go look directly. Never the in-cluster getAnvilonixUrl
    // the server itself calls (unresolvable from a browser).
    const publicUrl = getAnvilonixPublicUrl ? getAnvilonixPublicUrl() : '';
    const url = getAnvilonixUrl();
    const token = getAnvilonixStatusToken();
    if (!url || !token) return res.json({ reachable: false, resources: [], storage: null, publicUrl });

    const status = await fetchAnvilonixStatus({ url, token });
    if (!status) return res.json({ reachable: false, resources: [], storage: null, publicUrl });

    const servers = await getServerStore().list();
    const serverByApiFingerprint = new Map(servers.map((s) => [`${s.apiUrl} ${s.fingerprint}`, s]));
    const sourceById = new Map((status.sources || []).map((s) => [s.id, s]));

    const resources = (status.resources || []).map((r) => {
      const source = sourceById.get(r.sourceId);
      const server = source ? serverByApiFingerprint.get(`${source.apiUrl} ${source.fingerprint}`) : null;
      return {
        ...r,
        sourceName: source ? source.name : r.sourceId,
        sourceType: source ? source.type : null,
        serverId: server ? server.id : null,
        serverName: server ? server.name : null,
      };
    });

    res.json({ reachable: true, resources, storage: status.storage || null, publicUrl });
  }));

  return router;
}
