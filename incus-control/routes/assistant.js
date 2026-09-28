import { applyJarvisAccountSetup } from '../lib/jarvisAccountSetup.js';
import { prepareJarvisCreate } from '../lib/prepareJarvisCreate.js';
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { validateToolCall } from '../lib/assistantDirective.js';
import { TOOL_DEFS, TOOL_DEFS_BY_NAME } from '../lib/assistantTools.js';
import { textMessage, extractText, extractToolUse } from '../lib/assistantMessages.js';
import { classifyJarvisAction } from '../lib/auditLog.js';
import { projectInstance } from '../lib/instanceView.js';
import { formatBytes, formatCpuTime } from '../lib/formatUsage.js';
import { buildCreateSpec } from '../lib/createInstanceSpec.js';
import { isValidInstanceName } from '../lib/validate.js';
import { isValidSnapshotName, normalizeSnapshot } from '../lib/snapshot.js';
import { normalizeLocalImage } from '../lib/imageNormalize.js';
import { incusArchToSimplestreams } from '../lib/archMap.js';
import { normalizeMember, sumMemberStorage } from '../lib/clusterView.js';
import { normalizeNetwork, normalizeProfile } from '../lib/health.js';
import { assembleStoragePools } from '../lib/assembleStoragePools.js';
import { evaluateServerConfidence } from '../lib/overview.js';
import { matchSourceForServer } from '../lib/anvilonixStatus.js';
import { snapshotName } from '../lib/snapshotName.js';
import { validateNetworkForm } from '../lib/networkForm.js';
import { validatePoolForm } from '../lib/storagePoolForm.js';
import { validateProfile } from '../lib/profileForm.js';
import { validateConfigEdit, mergeConfig, changedKeys, restartRequired, CURATED_KEYS, CLOUD_INIT_KEYS, PROTECTED_PREFIXES } from '../lib/instanceConfig.js';
import { executeApprovedAction } from '../lib/executeApprovedAction.js';
import { describeCreateAction, describeCreateProfileAction, rollbackForCreateInstance, rollbackForCreateProfile, describeCreateNetworkAction, describeCreateStoragePoolAction, rollbackForCreateNetwork, rollbackForCreateStoragePool } from '../lib/actionDescriptions.js';
import { resolvePerMember } from '../lib/clusterMembers.js';
import { requireRole } from '../auth/auth.js';

const MAX_TEXT_LENGTH = 12000;
const MAX_CONVERSATION_LENGTH = 16000;
const MAX_READ_ROUNDTRIPS = 3;
// Cross-cutting behavior that isn't about any single tool's shape or fields —
// that lives in each tool's own `description` in lib/assistantTools.js instead,
// travelling to the model via native tool-calling rather than this prose block.
const JARVIS_PERSONA = 'You are Jarvis, the assistant built into Anvilonix, a web-based management platform for Incus containers and virtual machines. Answer questions about the infrastructure using the snapshot data provided below. You can explain, summarize, answer questions about current state, and propose actions for a human to approve — but you must never claim to have performed an action yourself; only an explicit human approval can make a change happen. Be concise and specific.'
  + ' You can also call a tool to access live, specific data, or to PROPOSE an action for the human to approve. A tool call is NEVER executed automatically — write freely when it would help, and briefly say what you\'re proposing in your own words alongside the call. If the human then says something like "yes" or "go ahead", treat that as confirmation to make the call now, in this reply.'
  + ' A message reading exactly "[Action approved] ...", "[Action rejected] ...", "[Action expired] ...", or "[Action failed] ..." is NOT something the human typed — it\'s the app itself reporting what actually happened to your most recent proposal. Treat it as authoritative and, most importantly, as a signal that the state you read before proposing it may now be stale: if the human then asks about that resource\'s current state, issue a fresh read call and answer from that, never by repeating what you said earlier in the conversation. "[Action expired]"/"[Action failed]" both mean the action was NOT executed — never imply otherwise, and if it still seems needed, offer to propose it again.'
  + ' When asked to "suggest a fix", "suggest how to improve" a workload\'s confidence, or how to address a specific alert or update-awareness item, prefer PROPOSING a concrete write action over vague prose whenever one genuinely resolves the underlying condition: a stopped/idle workload that should be running → start_instance; a missing or stale recovery point → create_snapshot when a snapshot is wanted, or create_backup when a backup is wanted; never describe snapshots as exported or off-site backups; CPU or memory resource pressure on a specific instance → update_instance_config with a specific higher limit grounded in what you observe (read the instance\'s current limit and usage first — never guess a round number); attached profiles clearly missing something the human describes → set_instance_profiles. Some conditions have NO corresponding write tool in this app — host-level memory or storage pressure (as opposed to one instance\'s own limit), a member that is already offline, an outdated or version-mismatched Incus daemon, and pending guest OS package updates are all real conditions this app cannot act on directly. Before recommending where a workload should run, call list_cluster_members and use each member\'s CPU model, memory, and storage. To move one existing instance, propose move_instance, and set live only when the human explicitly asks for a live migration. To empty a member before maintenance, propose evacuate_member; to let it accept workloads again, propose restore_member. Restore does not move workloads back. Both member actions are administrator-only. For the conditions with no tool, say so plainly and give specific textual guidance instead — never propose an action this app cannot actually perform, and never fall back to vague generic advice just because no tool exists; be as specific as the data available to you allows.'
  + ' Only call a tool when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" argument must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. Names listed as that server\'s cluster nodes are members of it, never servers of their own. "Migrate", "move", or "relocate" an instance from one of those nodes to another means move_instance: server is the fleet server, target is the destination node. The source node is where the instance lives now (its host field from list_instances or get_instance); confirm it matches what the human said, and do not put either node name in the server argument. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct fleet-server name copied from the snapshot instead of telling the human you lack it.'
  + ' Once you receive a tool result, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';

// projectInstance()'s raw memory (bytes) and cpu (cumulative ns) fields exist
// for the UI's own fmtBytes()/delta-based percent calc — meaningless read
// as-is by Jarvis or pasted into a chat reply. Replace them with human units
// before this ever reaches the model, rather than relying on prompt wording.
// cpuLimit/memoryLimit/profiles come from the raw Incus instance (already fetched by the
// same listInstances() call, no new I/O) rather than projectInstance()'s output, which
// deliberately omits them for the general UI projection — Jarvis needs them to give
// specific configuration guidance (e.g. "raise the memory limit") instead of vague advice.
function describeInstanceForJarvis(projected, raw) {
  const { memory, cpu, ...rest } = projected;
  const config = (raw && raw.config) || {};
  return {
    ...rest,
    memory: formatBytes(memory),
    cpuTime: formatCpuTime(cpu),
    cpuLimit: config['limits.cpu'] || '',
    memoryLimit: config['limits.memory'] || '',
    profiles: Array.isArray(raw && raw.profiles) ? raw.profiles : [],
  };
}

async function executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages, getUpdatesStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken, getConfidenceCache, getAlertStore }) {
  const servers = await getServerStore().list();
  const server = servers.find((s) => s.name === directive.server);
  if (!server) return { error: `unknown server "${directive.server}"` };
  try {
    const client = await clientFactory(server);
    if (directive.tool === 'list_snapshots') {
      const snaps = await client.listSnapshots(directive.instance);
      return (Array.isArray(snaps) ? snaps : []).map(normalizeSnapshot);
    }
    if (directive.tool === 'list_images') {
      const images = await client.listImages();
      return (Array.isArray(images) ? images : []).map((img) => {
        const normalized = normalizeLocalImage(img);
        return { ...normalized, size: formatBytes(normalized.size) };
      });
    }
    if (directive.tool === 'search_remote_images') {
      const info = await client.serverInfo();
      const arches = (info && info.environment && info.environment.architectures) || [];
      const arch = incusArchToSimplestreams(arches[0] || '');
      const catalog = await fetchRemoteImages({ imageServer: 'https://images.linuxcontainers.org', arch });
      const q = directive.query.toLowerCase();
      return (Array.isArray(catalog) ? catalog : []).filter((img) =>
        (img.alias || '').toLowerCase().includes(q) || (img.os || '').toLowerCase().includes(q) || (img.release || '').toLowerCase().includes(q));
    }
    if (directive.tool === 'list_cluster_members') {
      const cluster = await client.getCluster().catch(() => ({ enabled: false }));
      if (!cluster || !cluster.enabled) return { enabled: false };
      const raw = await client.listClusterMembers().catch(() => []);
      const updates = getUpdatesStore ? await getUpdatesStore().snapshot().catch(() => null) : null;
      const memberVersions = updates?.daemon?.[server.id]?.members || {};
      const pools = typeof client.listStoragePools === 'function' ? await client.listStoragePools().catch(() => []) : [];
      const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
        const name = m.server_name || m.name;
        const [state, resources, poolSpaces] = await Promise.all([
          client.getClusterMemberState(name).catch(() => null),
          typeof client.getResources === 'function' ? client.getResources(name).catch(() => null) : null,
          Promise.all((Array.isArray(pools) ? pools : []).map((pool) => (
            typeof client.storagePoolResources === 'function' ? client.storagePoolResources(pool.name, name).catch(() => null) : null
          ))),
        ]);
        const normalized = normalizeMember(m, state, memberVersions[name], resources, sumMemberStorage(poolSpaces));
        return {
          ...normalized,
          memoryTotal: formatBytes(normalized.memoryTotal),
          memoryUsed: formatBytes(normalized.memoryUsed),
          storageTotal: formatBytes(normalized.storageTotal),
          storageUsed: formatBytes(normalized.storageUsed),
        };
      }));
      return { enabled: true, members };
    }
    if (directive.tool === 'list_networks') {
      const nets = await client.listNetworks();
      return (Array.isArray(nets) ? nets : []).map(normalizeNetwork);
    }
    if (directive.tool === 'list_storage_pools') {
      const pools = await assembleStoragePools(client);
      return pools.map((p) => ({ ...p, used: formatBytes(p.used), total: formatBytes(p.total) }));
    }
    if (directive.tool === 'list_profiles') {
      const profs = await client.listProfiles();
      return (Array.isArray(profs) ? profs : []).map(normalizeProfile);
    }
    if (directive.tool === 'get_confidence') {
      const guestUpdatesByInstance = (await getUpdatesStore().snapshot()).guestUpdates[server.id] || {};
      const anvilonixStatus = fetchAnvilonixStatus ? await fetchAnvilonixStatus({ url: getAnvilonixUrl?.(), token: getAnvilonixStatusToken?.() }) : null;
      const anvilonixSource = matchSourceForServer(anvilonixStatus?.sources, server);
      const { infrastructure, workloads } = await evaluateServerConfidence(client, server.name, guestUpdatesByInstance, { anvilonixStatus, anvilonixSource });
      getConfidenceCache?.().set(server.id, { score: infrastructure.score, label: infrastructure.label });
      return { infrastructure, workloads };
    }
    if (directive.tool === 'get_updates') {
      const snap = await getUpdatesStore().snapshot();
      return {
        daemon: snap.daemon[server.id] ?? null,
        images: snap.images[server.id] ?? {},
        guestUpdates: snap.guestUpdates[server.id] ?? {},
      };
    }
    if (directive.tool === 'list_alerts') {
      // No live Incus call needed — same in-memory alert store /metrics and the fleet
      // snapshot already read from, just with full per-alert detail (rule, subject,
      // message, timestamps) instead of the snapshot's one-line "[severity] title" summary.
      const { active } = await getAlertStore().snapshot();
      return active
        .filter((a) => a.serverId === server.id)
        .map((a) => ({ rule: a.rule, subject: a.subject || '', severity: a.severity, title: a.title, message: a.message, state: a.state, firstSeen: a.firstSeen, lastSeen: a.lastSeen }));
    }
    if (directive.tool === 'get_backups') {
      // Anvilonix Backups is the source of truth (Phase 6) — this server's own Incus
      // API no longer holds any backups to list (Anvilonix deletes the on-source copy
      // right after export), so this reads Anvilonix's published status instead of a
      // live Incus call. Reports latest backup + schedule + last scheduled run, not
      // full backup history — browsing that is Anvilonix's own UI's job now.
      const status = await fetchAnvilonixStatus({ url: getAnvilonixUrl(), token: getAnvilonixStatusToken() });
      if (!status) return { error: 'backup status unavailable' };
      const source = matchSourceForServer(status.sources, server);
      const resource = source ? (status.resources || []).find((r) => r.sourceId === source.id && r.instance === directive.instance) : null;
      if (!resource) return { latestBackup: null, backupCount: 0, schedule: null, lastRun: null };
      return { latestBackup: resource.latestBackup, backupCount: resource.backupCount, schedule: resource.schedule, lastRun: resource.lastRun };
    }
    // listInstances() uses recursion=2, which is what actually populates live
    // state (CPU/memory usage, IPs) — getInstance(name) alone does not, so
    // get_instance reuses the same recursive list and filters, rather than
    // silently returning zeroed-out metrics via the plain single-instance call.
    const list = await client.listInstances();
    const projected = (Array.isArray(list) ? list : []).map((i) => describeInstanceForJarvis(projectInstance(i, server.name), i));
    if (directive.tool === 'list_instances') return projected;
    const match = projected.find((i) => i.name === directive.instance);
    return match || { error: `unknown instance "${directive.instance}" on "${directive.server}"` };
  } catch (e) {
    return { error: e.expose ? e.message : 'unable to reach that server' };
  }
}

function describeSnapshotAction(instanceName, snapName, serverName) {
  return `Create snapshot "${snapName}" of ${instanceName} on ${serverName}`;
}

function describeDeleteSnapshotAction(instanceName, snapName, serverName) {
  return `Delete snapshot "${snapName}" of ${instanceName} on ${serverName}`;
}

function describeRestoreSnapshotAction(instanceName, snapName, serverName) {
  return `Restore instance "${instanceName}" to snapshot "${snapName}" on ${serverName} — this overwrites the instance's current state`;
}

function describeInstancePowerAction(action, instanceName, serverName) {
  const verb = action.charAt(0).toUpperCase() + action.slice(1);
  return `${verb} instance "${instanceName}" on ${serverName}`;
}

function describeDeleteInstanceAction(instanceName, serverName) {
  return `Delete instance "${instanceName}" on ${serverName} — this permanently destroys the instance and all its snapshots`;
}

function describeSetProfilesAction(instanceName, profiles, serverName) {
  return `Set profiles for "${instanceName}" to [${profiles.join(', ')}] on ${serverName}`;
}

function describeUpdateConfigAction(instanceName, spec, serverName, willRestart) {
  const parts = [];
  if ('cpu' in spec) parts.push(spec.cpu ? `CPU limit to ${spec.cpu}` : 'CPU limit removed');
  if ('memory' in spec) parts.push(spec.memory ? `memory limit to ${spec.memory}` : 'memory limit removed');
  if ('description' in spec) parts.push('description updated');
  const cloudInitChanged = ['cloudInitUserData', 'cloudInitVendorData', 'cloudInitNetworkConfig'].some((f) => f in spec);
  if (cloudInitChanged) parts.push('cloud-init config updated');
  const restartNote = willRestart ? ' — requires a restart to take effect on this running virtual machine' : '';
  // Never let this look like a safety net that isn't there: cloud-init runs exactly once,
  // on an instance's first boot, so setting it here has no effect at all once that's
  // already happened — no restart, no re-apply, nothing this app can do about it.
  const cloudInitNote = cloudInitChanged ? ' — cloud-init only runs on an instance\'s first boot; this has no effect if it has already started before' : '';
  return `Update "${instanceName}" on ${serverName}: set ${parts.join(', ')}${restartNote}${cloudInitNote}`;
}

// Rollback guidance shown alongside a pending action's description, before a human
// approves it — how to undo this specific action if it turns out to be wrong. Kept
// deliberately honest: several Incus operations (delete, restore) are NOT reversible
// through the app, and the text says so rather than implying a safety net that
// doesn't exist.
function rollbackForCreateSnapshot(instanceName, snapName, serverName) {
  return `To undo: delete snapshot "${snapName}" of ${instanceName} on ${serverName} — the instance itself is untouched by this action.`;
}
function rollbackForDeleteSnapshot() {
  return 'This cannot be undone — the snapshot\'s data is gone once deleted. Restore from a different snapshot or an external backup if one exists.';
}
function rollbackForRestoreSnapshot() {
  return 'This cannot be undone automatically — restoring overwrites the instance\'s current state. Getting back to how it was would require a snapshot taken before this restore, and none is created automatically; consider proposing one first if you might need to return to the current state.';
}
function rollbackForInstancePower(action, instanceName, serverName) {
  if (action === 'start') return `To undo: stop instance "${instanceName}" on ${serverName}.`;
  if (action === 'stop') return `To undo: start instance "${instanceName}" on ${serverName}.`;
  return 'Nothing to undo — restarting does not change any persistent state.';
}
function rollbackForDeleteInstance() {
  return 'This cannot be undone — the instance and all its snapshots are permanently gone. Restore from an external backup if one exists.';
}
function rollbackForSetProfiles(instanceName, previousProfiles, serverName) {
  if (!previousProfiles || previousProfiles.length === 0) {
    return `To undo: set the profiles for "${instanceName}" on ${serverName} back to whatever they were before — ask Jarvis to check the instance's current profiles if you're unsure.`;
  }
  return `To undo: set profiles for "${instanceName}" on ${serverName} back to [${previousProfiles.join(', ')}].`;
}
function rollbackForUpdateConfig(instanceName, previousCpu, previousMemory, serverName) {
  const cpuText = previousCpu ? `CPU limit ${previousCpu}` : 'no CPU limit';
  const memoryText = previousMemory ? `memory limit ${previousMemory}` : 'no memory limit';
  return `To undo: set "${instanceName}" on ${serverName} back to ${cpuText} and ${memoryText}.`;
}
// Validates a create_instance directive's optional target member against the cluster's
// real member list, rather than trusting whatever name Jarvis chose — same "never invent
// a placeholder" principle already enforced for create_network/create_storage_pool's
// perMember values (resolvePerMember above). No target at all is always fine (the
// existing auto-place behavior) and skips touching the client entirely. Any mismatch
// is reported back to Jarvis as a tool-result error so it can retry in the same turn
// with a real member name instead of issuing a ticket that would only fail at approval.
async function resolveTarget(client, target) {
  if (!target) return { ok: true, target: undefined };
  let cluster;
  try { cluster = await client.getCluster(); } catch { cluster = null; }
  if (!cluster || !cluster.enabled) return { ok: false, error: 'this server is not part of a cluster — omit "target"' };
  let raw;
  try { raw = await client.listClusterMembers(); } catch { raw = []; }
  const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
  if (!memberNames.includes(target)) return { ok: false, error: `unknown cluster member "${target}" — known members: ${memberNames.join(', ') || '(none)'}` };
  return { ok: true, target };
}

function boundMessages(messages) {
  const bounded = [...messages];
  let total = bounded.reduce((sum, m) => sum + (m.content || '').length, 0);
  let trimmed = false;
  while (total > MAX_CONVERSATION_LENGTH && bounded.length > 1) {
    const removed = bounded.shift();
    total -= (removed.content || '').length;
    trimmed = true;
  }
  return { bounded, trimmed };
}

// Appends the tool-calling round just completed (the assistant's own message,
// carrying the tool_use block, plus the tool's result as a native tool_result
// content block) to the loop's running message history. Replaces what used to
// be a synthetic `'[Tool result] ' + JSON.stringify(...)` STRING appended after
// a re-serialized copy of the raw reply — under native tool-calling there is a
// real assistant message with a real tool_use block already in hand, so it is
// threaded straight into history instead of re-encoding it as text.
function appendToolResult(loopMessages, assistantMessage, toolUse, result) {
  return [
    ...loopMessages,
    assistantMessage,
    { role: 'user', content: [{ type: 'tool_result', toolUseId: toolUse.id, toolName: toolUse.name, content: JSON.stringify(result) }] },
  ];
}

// The read/write-tool loop shared by both the plain JSON chat route and the streaming
// one below. Callers differ only in HOW a round's raw reply is obtained — a plain
// `await assistant.chat(...)` for the JSON route, or a token-by-token streamed call
// for the SSE route (see streamRoundToClient) — and in what, if anything, happens
// when a round turns out to need another round (onRoundResolved). Everything else —
// tool-call validation, every write-tool branch, ticket issuance, the round-cap note
// — is unchanged from before this was extracted; each `return res.json({...})` site
// simply became `return {...}`.
//
// `if (i > 0) onRoundResolved()` is the one new line: since this is a `for` loop,
// reaching iteration i>0 can only happen because the previous round decided to
// `continue` (every other path returns or breaks) — so this single check, not one
// at each of the ~12 individual continue/return/break sites, is enough to tell a
// streaming caller "the previous round's streamed tokens turned out to be internal;
// discard them."
async function runChatLoop(initialMessages, system, {
  getRawReply, getFinalReply = getRawReply, onRoundResolved = () => {}, trimmed,
  disabledSet, getServerStore, clientFactory, getPendingActionTickets, req,
  fetchRemoteImages, getUpdatesStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken, getConfidenceCache, getAlertStore,
}) {
  let loopMessages = initialMessages;
  let finalVisibleText = '';
  for (let i = 0; i < MAX_READ_ROUNDTRIPS; i += 1) {
    if (i > 0) onRoundResolved();
    const assistantMessage = await getRawReply(loopMessages);
    const visibleText = extractText(assistantMessage);
    const toolUse = extractToolUse(assistantMessage);
    if (!toolUse) {
      finalVisibleText = visibleText;
      break;
    }
    // Re-validates the call's arguments as defense-in-depth — a provider's own
    // JSON-Schema enforcement of the tools array varies in strictness, so this
    // never simply trusts it. An unrecognized tool name or malformed arguments
    // both degrade to the same "no directive" outcome the fenced-block parser
    // used to produce for the analogous cases.
    const directive = validateToolCall(toolUse.name, toolUse.input);
    if (!directive) {
      loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: `invalid arguments for tool "${toolUse.name}"` });
      continue;
    }
    const kind = TOOL_DEFS_BY_NAME.get(directive.tool).kind;
    if (kind === 'write') {
      // Hard server-side gate — the policy note above is a courtesy to keep the model
      // from proposing a disabled action at all, but a write call is never trusted
      // just because the model omitted or ignored the note.
      if ((disabledSet.has(directive.tool) || (directive.tool === 'recreate_instance' && ['create_instance', 'delete_instance', 'stop_instance'].some(kind => disabledSet.has(kind))))) {
        loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: `the "${directive.tool}" action is disabled by administrator policy` });
        continue;
      }
      const servers = await getServerStore().list();
      const server = servers.find((s) => s.name === directive.server);
      if (!server) {
        loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: `unknown server "${directive.server}"` });
        continue;
      }
      if (directive.tool === 'create_backup') {
        if (!isValidInstanceName(directive.instance)) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: 'invalid instance name' });
          continue;
        }
        const description = `Start an Anvilonix backup of "${directive.instance}" on ${server.name} using the configured backup storage. Completion is checked separately.`;
        const id = getPendingActionTickets().issue({ kind: 'create_backup', userId: req.session.userId, serverId: server.id, instance: directive.instance, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback: 'No automatic cancellation or deletion. Inspect the backup run in Anvilonix Backups.' } };
      }
      if (directive.tool === 'create_snapshot') {
        const snapName = directive.spec.name || snapshotName();
        if (!isValidSnapshotName(snapName)) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: 'invalid snapshot name' });
          continue;
        }
        const description = describeSnapshotAction(directive.instance, snapName, server.name);
        const rollback = rollbackForCreateSnapshot(directive.instance, snapName, server.name);
        const id = getPendingActionTickets().issue({ kind: 'create_snapshot', userId: req.session.userId, serverId: server.id, instance: directive.instance, snapshotName: snapName, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'delete_snapshot') {
        const description = describeDeleteSnapshotAction(directive.instance, directive.snapshot, server.name);
        const rollback = rollbackForDeleteSnapshot();
        const id = getPendingActionTickets().issue({ kind: 'delete_snapshot', userId: req.session.userId, serverId: server.id, instance: directive.instance, snapshot: directive.snapshot, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'restore_snapshot') {
        const description = describeRestoreSnapshotAction(directive.instance, directive.snapshot, server.name);
        const rollback = rollbackForRestoreSnapshot();
        const id = getPendingActionTickets().issue({ kind: 'restore_snapshot', userId: req.session.userId, serverId: server.id, instance: directive.instance, snapshot: directive.snapshot, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'start_instance' || directive.tool === 'stop_instance' || directive.tool === 'restart_instance') {
        const action = directive.tool.replace('_instance', '');
        const description = describeInstancePowerAction(action, directive.instance, server.name);
        const rollback = rollbackForInstancePower(action, directive.instance, server.name);
        const id = getPendingActionTickets().issue({ kind: directive.tool, userId: req.session.userId, serverId: server.id, instance: directive.instance, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'delete_instance') {
        const description = describeDeleteInstanceAction(directive.instance, server.name);
        const rollback = rollbackForDeleteInstance();
        const id = getPendingActionTickets().issue({ kind: 'delete_instance', userId: req.session.userId, serverId: server.id, instance: directive.instance, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'set_instance_profiles') {
        // Best-effort: capture the instance's CURRENT profiles so the rollback text can
        // name them exactly, rather than a vague "whatever they were before". If this
        // lookup fails (e.g. the instance doesn't actually exist), fall back to generic
        // guidance rather than blocking the proposal — approval will surface the real
        // error the same way it already did before rollback text existed.
        const client = await clientFactory(server);
        let previousProfiles = [];
        try { previousProfiles = (await client.getInstance(directive.instance)).profiles || []; } catch { /* fall back to generic rollback text below */ }
        const description = describeSetProfilesAction(directive.instance, directive.profiles, server.name);
        const rollback = rollbackForSetProfiles(directive.instance, previousProfiles, server.name);
        const id = getPendingActionTickets().issue({ kind: 'set_instance_profiles', userId: req.session.userId, serverId: server.id, instance: directive.instance, profiles: directive.profiles, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'update_instance_config') {
        const client = await clientFactory(server);
        let inst;
        try { inst = await client.getInstance(directive.instance); }
        catch {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: `unknown instance "${directive.instance}" on "${server.name}"` });
          continue;
        }
        const current = inst.config || {};
        // Fill in any field Jarvis didn't specify with the instance's CURRENT value —
        // validateConfigEdit treats a missing cpu/memory/config as "clear it", which would
        // silently wipe an existing limit or custom config key Jarvis never touched (it only
        // sends the curated field(s) it's actually changing, and never the advanced table at
        // all — see the directive validator).
        const advancedConfig = Object.fromEntries(Object.entries(current).filter(([k]) => !CURATED_KEYS.includes(k) && !CLOUD_INIT_KEYS.includes(k) && !PROTECTED_PREFIXES.some((p) => k.startsWith(p))));
        const specForValidation = {
          cpu: 'cpu' in directive.spec ? directive.spec.cpu : (current['limits.cpu'] || ''),
          memory: 'memory' in directive.spec ? directive.spec.memory : (current['limits.memory'] || ''),
          description: 'description' in directive.spec ? directive.spec.description : (inst.description || ''),
          // Same "fill in current if untouched" reasoning as cpu/memory above — an instance
          // that already has cloud-init.user-data set must not lose it just because Jarvis
          // was only asked to change, say, its CPU limit.
          cloudInitUserData: 'cloudInitUserData' in directive.spec ? directive.spec.cloudInitUserData : (current['cloud-init.user-data'] || ''),
          cloudInitVendorData: 'cloudInitVendorData' in directive.spec ? directive.spec.cloudInitVendorData : (current['cloud-init.vendor-data'] || ''),
          cloudInitNetworkConfig: 'cloudInitNetworkConfig' in directive.spec ? directive.spec.cloudInitNetworkConfig : (current['cloud-init.network-config'] || ''),
          config: advancedConfig,
        };
        let intent;
        try { intent = validateConfigEdit(specForValidation); }
        catch (e) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: e.expose ? e.message : 'invalid configuration' });
          continue;
        }
        const nextConfig = mergeConfig(current, intent);
        const changed = changedKeys(current, nextConfig);
        const willRestart = restartRequired({ type: inst.type, running: inst.status === 'Running', changed });
        const description = describeUpdateConfigAction(directive.instance, directive.spec, server.name, willRestart);
        const rollback = rollbackForUpdateConfig(directive.instance, current['limits.cpu'], current['limits.memory'], server.name);
        const id = getPendingActionTickets().issue({ kind: 'update_instance_config', userId: req.session.userId, serverId: server.id, instance: directive.instance, intent, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'create_network') {
        const client = await clientFactory(server);
        const perMember = await resolvePerMember(client, directive.spec.perMember);
        const v = validateNetworkForm(directive.spec.type, { name: directive.spec.name, ...directive.spec.values }, perMember);
        if (!v.ok) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: v.errors.join('; ') });
          continue;
        }
        const description = describeCreateNetworkAction(directive.spec.type, directive.spec.name, server.name);
        const rollback = rollbackForCreateNetwork(directive.spec.name, server.name);
        const id = getPendingActionTickets().issue({ kind: 'create_network', userId: req.session.userId, serverId: server.id, spec: directive.spec, perMember, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'create_storage_pool') {
        const client = await clientFactory(server);
        const perMember = await resolvePerMember(client, directive.spec.perMember);
        const v = validatePoolForm(directive.spec.driver, { name: directive.spec.name, ...directive.spec.values });
        if (!v.ok) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: v.errors.join('; ') });
          continue;
        }
        const description = describeCreateStoragePoolAction(directive.spec.driver, directive.spec.name, server.name);
        const rollback = rollbackForCreateStoragePool(directive.spec.name, server.name);
        const id = getPendingActionTickets().issue({ kind: 'create_storage_pool', userId: req.session.userId, serverId: server.id, spec: directive.spec, perMember, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'move_instance') {
        const client = await clientFactory(server);
        const resolvedTarget = await resolveTarget(client, directive.target);
        if (!resolvedTarget.ok) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: resolvedTarget.error });
          continue;
        }
        let inst;
        try { inst = await client.getInstance(directive.instance); }
        catch {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: `unknown instance "${directive.instance}" on "${server.name}"` });
          continue;
        }
        const running = inst.status === 'Running';
        if (running && !directive.live) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: `instance "${directive.instance}" is running. A cold move would stop it. Set live to true only if the human explicitly asked for a live migration; otherwise propose stop_instance first.` });
          continue;
        }
        const from = inst.location && inst.location !== 'none' ? inst.location : '';
        const description = directive.live
          ? `Live-migrate instance "${directive.instance}" on ${server.name} to member ${resolvedTarget.target}`
          : `Move instance "${directive.instance}" on ${server.name} to member ${resolvedTarget.target}`;
        const rollback = from
          ? `To undo: move instance "${directive.instance}" on ${server.name} back to member ${from}.`
          : `To undo: move instance "${directive.instance}" on ${server.name} back to its previous member.`;
        const id = getPendingActionTickets().issue({ kind: 'move_instance', userId: req.session.userId, serverId: server.id, instance: directive.instance, target: resolvedTarget.target, live: directive.live === true, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'evacuate_member' || directive.tool === 'restore_member') {
        if (req.session.role !== 'admin') {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: 'evacuating or restoring a cluster member is an administrator action' });
          continue;
        }
        const client = await clientFactory(server);
        const resolvedMember = await resolveTarget(client, directive.member);
        if (!resolvedMember.ok) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: resolvedMember.error });
          continue;
        }
        const evacuating = directive.tool === 'evacuate_member';
        const description = evacuating
          ? `Evacuate member "${resolvedMember.target}" on ${server.name} — every workload on that member is moved to other members`
          : `Restore member "${resolvedMember.target}" on ${server.name} — the member can accept workloads again`;
        const rollback = evacuating
          ? `To undo: restore member "${resolvedMember.target}" on ${server.name} after maintenance. Workloads that moved are not moved back.`
          : `To undo: evacuate member "${resolvedMember.target}" on ${server.name} if it should stay empty.`;
        const id = getPendingActionTickets().issue({ kind: directive.tool, userId: req.session.userId, serverId: server.id, member: resolvedMember.target, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'create_profile') {
        const pv = validateProfile({ name: directive.spec.name, devices: directive.spec.devices });
        if (!pv.ok) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: pv.errors.join('; ') });
          continue;
        }
        try {
          validateConfigEdit({
            description: directive.spec.description, cpu: directive.spec.cpu, memory: directive.spec.memory,
            cloudInitUserData: directive.spec.cloudInitUserData, cloudInitVendorData: directive.spec.cloudInitVendorData, cloudInitNetworkConfig: directive.spec.cloudInitNetworkConfig,
            config: directive.spec.config,
          });
        } catch (e) {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: e.expose ? e.message : 'invalid profile configuration' });
          continue;
        }
        const description = describeCreateProfileAction(directive.spec.name, server.name);
        const rollback = rollbackForCreateProfile(directive.spec.name, server.name);
        const id = getPendingActionTickets().issue({ kind: 'create_profile', userId: req.session.userId, serverId: server.id, spec: directive.spec, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (!isValidInstanceName(directive.spec.name)) {
        loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: 'invalid instance name' });
        continue;
      }
      const client = await clientFactory(server);
      const resolvedTarget = await resolveTarget(client, directive.spec.target);
      if (!resolvedTarget.ok) {
        loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: resolvedTarget.error });
        continue;
      }
      let incusSpec;
      try { incusSpec = await prepareJarvisCreate(client, directive.spec, resolvedTarget.target); }
      catch (error) {
        loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: error.expose || !error.statusCode ? error.message : 'Could not validate instance storage or network' });
        continue;
      }
      let existingUuid;
      if (directive.tool === 'recreate_instance') {
        try {
          const existing = await client.getInstance(incusSpec.name);
          existingUuid = existing.config?.['volatile.uuid'];
          if (!existingUuid) throw Error('Cannot identify the existing instance safely.');
        } catch {
          loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, { error: 'Cannot identify the existing instance for recreation. Read its current state before proposing again.' });
          continue;
        }
      }
      const root = Object.values(incusSpec.devices || {}).find(device => device.type === 'disk' && device.path === '/');
      const details = [root?.pool && `storage pool ${root.pool}`, root?.size && `disk ${root.size}`, directive.spec.network && `network ${directive.spec.network}`, directive.spec.cpu && `CPU ${directive.spec.cpu}`, directive.spec.memory && `memory ${directive.spec.memory}`].filter(Boolean);
      let description = describeCreateAction(directive.spec, server.name, resolvedTarget.target) + (details.length ? `; ${details.join(', ')}` : '');
      const recreate = directive.tool === 'recreate_instance';
      if (recreate) description = 'Recreate: stop if running, permanently delete the existing instance and ALL snapshots, then ' + description + '. Replacement will be stopped; existing data and settings are not retained unless included above.';
      const rollback = recreate ? 'No automatic rollback. Deleted disk data and snapshots require an independent backup to restore. Creation can fail after deletion.' : rollbackForCreateInstance(directive.spec.name, server.name);
      const id = getPendingActionTickets().issue({ kind: recreate ? 'recreate_instance' : 'create_instance', existingUuid, userId: req.session.userId, serverId: server.id, spec: incusSpec, target: resolvedTarget.target, description });
      return { reply: visibleText, trimmed, pendingAction: { id, description, rollback, accountSetup: true, recreate } };
    }
    if (kind !== 'read') { finalVisibleText = visibleText; break; }
    const toolResult = await executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages, getUpdatesStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken, getConfidenceCache, getAlertStore });
    loopMessages = appendToolResult(loopMessages, assistantMessage, toolUse, toolResult);
    if (i === MAX_READ_ROUNDTRIPS - 1) {
      // The round budget is spent and the model is STILL calling tools rather than
      // answering — rather than quitting with a canned, contentless note (the model
      // never got to use the result of this very last tool call), force one more round
      // with tools disabled so it must synthesize a real answer from everything gathered
      // so far. onRoundResolved() first, same as any other round transition, so a
      // streaming client discards this round's now-irrelevant tool-call bubble and
      // starts filling fresh from this forced round's tokens.
      onRoundResolved();
      const finalMessage = await getFinalReply(loopMessages);
      // With tools disabled a well-behaved provider can never return another tool_use —
      // but if one somehow shows up anyway, its accompanying prose is typically just
      // "let me check..." filler, not a real answer, so it's discarded rather than trusted.
      const forcedText = extractToolUse(finalMessage) ? '' : extractText(finalMessage);
      finalVisibleText = forcedText || `${visibleText} (Note: I stopped checking more details to keep this response fast — ask again if you need more.)`.trim();
    }
  }
  return { reply: finalVisibleText, trimmed };
}

// Streams one round's reply to the client over an already-open SSE response,
// forwarding only text_delta events as `token` frames — a tool_use event is
// never forwarded, the direct replacement for the fenced-block protocol's old
// fence-detection state machine, since a provider's streaming API emits a
// tool call as distinctly-typed events (never interleaved into the same
// channel as prose text deltas the way a fenced block used to be). Returns
// the same canonical Message shape non-streaming getRawReply calls return,
// so runChatLoop treats both call sites identically.
async function streamRoundToClient(res, writeSSE, assistant, messages, system, systemStatic, tools) {
  let assembledText = '';
  let toolUse = null;
  let usage = null;
  for await (const ev of assistant.chatStream({ messages, system, systemStatic, tools })) {
    if (ev.type === 'text_delta') {
      assembledText += ev.text;
      writeSSE('token', { text: ev.text });
    } else if (ev.type === 'tool_use') {
      toolUse = ev; // never forwarded to the client as a token
    } else if (ev.type === 'usage') {
      usage = { inputTokens: ev.inputTokens, outputTokens: ev.outputTokens, cacheWriteTokens: ev.cacheWriteTokens || 0, cacheReadTokens: ev.cacheReadTokens || 0 };
    }
  }
  return {
    role: 'assistant',
    content: [
      ...(assembledText ? [{ type: 'text', text: assembledText }] : []),
      ...(toolUse ? [{ type: 'tool_use', id: toolUse.id, name: toolUse.name, input: toolUse.input }] : []),
    ],
    ...(usage ? { usage } : {}),
  };
}

export function assistantRoutes({ triggerAnvilonixBackup, getAnvilonixTriggerToken, resolveAssistant, buildSnapshot, getServerStore, clientFactory, getPendingActionTickets, fetchRemoteImages, getUpdatesStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken, getAssistantConfigStore, getConfidenceCache, getAlertStore, getAssistantUsageStore }) {
  const router = Router();

  // Accumulates as a side effect of getRawReply/getFinalReply, which every runChatLoop
  // return path (including its ~10 write-tool-proposal early returns, and the forced
  // tools-disabled round at the read-round cap) already flows through — this way usage
  // tracking never needs to touch runChatLoop's internals at all. Both reply-getters
  // share one accumulator/wrap() so a turn that needed the forced final round still
  // reports its true total cost, not just the tool-calling rounds.
  function createUsageAccumulator() {
    const usageAccum = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    const wrap = (getReply) => async (msgs) => {
      const reply = await getReply(msgs);
      if (reply.usage) {
        usageAccum.inputTokens += reply.usage.inputTokens || 0;
        usageAccum.outputTokens += reply.usage.outputTokens || 0;
        usageAccum.cacheWriteTokens += reply.usage.cacheWriteTokens || 0;
        usageAccum.cacheReadTokens += reply.usage.cacheReadTokens || 0;
      }
      return reply;
    };
    return { wrap, usageAccum };
  }

  async function recordUsage(assistant, req, usageAccum) {
    try {
      await getAssistantUsageStore().recordTurn({ at: new Date().toISOString(), userId: req.session.userId, provider: assistant.provider, model: assistant.model, ...usageAccum });
    } catch { /* usage tracking must never break the actual chat response */ }
  }

  router.get('/api/assistant/status', asyncHandler(async (_req, res) => {
    res.json({ enabled: (await resolveAssistant()).enabled });
  }));

  router.post('/api/assistant/explain', asyncHandler(async (req, res) => {
    const assistant = await resolveAssistant();
    if (!assistant.enabled) return res.status(501).json({ error: 'log explanation requires an assistant provider to be configured in the Jarvis AI tab (Operations Center)' });
    const { text, kind } = req.body || {};
    if (!text || typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    // Truncate rather than reject an oversized paste — a partial explanation is
    // more useful than a hard failure, and this is just a basic cost/abuse guardrail.
    // Keep the TAIL, not the head: for logs, the triggering error and most recent
    // output are almost always at the end, so dropping the head keeps the relevant part.
    const bounded = text.length > MAX_TEXT_LENGTH ? text.slice(-MAX_TEXT_LENGTH) : text;
    const explanation = await assistant.explainText({ text: bounded, kind });
    res.json({ explanation, truncated: text.length > MAX_TEXT_LENGTH });
  }));

  // Shared by both chat routes below — everything from body validation through
  // building the system prompt is identical regardless of transport.
  async function prepareChat(req, res) {
    const assistant = await resolveAssistant();
    if (!assistant.enabled) { res.status(501).json({ error: 'chat requires an assistant provider to be configured in the Jarvis AI tab (Operations Center)' }); return null; }
    let { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) { res.status(400).json({ error: 'messages is required' }); return null; }
    // Only user/assistant roles are valid provider input (e.g. the Anthropic Messages API
    // rejects any other role). The client may accumulate stray role:'system' notices (trim
    // notice, error notice) in its resent conversation history — filter those out here so a
    // bad role never reaches a provider, regardless of what the client sends. Also reduce to
    // exactly {role, content} — the client's local message objects carry UI-only extras
    // (pendingAction, displayRole) that must never leak into the raw JSON body sent to a
    // provider's API, some of which reject unrecognized message fields.
    messages = messages
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .map((m) => ({ role: m.role, content: m.content }));
    if (messages.length === 0) { res.status(400).json({ error: 'messages is required' }); return null; }
    const snapshot = await buildSnapshot();
    const { disabledActions } = await getAssistantConfigStore().getConfig();
    const disabledSet = new Set(Array.isArray(disabledActions) ? disabledActions : []);
    const policyNote = disabledSet.size
      ? ` Administrator policy has DISABLED the following action tools — never emit a write directive for any of these, no matter how clearly the human asks; instead say plainly that it's disabled by policy: ${[...disabledSet].join(', ')}.`
      : '';
    // systemStatic is the identical-across-calls prefix (persona + policy note) — split
    // out from the ever-changing snapshot suffix so a provider that supports prompt
    // caching (see lib/assistantProviders/anthropic.js) can cache just that prefix
    // instead of reprocessing the whole ~5,000-token system+tools block on every
    // chat turn and every read-tool round-trip within one turn.
    const systemStatic = `${JARVIS_PERSONA}${policyNote}`;
    const system = `${systemStatic}\n\n${snapshot}`;
    // Additive 4th layer of the disabled-tools policy gate (on top of, not replacing,
    // the prompt note above, the hard loop gate, and the approval-time recheck below):
    // a disabled write tool is omitted from the tools array sent to the provider
    // entirely, not just discouraged in prose.
    const tools = TOOL_DEFS.filter((t) => t.kind !== 'write' || !(disabledSet.has(t.name) || (t.name === 'recreate_instance' && ['create_instance', 'delete_instance', 'stop_instance'].some(kind => disabledSet.has(kind)))));
    const { bounded, trimmed } = boundMessages(messages);
    // The seam between the client-facing flat {role, content:string}[] shape and the
    // canonical Message[] shape runChatLoop operates on internally for this request's
    // lifetime only (see lib/assistantMessages.js) — nothing downstream of this line
    // ever sees the flat shape again.
    const canonicalMessages = bounded.map((m) => textMessage(m.role, m.content));
    return { assistant, disabledSet, system, systemStatic, tools, bounded: canonicalMessages, trimmed };
  }

  router.post('/api/assistant/chat', asyncHandler(async (req, res) => {
    const prepared = await prepareChat(req, res);
    if (!prepared) return;
    const { assistant, disabledSet, system, systemStatic, tools, bounded, trimmed } = prepared;
    const { wrap, usageAccum } = createUsageAccumulator();
    const getRawReply = wrap((msgs) => assistant.chat({ messages: msgs, system, systemStatic, tools }));
    const getFinalReply = wrap((msgs) => assistant.chat({ messages: msgs, system, systemStatic, tools: [] }));
    const result = await runChatLoop(bounded, system, {
      assistant, getRawReply, getFinalReply, trimmed,
      disabledSet, getServerStore, clientFactory, getPendingActionTickets, req,
      fetchRemoteImages, getUpdatesStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken, getConfidenceCache, getAlertStore,
    });
    await recordUsage(assistant, req, usageAccum);
    res.json(result);
  }));

  // Same result as /api/assistant/chat, delivered as Server-Sent Events so the reply
  // appears token-by-token as the model generates it instead of all at once. Not
  // wrapped in asyncHandler — once SSE headers are sent there's no falling back to a
  // normal JSON error response, so errors are caught and framed as an SSE event here.
  router.post('/api/assistant/chat/stream', async (req, res) => {
    try {
      const prepared = await prepareChat(req, res);
      if (!prepared) return;
      const { assistant, disabledSet, system, systemStatic, tools, bounded, trimmed } = prepared;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const writeSSE = (type, payload) => res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
      const { wrap, usageAccum } = createUsageAccumulator();
      const getRawReply = wrap((msgs) => streamRoundToClient(res, writeSSE, assistant, msgs, system, systemStatic, tools));
      const getFinalReply = wrap((msgs) => streamRoundToClient(res, writeSSE, assistant, msgs, system, systemStatic, []));
      const result = await runChatLoop(bounded, system, {
        assistant, getRawReply, getFinalReply, trimmed,
        onRoundResolved: () => writeSSE('round_continue', {}),
        disabledSet, getServerStore, clientFactory, getPendingActionTickets, req,
        fetchRemoteImages, getUpdatesStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken, getConfidenceCache, getAlertStore,
      });
      await recordUsage(assistant, req, usageAccum);
      writeSSE('done', result);
      res.end();
    } catch (err) {
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: err.expose ? err.message : 'internal error' })}\n\n`);
        res.end();
      } else {
        res.status(err.statusCode || 500).json({ error: err.expose ? err.message : 'internal error' });
      }
    }
  });

  router.post('/api/assistant/actions/:id/approve', requireRole('operator'), asyncHandler(async (req, res) => {
    // Check ownership before consuming — a non-owner's failed attempt must never
    // burn the proposal for the actual owner (defense-in-depth; the id is a
    // random secret only the proposing session ever sees, but this costs nothing).
    const peeked = getPendingActionTickets().peek(req.params.id);
    if (!peeked) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    if (peeked.userId !== req.session.userId) { req.jarvisAudit = classifyJarvisAction(peeked); return res.status(403).json({ error: 'forbidden' }); }
    if (peeked.kind === 'recreate_instance' && req.body?.confirmRecreate !== true) return res.status(400).json({ error: 'Confirm permanent deletion before recreating this instance.', proposalRetained: true });
    let accountSpec;
    if (req.body?.accountSetup !== undefined) {
      try { accountSpec = applyJarvisAccountSetup(peeked, req.body.accountSetup); }
      catch (error) { return res.status(400).json({ error: error.message, proposalRetained: true }); }
    }
    const data = getPendingActionTickets().consume(req.params.id);
    if (!data) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    req.jarvisAudit = classifyJarvisAction(data);
    // Re-check policy at approval time, not just proposal time — a ticket can sit for
    // up to 5 minutes (see lib/wsTickets.js), and an admin may have disabled this exact
    // action in the meantime. The ticket is already consumed either way (never reissued).
    const { disabledActions } = await getAssistantConfigStore().getConfig();
    if (Array.isArray(disabledActions) && (disabledActions.includes(data.kind) || (data.kind === 'recreate_instance' && ['create_instance', 'delete_instance', 'stop_instance'].some(kind => disabledActions.includes(kind))))) {
      return res.status(403).json({ error: `the "${data.kind}" action is disabled by administrator policy` });
    }
    if ((data.kind === 'evacuate_member' || data.kind === 'restore_member') && req.session.role !== 'admin') {
      return res.status(403).json({ error: 'evacuating or restoring a cluster member is an administrator action' });
    }
    const server = await getServerStore().get(data.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    if (data.kind === 'create_backup') {
      if (!getAnvilonixUrl?.() || !getAnvilonixStatusToken?.() || !getAnvilonixTriggerToken?.()) return res.status(501).json({ error: 'Anvilonix backup status and trigger integration must be configured' });
      await client.getInstance(data.instance);
      const status = await fetchAnvilonixStatus({ url: getAnvilonixUrl(), token: getAnvilonixStatusToken() });
      if (!status) return res.status(503).json({ error: 'Backup status unavailable; no backup was requested' });
      const source = matchSourceForServer(status.sources, server);
      if (!source) return res.status(404).json({ error: 'No matching Anvilonix backup source is registered for this server' });
      try {
        const run = await triggerAnvilonixBackup({ url: getAnvilonixUrl(), token: getAnvilonixTriggerToken(), sourceId: source.id, instance: data.instance });
        if (!run?.ok || !run.runId || run.status !== 'running') return res.status(502).json({ error: 'Backup service returned an unexpected response. Check Anvilonix before retrying; a run may have started.' });
        return res.status(202).json({ ok: true, status: 'running', runId: run.runId, instance: data.instance, message: 'Backup started. Completion and any off-site copy are not yet confirmed; check backup status.' });
      } catch (error) {
        return res.status(error.statusCode || 502).json({ error: 'Backup trigger failed. Check Anvilonix run status before retrying.' });
      }
    }
    let result;
    try { result = await executeApprovedAction(accountSpec ? { ...data, spec: accountSpec } : data, client); }
    catch (error) {
      if (data.kind === 'recreate_instance') return res.status(502).json({ error: error.message, actionPartial: true });
      if (accountSpec) return res.status(502).json({ error: 'Instance creation failed. Check instance state before retrying; account data has been omitted from this error.' });
      throw error;
    }
    res.status(result.status).json(result.body);
  }));

  router.post('/api/assistant/actions/:id/reject', asyncHandler(async (req, res) => {
    const peeked = getPendingActionTickets().peek(req.params.id);
    if (!peeked) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    if (peeked.userId !== req.session.userId) return res.status(403).json({ error: 'forbidden' });
    getPendingActionTickets().consume(req.params.id);
    res.json({ ok: true });
  }));

  return router;
}
