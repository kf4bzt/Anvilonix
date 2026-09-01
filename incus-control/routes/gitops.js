import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';
import { classifyJarvisAction } from '../lib/auditLog.js';
import { applyDriftItem } from '../lib/gitopsApply.js';
import { fetchRepo as realFetchRepo, fetchFile as realFetchFile, commitAndPushFile as realCommitAndPushFile, fetchPreviousFileVersion as realFetchPreviousFileVersion, deleteFile as realDeleteFile } from '../lib/gitopsFetch.js';
import { parseYamlDoc, loadYamlFile, listYamlFiles, instanceSpecFromYaml, profileSpecFromYaml, networkSpecFromYaml, poolSpecFromYaml } from '../lib/gitopsSpecs.js';
import { basePathFor } from '../lib/gitopsStore.js';
import { join, basename } from 'node:path';

// A declared instance/profile name doubles as a filename component — this is the app's own
// character allowlist for that, independent of (and stricter than) validateToolCall's generic
// isNonEmptyString check, which was never meant to gate a filesystem path.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

const KIND_SUBDIRS = { instance: 'instances', profile: 'profiles', network: 'networks', 'storage-pool': 'storage-pools' };
const VALID_KINDS = new Set(Object.keys(KIND_SUBDIRS));

function relPathFor(config, server, kind, name) {
  const basePath = basePathFor(config, server);
  return `${basePath}/${KIND_SUBDIRS[kind]}/${name}.yaml`;
}

export function gitopsRoutes({
  getServerStore, clientFactory, getGitopsStore, getGitopsReconciler, getBackupSecret,
  fetchFileFn = realFetchFile, commitAndPushFileFn = realCommitAndPushFile, fetchRepoFn = realFetchRepo,
  fetchPreviousFileVersionFn = realFetchPreviousFileVersion, deleteFileFn = realDeleteFile,
}) {
  const router = Router();
  const admin = requireRole('admin');
  const operator = requireRole('operator');
  const needSecret = (res) => {
    if (!getBackupSecret()) { res.status(501).json({ error: 'a GitOps repo token requires BACKUP_SECRET to be configured on the deployment' }); return false; }
    return true;
  };
  // Resolves {server, config, token} for a file-editor request, or writes the appropriate
  // error response itself and returns null — every new route below shares this exact preamble.
  async function resolveRepoContext(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    const config = await getGitopsStore().getConfigRaw(req.params.serverId);
    if (!config || !config.url) { res.status(400).json({ error: 'GitOps is not configured for this server' }); return null; }
    if (config.tokenEnc && !needSecret(res)) return null;
    const token = config.tokenEnc ? decryptSecret(config.tokenEnc, getBackupSecret()).token : undefined;
    return { server, config, token };
  }

  router.get('/api/gitops/config/:serverId', admin, asyncHandler(async (req, res) => {
    const cfg = await getGitopsStore().getConfig(req.params.serverId);
    res.json({ config: cfg });
  }));

  router.put('/api/gitops/config/:serverId', admin, asyncHandler(async (req, res) => {
    const { url, branch, path, enabled, intervalMinutes, token, autoApplyInstanceConfig } = req.body || {};
    const patch = {};
    if (url != null) patch.url = String(url);
    if (branch != null) patch.branch = String(branch);
    if (path != null) patch.path = String(path);
    if (enabled != null) patch.enabled = !!enabled;
    if (intervalMinutes != null) { const n = Number(intervalMinutes); if (!Number.isFinite(n) || n < 1) return res.status(400).json({ error: 'intervalMinutes must be a positive number' }); patch.intervalMinutes = n; }
    if (autoApplyInstanceConfig != null) patch.autoApplyInstanceConfig = !!autoApplyInstanceConfig;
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
    const result = await applyDriftItem(item, client, getGitopsStore());
    res.status(result.status).json(result.body);
  }));

  router.post('/api/gitops/drift/:id/reject', operator, asyncHandler(async (req, res) => {
    const item = await getGitopsStore().consumeDrift(req.params.id);
    if (!item) return res.status(404).json({ error: 'this drift item no longer exists — it may have already been resolved, or a newer sync replaced it' });
    res.json({ ok: true });
  }));

  // File editor: lets an admin author a declared instance/profile YAML in-app and have the app
  // commit + push it straight to the connected repo, instead of editing the repo directly.
  // This only ever produces a git commit — it never calls executeApprovedAction or touches a
  // live Incus server; the pushed file flows through the existing, unchanged sync -> drift ->
  // approve pipeline exactly like a file a human pushed by hand.

  router.get('/api/gitops/config/:serverId/file', admin, asyncHandler(async (req, res) => {
    const { kind, name } = req.query;
    if (!VALID_KINDS.has(kind)) return res.status(400).json({ error: 'kind must be "instance", "profile", "network", or "storage-pool"' });
    if (typeof name !== 'string' || !NAME_RE.test(name)) return res.status(400).json({ error: 'invalid name' });
    const ctx = await resolveRepoContext(req, res);
    if (!ctx) return;
    const relPath = relPathFor(ctx.config, ctx.server, kind, name);
    const content = await fetchFileFn({ url: ctx.config.url, branch: ctx.config.branch || 'main', token: ctx.token, relPath });
    res.json({ path: relPath, content: content ?? '', exists: content !== null });
  }));

  router.put('/api/gitops/config/:serverId/file', admin, asyncHandler(async (req, res) => {
    const { kind, name, content } = req.body || {};
    if (!VALID_KINDS.has(kind)) return res.status(400).json({ error: 'kind must be "instance", "profile", "network", or "storage-pool"' });
    if (typeof name !== 'string' || !NAME_RE.test(name)) return res.status(400).json({ error: 'invalid name' });
    if (typeof content !== 'string' || !content.trim()) return res.status(400).json({ error: 'content is required' });

    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });

    // Validate before ever touching git — reuse the exact reconciler validators so a file
    // this route accepts is guaranteed to be one the reconciler will accept too.
    const parsed = parseYamlDoc(content);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const specFromYaml = { instance: instanceSpecFromYaml, profile: profileSpecFromYaml, network: networkSpecFromYaml, 'storage-pool': poolSpecFromYaml }[kind];
    const spec = specFromYaml(parsed.doc, server.name);
    if (!spec) return res.status(400).json({ error: `declared ${kind} spec failed validation` });
    if (spec.name !== name) return res.status(400).json({ error: `the YAML's "name" field ("${spec.name}") must match the file being saved ("${name}")` });

    const ctx = await resolveRepoContext(req, res);
    if (!ctx) return;
    const relPath = relPathFor(ctx.config, ctx.server, kind, name);
    try {
      await commitAndPushFileFn({
        url: ctx.config.url, branch: ctx.config.branch || 'main', token: ctx.token, relPath, content,
        message: `gitops: update ${kind} "${name}" for ${server.name} (via incus-control, ${req.session.username})`,
      });
    } catch (err) {
      if (err.code === 'push-rejected') return res.status(409).json({ error: err.message });
      if (err.code === 'push-auth-failed') return res.status(401).json({ error: err.message });
      throw err;
    }
    req.jarvisAudit = { type: 'gitops', action: 'gitops.file.update', resource: name, serverId: req.params.serverId };
    res.json({ ok: true, path: relPath });
  }));

  router.post('/api/gitops/config/:serverId/file/revert', admin, asyncHandler(async (req, res) => {
    const { kind, name } = req.body || {};
    if (!VALID_KINDS.has(kind)) return res.status(400).json({ error: 'kind must be "instance", "profile", "network", or "storage-pool"' });
    if (typeof name !== 'string' || !NAME_RE.test(name)) return res.status(400).json({ error: 'invalid name' });
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const ctx = await resolveRepoContext(req, res);
    if (!ctx) return;
    const relPath = relPathFor(ctx.config, ctx.server, kind, name);
    let previousContent;
    try {
      previousContent = await fetchPreviousFileVersionFn({ url: ctx.config.url, branch: ctx.config.branch || 'main', token: ctx.token, relPath });
    } catch (err) {
      if (err.code === 'no-previous-version') return res.status(409).json({ error: err.message });
      throw err;
    }
    try {
      await commitAndPushFileFn({
        url: ctx.config.url, branch: ctx.config.branch || 'main', token: ctx.token, relPath, content: previousContent,
        message: `gitops: revert ${kind} "${name}" for ${server.name} to its previous version (via incus-control, ${req.session.username})`,
      });
    } catch (err) {
      if (err.code === 'push-rejected') return res.status(409).json({ error: err.message });
      if (err.code === 'push-auth-failed') return res.status(401).json({ error: err.message });
      throw err;
    }
    req.jarvisAudit = { type: 'gitops', action: 'gitops.file.revert', resource: name, serverId: req.params.serverId };
    res.json({ ok: true, path: relPath });
  }));

  router.delete('/api/gitops/config/:serverId/file', admin, asyncHandler(async (req, res) => {
    const { kind, name } = req.query;
    if (!VALID_KINDS.has(kind)) return res.status(400).json({ error: 'kind must be "instance", "profile", "network", or "storage-pool"' });
    if (typeof name !== 'string' || !NAME_RE.test(name)) return res.status(400).json({ error: 'invalid name' });
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const ctx = await resolveRepoContext(req, res);
    if (!ctx) return;
    const relPath = relPathFor(ctx.config, ctx.server, kind, name);
    try {
      await deleteFileFn({
        url: ctx.config.url, branch: ctx.config.branch || 'main', token: ctx.token, relPath,
        message: `gitops: delete ${kind} "${name}" for ${server.name} (via incus-control, ${req.session.username})`,
      });
    } catch (err) {
      if (err.code === 'file-not-found') return res.status(404).json({ error: err.message });
      if (err.code === 'push-rejected') return res.status(409).json({ error: err.message });
      if (err.code === 'push-auth-failed') return res.status(401).json({ error: err.message });
      throw err;
    }
    req.jarvisAudit = { type: 'gitops', action: 'gitops.file.delete', resource: name, serverId: req.params.serverId };
    res.json({ ok: true });
  }));

  router.get('/api/gitops/config/:serverId/files', admin, asyncHandler(async (req, res) => {
    const ctx = await resolveRepoContext(req, res);
    if (!ctx) return;
    const basePath = basePathFor(ctx.config, ctx.server);
    const fetched = await fetchRepoFn({ url: ctx.config.url, branch: ctx.config.branch || 'main', token: ctx.token });
    try {
      const files = [];
      for (const kind of Object.keys(KIND_SUBDIRS)) {
        const sub = KIND_SUBDIRS[kind];
        for (const filePath of await listYamlFiles(join(fetched.dir, basePath, sub))) {
          const loaded = await loadYamlFile(filePath);
          // A file that fails to parse is just omitted from the picker, not an error — the
          // reconciler will still surface it as a not-actionable drift item on the next sync.
          const name = loaded.ok && typeof loaded.doc.name === 'string' ? loaded.doc.name : null;
          if (name) files.push({ kind, name, path: `${basePath}/${sub}/${basename(filePath)}` });
        }
      }
      res.json({ files });
    } finally {
      await fetched.cleanup();
    }
  }));

  return router;
}
