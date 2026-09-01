// Polls each enabled server's configured git repo, diffs declared instance/profile YAML
// against live Incus state, and records the result as drift items a human reviews on the
// GitOps Center dashboard. Same {tick, start, stop} factory shape every scheduler in this
// codebase uses (lib/updateScanner.js, lib/digestScheduler.js) — checked on a short fixed
// cadence, each server's own `intervalMinutes` decides whether it's actually due this tick,
// same "due-check" idiom lib/digestScheduler.js already established.
import { join } from 'node:path';
import { fetchRepo as realFetchRepo } from './gitopsFetch.js';
import { loadYamlFile, listYamlFiles, instanceSpecFromYaml, profileSpecFromYaml, networkSpecFromYaml, poolSpecFromYaml } from './gitopsSpecs.js';
import { basePathFor } from './gitopsStore.js';
import { buildCreateSpec } from './createInstanceSpec.js';
import { validateConfigEdit } from './instanceConfig.js';
import { describeCreateAction, describeCreateProfileAction, rollbackForCreateInstance, rollbackForCreateProfile, describeCreateNetworkAction, describeCreateStoragePoolAction, rollbackForCreateNetwork, rollbackForCreateStoragePool } from './actionDescriptions.js';
import { validateNetworkForm } from './networkForm.js';
import { validatePoolForm } from './storagePoolForm.js';
import { resolvePerMember } from './clusterMembers.js';
import { decryptSecret } from './secretBox.js';
import { applyDriftItem } from './gitopsApply.js';
import { classifyJarvisAction } from './auditLog.js';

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

export function createGitopsReconciler({ getServerStore, clientFactory, gitopsStore, getBackupSecret, getOperationalStore, fetchRepoFn = realFetchRepo, clock = () => Date.now(), intervalMs = DEFAULT_CHECK_INTERVAL_MS }) {
  let timer = null;
  let ticking = false;

  // Appends an honest, clearly-non-human audit entry for an auto-applied (or attempted)
  // change — there is no req/res here to go through server.js's res.on('finish') audit
  // middleware, so this calls operationalStore.appendAudit() directly. `via: 'gitops-auto'`
  // is only ever used on this shallow copy passed to classifyJarvisAction, never persisted
  // onto the stored drift item itself.
  async function appendAutoApplyAudit(item, status, outcome) {
    if (!getOperationalStore) return;
    const classification = classifyJarvisAction({ ...item, via: 'gitops-auto' });
    await getOperationalStore().appendAudit({
      type: classification.type, action: classification.action,
      resource: classification.resource, serverId: classification.serverId,
      path: 'internal://gitops/auto-apply', method: 'AUTO',
      status, outcome, username: 'gitops-auto-apply', role: null,
    });
  }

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
      const [liveInstances, liveProfiles, liveNetworks, liveStoragePools, managed] = await Promise.all([
        client.listInstances().catch(() => []),
        client.listProfiles().catch(() => []),
        // Wrapped in Promise.resolve().then(...) rather than called directly: a client fake in
        // a test (or a stripped-down client shape) may not implement these two methods at all,
        // which would throw synchronously (calling `undefined()`) before .catch could ever
        // attach — this defers the call itself into the promise chain so a missing method
        // degrades to [] exactly like a method that exists but rejects.
        Promise.resolve().then(() => client.listNetworks()).catch(() => []),
        Promise.resolve().then(() => client.listStoragePools()).catch(() => []),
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
        // Unlike every sibling spec-validation check in this loop, a bad declared value here
        // (e.g. an absurd cpu/memory value validateConfigEdit now rejects) must not escape to
        // the outer try/catch — that would abort this server's ENTIRE sync, not just this one
        // file, and executeApprovedAction never re-validates data.intent before execution, so
        // this is the only place a bad value can be caught before reaching Incus.
        let intent;
        try {
          intent = intentFromInstanceSpec(spec);
        } catch (err) {
          items.push({ kind: 'validation_error', resourceName: spec.name, description: err.message, status: 'not-actionable' });
          continue;
        }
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

      // Networks and storage pools follow the same conservative "create-only" stance as
      // profiles above, not the fuller create+update+delete stance instances get — per-member
      // update semantics for clustered networks/pools are unresolved and the blast radius of a
      // wrong automated change is higher than a single instance, so a live resource that
      // differs from its declared spec is only ever flagged, never auto-corrected or deleted.
      const declaredNetworkNames = new Set();
      for (const file of await listYamlFiles(join(fetched.dir, basePath, 'networks'))) {
        const loaded = await loadYamlFile(file);
        if (!loaded.ok) { items.push({ kind: 'parse_error', resourceName: file, description: loaded.error, status: 'not-actionable' }); continue; }
        const spec = networkSpecFromYaml(loaded.doc, server.name);
        if (!spec) { items.push({ kind: 'validation_error', resourceName: loaded.doc.name || file, description: 'declared network spec failed validation (check required fields: type, name)', status: 'not-actionable' }); continue; }
        declaredNetworkNames.add(spec.name);
        const live = liveNetworks.find((n) => n.name === spec.name);
        if (!live) {
          const perMember = await resolvePerMember(client, spec.perMember);
          const v = validateNetworkForm(spec.type, { name: spec.name, ...spec.values }, perMember);
          if (!v.ok) { items.push({ kind: 'validation_error', resourceName: spec.name, description: v.errors.join('; '), status: 'not-actionable' }); continue; }
          items.push({
            kind: 'create_network', resourceName: spec.name,
            description: describeCreateNetworkAction(spec.type, spec.name, server.name),
            rollback: rollbackForCreateNetwork(spec.name, server.name),
            spec, perMember, via: 'gitops',
          });
        } else {
          items.push({ kind: 'network_changed', resourceName: spec.name, description: `Network "${spec.name}" on ${server.name} differs from its declared spec — no automated update path exists yet; edit it directly if needed`, status: 'not-actionable' });
        }
      }
      for (const name of managed.networks) {
        if (!declaredNetworkNames.has(name) && liveNetworks.some((n) => n.name === name)) {
          items.push({ kind: 'network_removed', resourceName: name, description: `Network "${name}" on ${server.name}'s declared file was removed — no automated delete path exists yet; remove it directly if needed`, status: 'not-actionable' });
        }
      }

      const declaredPoolNames = new Set();
      for (const file of await listYamlFiles(join(fetched.dir, basePath, 'storage-pools'))) {
        const loaded = await loadYamlFile(file);
        if (!loaded.ok) { items.push({ kind: 'parse_error', resourceName: file, description: loaded.error, status: 'not-actionable' }); continue; }
        const spec = poolSpecFromYaml(loaded.doc, server.name);
        if (!spec) { items.push({ kind: 'validation_error', resourceName: loaded.doc.name || file, description: 'declared storage pool spec failed validation (check required fields: driver, name)', status: 'not-actionable' }); continue; }
        declaredPoolNames.add(spec.name);
        const live = liveStoragePools.find((p) => p.name === spec.name);
        if (!live) {
          const perMember = await resolvePerMember(client, spec.perMember);
          const v = validatePoolForm(spec.driver, { name: spec.name, ...spec.values });
          if (!v.ok) { items.push({ kind: 'validation_error', resourceName: spec.name, description: v.errors.join('; '), status: 'not-actionable' }); continue; }
          items.push({
            kind: 'create_storage_pool', resourceName: spec.name,
            description: describeCreateStoragePoolAction(spec.driver, spec.name, server.name),
            rollback: rollbackForCreateStoragePool(spec.name, server.name),
            spec, perMember, via: 'gitops',
          });
        } else {
          items.push({ kind: 'pool_changed', resourceName: spec.name, description: `Storage pool "${spec.name}" on ${server.name} differs from its declared spec — no automated update path exists yet; edit it directly if needed`, status: 'not-actionable' });
        }
      }
      for (const name of managed.storagePools) {
        if (!declaredPoolNames.has(name) && liveStoragePools.some((p) => p.name === name)) {
          items.push({ kind: 'pool_removed', resourceName: name, description: `Storage pool "${name}" on ${server.name}'s declared file was removed — no automated delete path exists yet; remove it directly if needed`, status: 'not-actionable' });
        }
      }

      await gitopsStore.recordDrift(server.id, items);

      // Opt-in per-server auto-apply — v1 covers exactly one kind, update_instance_config, a
      // curated cpu/memory/cloud-init edit to an instance GitOps already declared and knows
      // about. This is a literal kind check, not a lookup against any config-driven "enabled
      // kinds" set — there is no way for a future config value to route a different (let alone
      // destructive) kind through this path without a code change. Re-reads from gitopsStore
      // rather than acting on the in-memory `items` array since recordDrift is what
      // assigns/preserves each item's `id`, which applyDriftItem needs to consume it.
      if (config.autoApplyInstanceConfig) {
        const fresh = await gitopsStore.listDrift();
        const candidates = fresh.filter((d) => d.serverId === server.id && d.kind === 'update_instance_config');
        for (const item of candidates) {
          try {
            const result = await applyDriftItem(item, client, gitopsStore);
            await appendAutoApplyAudit(item, result.status, 'success');
          } catch (_err) {
            // applyDriftItem only consumes after executeApprovedAction succeeds, so a throw
            // here leaves the item exactly as 'pending' as if auto-apply never ran — it falls
            // through to the normal human-approval UI. Auto-apply failure always degrades to
            // "ask a human," never a silently dropped change.
            await appendAutoApplyAudit(item, 500, 'failure').catch(() => {});
          }
        }
      }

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
