import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret } from '../lib/secretBox.js';
import { classifyJarvisAction } from '../lib/auditLog.js';
import { executeApprovedAction } from '../lib/executeApprovedAction.js';

export function gitopsRoutes({ getServerStore, clientFactory, getGitopsStore, getGitopsReconciler, getBackupSecret }) {
  const router = Router();
  const admin = requireRole('admin');
  const operator = requireRole('operator');
  const needSecret = (res) => {
    if (!getBackupSecret()) { res.status(501).json({ error: 'a GitOps repo token requires BACKUP_SECRET to be configured on the deployment' }); return false; }
    return true;
  };

  router.get('/api/gitops/config/:serverId', admin, asyncHandler(async (req, res) => {
    const cfg = await getGitopsStore().getConfig(req.params.serverId);
    res.json({ config: cfg });
  }));

  router.put('/api/gitops/config/:serverId', admin, asyncHandler(async (req, res) => {
    const { url, branch, path, enabled, intervalMinutes, token } = req.body || {};
    const patch = {};
    if (url != null) patch.url = String(url);
    if (branch != null) patch.branch = String(branch);
    if (path != null) patch.path = String(path);
    if (enabled != null) patch.enabled = !!enabled;
    if (intervalMinutes != null) { const n = Number(intervalMinutes); if (!Number.isFinite(n) || n < 1) return res.status(400).json({ error: 'intervalMinutes must be a positive number' }); patch.intervalMinutes = n; }
    if (token) { if (!needSecret(res)) return; patch.tokenEnc = encryptSecret({ token }, getBackupSecret()); }
    const cfg = await getGitopsStore().setConfig(req.params.serverId, patch);
    res.json({ ok: true, config: cfg });
  }));

  router.post('/api/gitops/config/:serverId/sync-now', operator, asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const drift = await getGitopsReconciler().syncNow(req.params.serverId);
    res.json({ ok: true, drift });
  }));

  router.get('/api/gitops/drift', asyncHandler(async (_req, res) => {
    res.json({ drift: await getGitopsStore().listDrift() });
  }));

  router.post('/api/gitops/drift/:id/approve', operator, asyncHandler(async (req, res) => {
    const item = await getGitopsStore().getDrift(req.params.id);
    if (!item) return res.status(404).json({ error: 'this drift item no longer exists — it may have already been resolved, or a newer sync replaced it' });
    if (item.status === 'not-actionable') return res.status(400).json({ error: 'this drift item has no automated execution path — resolve it directly' });
    const server = await getServerStore().get(item.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    req.jarvisAudit = classifyJarvisAction(item);
    const result = await executeApprovedAction(item, client);
    // Only consume the drift item once execution has actually succeeded — executeApprovedAction
    // throws on any Incus-side failure, so a thrown error skips past this line and the item
    // stays pending, available to retry, instead of being silently and permanently lost.
    await getGitopsStore().consumeDrift(req.params.id);
    if (item.kind === 'create_instance') await getGitopsStore().markManaged(item.serverId, 'instances', item.spec.name);
    if (item.kind === 'create_profile') await getGitopsStore().markManaged(item.serverId, 'profiles', item.spec.name);
    if (item.kind === 'delete_instance') await getGitopsStore().unmarkManaged(item.serverId, 'instances', item.instance);
    res.status(result.status).json(result.body);
  }));

  router.post('/api/gitops/drift/:id/reject', operator, asyncHandler(async (req, res) => {
    const item = await getGitopsStore().consumeDrift(req.params.id);
    if (!item) return res.status(404).json({ error: 'this drift item no longer exists — it may have already been resolved, or a newer sync replaced it' });
    res.json({ ok: true });
  }));

  return router;
}
