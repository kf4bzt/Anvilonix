// Polls each enabled server's configured git repo, diffs declared instance/profile YAML
// against live Incus state, and records the result as drift items a human reviews on the
// GitOps Center dashboard. Same {tick, start, stop} factory shape every scheduler in this
// codebase uses (lib/updateScanner.js, lib/digestScheduler.js) — checked on a short fixed
// cadence, each server's own `intervalMinutes` decides whether it's actually due this tick,
// same "due-check" idiom lib/digestScheduler.js already established.
import { join } from 'node:path';
import { fetchRepo as realFetchRepo } from './gitopsFetch.js';
import { loadYamlFile, listYamlFiles, instanceSpecFromYaml, profileSpecFromYaml } from './gitopsSpecs.js';
import { basePathFor } from './gitopsStore.js';
import { buildCreateSpec } from './createInstanceSpec.js';
import { validateConfigEdit } from './instanceConfig.js';
import { describeCreateAction, describeCreateProfileAction, rollbackForCreateInstance, rollbackForCreateProfile } from './actionDescriptions.js';
import { decryptSecret } from './secretBox.js';

const DEFAULT_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_INTERVAL_MINUTES = 10;

async function resolveTargetForCreate(client, target) {
  if (!target) return { ok: true, target: undefined };
  const cluster = await client.getCluster().catch(() => null);
  if (!cluster || !cluster.enabled) return { ok: false, error: 'this server is not part of a cluster — the declared spec set "target", which only applies to a clustered server' };
  const raw = await client.listClusterMembers().catch(() => []);
  const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
  if (!memberNames.includes(target)) return { ok: false, error: `unknown cluster member "${target}" — known members: ${memberNames.join(', ') || '(none)'}` };
  return { ok: true, target };
}

// Absolute-state intent for the curated instance fields (cpu/memory/cloud-init) a declared
// spec carries — a field the YAML doesn't set becomes '' (removed), same declarative stance
// as every other GitOps tool: the file is the single source of truth, not a sparse patch.
function intentFromInstanceSpec(spec) {
  return validateConfigEdit({
    cpu: spec.cpu || '', memory: spec.memory || '',
    cloudInitUserData: spec.cloudInitUserData || '', cloudInitVendorData: spec.cloudInitVendorData || '', cloudInitNetworkConfig: spec.cloudInitNetworkConfig || '',
  });
}
// Curated field name -> raw Incus config key, the same five pairs
// curatedInstanceFieldsDiffer used to check inline as a single boolean. Returning the per-field
// old/new values (not just whether anything changed) lets the drift item carry a real diff for
// the GitOps Center to show before an admin approves it.
const CURATED_FIELD_MAP = [
  ['cpu', 'limits.cpu'],
  ['memory', 'limits.memory'],
  ['cloudInitUserData', 'cloud-init.user-data'],
  ['cloudInitVendorData', 'cloud-init.vendor-data'],
  ['cloudInitNetworkConfig', 'cloud-init.network-config'],
];
function diffCuratedInstanceFields(intent, liveConfig = {}) {
  const diff = [];
  for (const [field, key] of CURATED_FIELD_MAP) {
    const oldValue = liveConfig[key] || '';
    const newValue = intent[field] || '';
    if (oldValue !== newValue) diff.push({ field, oldValue, newValue });
  }
  return diff;
}

export function createGitopsReconciler({ getServerStore, clientFactory, gitopsStore, getBackupSecret, fetchRepoFn = realFetchRepo, clock = () => Date.now(), intervalMs = DEFAULT_CHECK_INTERVAL_MS }) {
  let timer = null;
  let ticking = false;

  async function syncServer(server, config) {
    const nowIso = new Date(clock()).toISOString();
    const token = config.tokenEnc && getBackupSecret() ? decryptSecret(config.tokenEnc, getBackupSecret()).token : undefined;
    let fetched;
    try {
      fetched = await fetchRepoFn({ url: config.url, branch: config.branch || 'main', token });
    } catch (err) {
      await gitopsStore.recordRun(server.id, { at: nowIso, ok: false, error: err.message });
      return;
    }
    try {
      const client = await clientFactory(server);
      const basePath = basePathFor(config, server);
      const [liveInstances, liveProfiles, managed] = await Promise.all([
        client.listInstances().catch(() => []),
        client.listProfiles().catch(() => []),
        gitopsStore.getManaged(server.id),
      ]);
      const items = [];
      const declaredInstanceNames = new Set();

      for (const file of await listYamlFiles(join(fetched.dir, basePath, 'instances'))) {
        const loaded = await loadYamlFile(file);
        if (!loaded.ok) { items.push({ kind: 'parse_error', resourceName: file, description: loaded.error, status: 'not-actionable' }); continue; }
        const spec = instanceSpecFromYaml(loaded.doc, server.name);
        if (!spec) { items.push({ kind: 'validation_error', resourceName: loaded.doc.name || file, description: 'declared instance spec failed validation (check required fields: name, type, image/imageFingerprint)', status: 'not-actionable' }); continue; }
        declaredInstanceNames.add(spec.name);
        const live = liveInstances.find((i) => i.name === spec.name);
        if (!live) {
          const resolved = await resolveTargetForCreate(client, spec.target);
          if (!resolved.ok) { items.push({ kind: 'validation_error', resourceName: spec.name, description: resolved.error, status: 'not-actionable' }); continue; }
          items.push({
            kind: 'create_instance', resourceName: spec.name,
            description: describeCreateAction(spec, server.name, resolved.target),
            rollback: rollbackForCreateInstance(spec.name, server.name),
            spec: buildCreateSpec(spec), target: resolved.target, via: 'gitops',
          });
          continue;
        }
        const intent = intentFromInstanceSpec(spec);
        const diff = diffCuratedInstanceFields(intent, live.config);
        if (diff.length) {
          items.push({
            kind: 'update_instance_config', resourceName: spec.name, instance: spec.name,
            description: `Update "${spec.name}" on ${server.name} to match its declared GitOps spec (${diff.map((d) => d.field).join(', ')})`,
            rollback: `To undo: re-apply "${spec.name}"'s previous cpu/memory/cloud-init settings directly, or revert the repo file and let the next sync reconcile it back.`,
            intent, diff, via: 'gitops',
          });
        }
      }
      // Removed: a live instance GitOps previously created that's no longer declared —
      // never proposed for anything GitOps didn't create itself.
      for (const name of managed.instances) {
        if (!declaredInstanceNames.has(name) && liveInstances.some((i) => i.name === name)) {
          items.push({
            kind: 'delete_instance', resourceName: name, instance: name,
            description: `Delete instance "${name}" on ${server.name} — its declared file was removed from the GitOps repo`,
            rollback: `This cannot be undone automatically — re-add the file to the repo and re-create the instance if this was a mistake.`,
            via: 'gitops',
          });
        }
      }

      const declaredProfileNames = new Set();
      for (const file of await listYamlFiles(join(fetched.dir, basePath, 'profiles'))) {
        const loaded = await loadYamlFile(file);
        if (!loaded.ok) { items.push({ kind: 'parse_error', resourceName: file, description: loaded.error, status: 'not-actionable' }); continue; }
        const spec = profileSpecFromYaml(loaded.doc, server.name);
        if (!spec) { items.push({ kind: 'validation_error', resourceName: loaded.doc.name || file, description: 'declared profile spec failed validation (name is required)', status: 'not-actionable' }); continue; }
        declaredProfileNames.add(spec.name);
        const live = liveProfiles.find((p) => p.name === spec.name);
        if (!live) {
          items.push({
            kind: 'create_profile', resourceName: spec.name,
            description: describeCreateProfileAction(spec.name, server.name),
            rollback: rollbackForCreateProfile(spec.name, server.name),
            spec, via: 'gitops',
          });
        } else {
          // No execution path exists to update or delete a profile today (see plan v1
          // scope) — surfaced so a human can see the drift, never silently ignored.
          items.push({ kind: 'profile_changed', resourceName: spec.name, description: `Profile "${spec.name}" on ${server.name} differs from its declared spec — no automated update path exists yet; edit it directly if needed`, status: 'not-actionable' });
        }
      }
      for (const name of managed.profiles) {
        if (!declaredProfileNames.has(name) && liveProfiles.some((p) => p.name === name)) {
          items.push({ kind: 'profile_removed', resourceName: name, description: `Profile "${name}" on ${server.name}'s declared file was removed — no automated delete path exists yet; remove it directly if needed`, status: 'not-actionable' });
        }
      }

      await gitopsStore.recordDrift(server.id, items);
      await gitopsStore.recordRun(server.id, { at: nowIso, ok: true });
    } catch (err) {
      await gitopsStore.recordRun(server.id, { at: nowIso, ok: false, error: err.message });
    } finally {
      await fetched.cleanup();
    }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const configs = await gitopsStore.listConfigsRaw();
      const servers = await getServerStore().list();
      const serverById = new Map(servers.map((s) => [s.id, s]));
      for (const config of configs) {
        if (!config.enabled) continue;
        const server = serverById.get(config.serverId);
        if (!server) continue;
        const dueIntervalMs = (config.intervalMinutes || DEFAULT_INTERVAL_MINUTES) * 60000;
        const dueAt = config.lastRunAt ? new Date(config.lastRunAt).getTime() + dueIntervalMs : 0;
        if (clock() < dueAt) continue;
        await syncServer(server, config).catch(() => {});
      }
    } finally { ticking = false; }
  }

  return {
    tick,
    async syncNow(serverId) {
      const config = await gitopsStore.getConfigRaw(serverId);
      if (!config || !config.enabled) { const e = new Error('GitOps is not configured or not enabled for this server'); e.expose = true; e.statusCode = 400; throw e; }
      const server = await getServerStore().get(serverId);
      if (!server) { const e = new Error('unknown server'); e.expose = true; e.statusCode = 404; throw e; }
      await syncServer(server, config);
      return gitopsStore.listDrift();
    },
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); if (timer.unref) timer.unref(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
