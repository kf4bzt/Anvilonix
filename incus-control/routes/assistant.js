import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { parseDirective } from '../lib/assistantDirective.js';
import { classifyJarvisAction } from '../lib/auditLog.js';
import { projectInstance } from '../lib/instanceView.js';
import { formatBytes, formatCpuTime } from '../lib/formatUsage.js';
import { buildCreateSpec } from '../lib/createInstanceSpec.js';
import { isValidInstanceName } from '../lib/validate.js';
import { isValidSnapshotName, normalizeSnapshot } from '../lib/snapshot.js';
import { normalizeLocalImage } from '../lib/imageNormalize.js';
import { incusArchToSimplestreams } from '../lib/archMap.js';
import { normalizeMember } from '../lib/clusterView.js';
import { normalizeNetwork, normalizeProfile } from '../lib/health.js';
import { assembleStoragePools } from '../lib/assembleStoragePools.js';
import { evaluateServerConfidence } from '../lib/overview.js';
import { normalizeBackup } from '../lib/backup.js';
import { snapshotName } from '../lib/snapshotName.js';
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';
import { validateNetworkForm } from '../lib/networkForm.js';
import { createNetworkWithRollback } from '../lib/createNetworkAction.js';
import { validatePoolForm } from '../lib/storagePoolForm.js';
import { createStoragePoolWithRollback } from '../lib/createStoragePoolAction.js';
import { validateProfile, buildDevices } from '../lib/profileForm.js';
import { validateConfigEdit, mergeConfig, changedKeys, restartRequired, CURATED_KEYS, CLOUD_INIT_KEYS, PROTECTED_PREFIXES } from '../lib/instanceConfig.js';
import { requireRole } from '../auth/auth.js';

const MAX_TEXT_LENGTH = 12000;
const MAX_CONVERSATION_LENGTH = 16000;
const MAX_READ_ROUNDTRIPS = 3;
const JARVIS_PERSONA = 'You are Jarvis, the assistant built into Anvilonix, a web-based management platform for Incus containers and virtual machines. Answer questions about the infrastructure using the snapshot data provided below. You can explain, summarize, answer questions about current state, and propose actions for a human to approve — but you must never claim to have performed an action yourself; only an explicit human approval can make a change happen. Be concise and specific.';
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail — both this and list_instances include "cpuLimit"/"memoryLimit" (empty string if no limit is set) and "profiles" (its attached profile names), so you can give SPECIFIC configuration guidance (e.g. "no memory limit is set and it\'s using 3.2GB" or "current CPU limit is 1, consider raising it") instead of vague advice, and propose update_instance_config (below) with a real value grounded in what you observed here or the human specified — never invent a limit; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"read","tool":"list_cluster_members","server":"<server name>"} to list a server\'s cluster membership — ALWAYS call this tool when asked about cluster membership or status, even if the server\'s own name contains the word "cluster" (a server\'s NAME is just a label chosen by a human, never proof of its actual clustering state) — the tool returns {"enabled":false} if the server genuinely is not part of a cluster, which is normal, not an error, but that must come from calling the tool, never assumed from the name; {"type":"read","tool":"list_networks","server":"<server name>"} to list a server\'s networks; {"type":"read","tool":"list_storage_pools","server":"<server name>"} to list a server\'s storage pools; {"type":"read","tool":"list_profiles","server":"<server name>"} to list a server\'s profiles; {"type":"read","tool":"get_confidence","server":"<server name>"} to see a server\'s operational confidence scores and per-workload factor breakdowns (what\'s driving each workload\'s score, e.g. missing backups, host issues); {"type":"read","tool":"list_alerts","server":"<server name>"} to see the full detail (rule, subject, message, first/last seen) of that server\'s currently active alerts — the fleet snapshot above already gives you a one-line "[severity] title" per active alert on every turn, so call this when you need more than that, e.g. the human asks "what\'s actually firing" or which specific storage pool/cluster member/instance an alert is about; {"type":"read","tool":"get_updates","server":"<server name>"} to see a server\'s update status — its own Incus daemon version/mismatch flags, per-instance image build freshness, and per-instance pending guest OS package updates; {"type":"read","tool":"get_backups","server":"<server name>","instance":"<instance name>"} to see an instance\'s existing backups and its backup schedule; {"type":"write","tool":"set_instance_profiles","server":"<server name>","instance":"<instance name>","profiles":["<profile name>", "..."]} to PROPOSE replacing an instance\'s attached profile list with the given REAL profile names (from a prior list_profiles read — never invent one), in the exact order they should apply; {"type":"write","tool":"update_instance_config","server":"<server name>","instance":"<instance name>","spec":{"cpu":"<optional>","memory":"<optional>","description":"<optional>","cloudInitUserData":"<optional>","cloudInitVendorData":"<optional>","cloudInitNetworkConfig":"<optional>"}} to PROPOSE changing an instance\'s CPU limit, memory limit, description, and/or cloud-init config — include ONLY the field(s) you actually want to change (an omitted field is left exactly as it is now, never cleared); "cpu" is a whole core count or an Incus CPU set like "2" or "0-3", "memory" is a size like "512MiB" or "2GiB" (or "" to remove an existing limit — only do this if the human asked to remove it), grounded in a real value you observed via get_instance/list_instances or the human specified, never invented; "cloudInitUserData"/"cloudInitVendorData"/"cloudInitNetworkConfig" are raw cloud-init YAML (the standard #cloud-config format for user-data — packages, users, ssh_authorized_keys, runcmd, etc.) written directly by you from what the human described, never invented boilerplate they didn\'t ask for — CRITICAL: cloud-init only ever runs on an instance\'s very first boot, so changing these on an EXISTING instance (as opposed to at create_instance time) has NO EFFECT if it has already started before; say so plainly when proposing this on an existing instance rather than implying it will apply; this only covers the curated CPU/memory/description/cloud-init fields, not the advanced low-level config table — for anything else, tell the human to use the instance\'s Config dialog directly; {"type":"write","tool":"create_network","server":"<server name>","spec":{"type":"bridge"|"ovn"|"macvlan"|"physical","name":"<name>","description":"<optional>","values":{},"perMember":{}}} to PROPOSE creating a network — "type" MUST be one of exactly those four values, "values" holds type-specific fields (fill in ONLY fields the human specified or that are clearly implied — never invent a placeholder value for a field you don\'t actually know); on a CLUSTERED server, some types (macvlan, physical) need a real value per cluster member (e.g. a different parent interface on each node) — supply it via "perMember", an object keyed by the EXACT member name (from a prior list_cluster_members read) mapping to that member\'s field values, e.g. {"node1":{"parent":"eth0"}}; ask the human for real per-node values rather than inventing them, and omit "perMember" entirely for types with no per-member fields (bridge, ovn) — it is filled in automatically in that case; {"type":"write","tool":"create_storage_pool","server":"<server name>","spec":{"driver":"dir"|"nfs"|"btrfs"|"zfs"|"lvm"|"ceph","name":"<name>","description":"<optional>","values":{},"perMember":{}}} to PROPOSE creating a storage pool — "driver" MUST be one of exactly those six values ("nfs" is a friendlier alias for "dir" pointed at an NFS export the human has ALREADY mounted on each cluster member — Incus Control never mounts anything itself, so only propose "nfs" when the human has said the mount already exists), "values" holds driver-specific fields (same "never invent a placeholder" rule as create_network); same "perMember" rule as create_network — dir/nfs/btrfs/zfs/lvm often need a real per-node device path (for nfs, the local path where that member already has the export mounted), ceph does not; {"type":"write","tool":"create_profile","server":"<server name>","spec":{"name":"<name>","description":"<optional>","cpu":"<optional core count>","memory":"<optional, e.g. 2GB>","cloudInitUserData":"<optional>","cloudInitVendorData":"<optional>","cloudInitNetworkConfig":"<optional>","config":{},"devices":[]}} to PROPOSE creating a profile — OMIT "cpu"/"memory"/"cloudInitUserData"/"cloudInitVendorData"/"cloudInitNetworkConfig"/"config"/"devices" entirely rather than filling them with placeholder values when you don\'t have real ones; a profile carrying a cloud-init config is the natural way to give the SAME cloud-init setup to multiple future containers/VMs (both instance types use identical config keys, no per-type difference) — prefer this over repeating the same cloud-init fields on every create_instance when the human describes a reusable setup; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", "memory", "target", "cloudInitUserData", "cloudInitVendorData", and "cloudInitNetworkConfig"; OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. The cloud-init fields are the same raw YAML as update_instance_config/create_profile above — write real content from what the human described, never invented boilerplate — and unlike setting them on an EXISTING instance, setting them here at CREATE time is exactly when cloud-init actually runs (its very first boot), so this is the tool to use when a human asks for a container or VM that comes up already configured (packages installed, a user created, an SSH key added, etc.), not update_instance_config. "target" only makes sense on a CLUSTERED server — it names the exact cluster member (from a prior list_cluster_members read, e.g. member load shown there) to place the instance on; omit it entirely to let Incus auto-place. Never invent a member name — read the real member list first, or ask the human which member they want. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. CRITICAL: the fenced block IS the proposal — there is no separate confirmation step in words. The moment you say (in any phrasing) that you are proposing, about to propose, or ready to propose something, you MUST include the fenced jarvis-action block for that exact action IN THAT SAME REPLY. Never describe a proposal and say "please confirm" while withholding the block for a later turn — the human approves the block itself (via an Approve button), not a sentence, so a reply that talks about proposing something without the block accomplishes nothing and leaves the human stuck. If the human then says something like "yes" or "go ahead", treat that as confirmation to emit the block now, in this reply. A message reading exactly "[Action approved] ...", "[Action rejected] ...", "[Action expired] ...", or "[Action failed] ..." is NOT something the human typed — it\'s the app itself reporting what actually happened to your most recent proposal. Treat it as authoritative and, most importantly, as a signal that the state you read before proposing it may now be stale: if the human then asks about that resource\'s current state, issue a fresh read tool call and answer from that, never by repeating what you said earlier in the conversation. "[Action expired]"/"[Action failed]" both mean the action was NOT executed — never imply otherwise, and if it still seems needed, offer to propose it again. When asked to "suggest a fix", "suggest how to improve" a workload\'s confidence, or how to address a specific alert or update-awareness item, prefer PROPOSING a concrete write directive over vague prose whenever one genuinely resolves the underlying condition: a stopped/idle workload that should be running → start_instance; a missing or stale recovery point → create_snapshot; CPU or memory resource pressure on a specific instance → update_instance_config with a specific higher limit grounded in what you observe (read the instance\'s current limit and usage first — never guess a round number); attached profiles clearly missing something the human describes → set_instance_profiles. Some conditions have NO corresponding write tool in this app — host-level memory or storage pressure (as opposed to one instance\'s own limit), a down cluster member, an outdated or version-mismatched Incus daemon, and pending guest OS package updates are all real conditions this app cannot act on directly. For those, say so plainly and give specific textual guidance instead — never propose a directive this app cannot actually perform, and never fall back to vague generic advice just because no tool exists; be as specific as the data available to you allows. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';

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

async function executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages, getUpdatesStore, getBackupStore, getConfidenceCache, getAlertStore }) {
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
      const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
        const name = m.server_name || m.name;
        const state = await client.getClusterMemberState(name).catch(() => null);
        const normalized = normalizeMember(m, state);
        return { ...normalized, memoryTotal: formatBytes(normalized.memoryTotal), memoryUsed: formatBytes(normalized.memoryUsed) };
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
      const { infrastructure, workloads } = await evaluateServerConfidence(client, server.name, guestUpdatesByInstance);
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
      const [rawBackups, schedule] = await Promise.all([
        client.listBackups(directive.instance).catch(() => []),
        getBackupStore().getSchedule(server.id, directive.instance),
      ]);
      return { backups: (Array.isArray(rawBackups) ? rawBackups : []).map(normalizeBackup), schedule };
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

function describeCreateAction(spec, serverName, target) {
  const kind = spec.type === 'virtual-machine' ? 'virtual machine' : 'container';
  const image = spec.image || spec.imageFingerprint;
  const profilesNote = spec.profiles && spec.profiles.length ? ` with profile(s) ${spec.profiles.join(', ')}` : '';
  const targetNote = target ? ` (member ${target})` : '';
  return `Create ${kind} "${spec.name}" on ${serverName}${targetNote} using ${image}${profilesNote}`;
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

function describeCreateNetworkAction(type, name, serverName) {
  return `Create ${type} network "${name}" on ${serverName}`;
}

function describeCreateStoragePoolAction(driver, name, serverName) {
  return `Create ${driver} storage pool "${name}" on ${serverName}`;
}

function describeCreateProfileAction(name, serverName) {
  return `Create profile "${name}" on ${serverName}`;
}

// Rollback guidance shown alongside a pending action's description, before a human
// approves it — how to undo this specific action if it turns out to be wrong. Kept
// deliberately honest: several Incus operations (delete, restore) are NOT reversible
// through the app, and the text says so rather than implying a safety net that
// doesn't exist.
function rollbackForCreateInstance(name, serverName) {
  return `To undo: delete instance "${name}" on ${serverName}.`;
}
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
function rollbackForCreateNetwork(name, serverName) {
  return `To undo: delete network "${name}" on ${serverName}.`;
}
function rollbackForCreateStoragePool(name, serverName) {
  return `To undo: delete storage pool "${name}" on ${serverName} (only possible while nothing is using it yet).`;
}
function rollbackForCreateProfile(name, serverName) {
  return `To undo: delete profile "${name}" on ${serverName} (only possible while no instance uses it yet).`;
}

// Auto-detects clustering and resolves a real perMember array from the
// cluster's actual member list, so Jarvis never has to know or guess member
// names. Any failure (server genuinely isn't clustered, or the client fake
// used in a test doesn't implement getCluster/listClusterMembers at all)
// degrades to perMember: [] — the existing single-server path, a safe
// fallback since a truly-clustered target will then just surface Incus's
// own real "not pending on any node" error at approval time.
async function resolvePerMember(client, directiveSpecPerMember) {
  try {
    const cluster = await client.getCluster();
    if (!cluster || !cluster.enabled) return [];
    const raw = await client.listClusterMembers();
    const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
    return memberNames.map((name) => ({ target: name, values: (directiveSpecPerMember && directiveSpecPerMember[name]) || {} }));
  } catch {
    return [];
  }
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

// Detects a reply that talks about proposing/confirming a write action but doesn't
// actually include the fenced jarvis-action block — a real model reliability quirk seen
// in practice (Jarvis says "here's the proposal... please confirm" and then emits
// nothing), which otherwise leaves the human with no Approve button and no way to
// proceed short of re-asking. The system prompt now tells the model this never happens,
// but this is the server-side safety net for when it still does.
const UNFULFILLED_PROPOSAL_RE = /\bpropos\w*\b/i;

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

// The read/write-tool loop shared by both the plain JSON chat route and the streaming
// one below. Callers differ only in HOW a round's raw reply is obtained — a plain
// `await assistant.chat(...)` for the JSON route, or a token-by-token streamed call
// for the SSE route (see streamRoundToClient) — and in what, if anything, happens
// when a round turns out to need another round (onRoundResolved). Everything else —
// directive validation, every write-tool branch, ticket issuance, the missing-
// directive nudge retry, the round-cap note — is unchanged from before this was
// extracted; each `return res.json({...})` site simply became `return {...}`.
//
// `if (i > 0) onRoundResolved()` is the one new line: since this is a `for` loop,
// reaching iteration i>0 can only happen because the previous round decided to
// `continue` (every other path returns or breaks) — so this single check, not one
// at each of the ~12 individual continue/return/break sites, is enough to tell a
// streaming caller "the previous round's streamed tokens turned out to be internal;
// discard them."
async function runChatLoop(initialMessages, system, {
  getRawReply, onRoundResolved = () => {}, trimmed,
  disabledSet, getServerStore, clientFactory, getPendingActionTickets, req,
  fetchRemoteImages, getUpdatesStore, getBackupStore, getConfidenceCache, getAlertStore,
}) {
  let loopMessages = initialMessages;
  let finalVisibleText = '';
  let nudgedForMissingDirective = false;
  for (let i = 0; i < MAX_READ_ROUNDTRIPS; i += 1) {
    if (i > 0) onRoundResolved();
    const rawReply = await getRawReply(loopMessages);
    const { directive, visibleText } = parseDirective(rawReply);
    if (!directive) {
      // One bounded retry: if the reply reads like an unfulfilled proposal, ask the
      // model to actually emit the block instead of silently returning a dead end to
      // the human. A false-positive nudge (the model was only explaining what it CAN
      // propose, not proposing something now) is harmless — the retry just clarifies
      // that instead of forcing a fake action.
      if (!nudgedForMissingDirective && UNFULFILLED_PROPOSAL_RE.test(visibleText)) {
        nudgedForMissingDirective = true;
        loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: 'You described a proposal but did not include the fenced ```jarvis-action code block, so nothing was actually proposed and no Approve button was shown. If you meant to propose a specific action right now, emit the fenced block for it in this reply. If you were only explaining what you can do in general, say so instead.' }];
        continue;
      }
      finalVisibleText = visibleText;
      break;
    }
    if (directive.type === 'write') {
      // Hard server-side gate — the policy note above is a courtesy to keep the model
      // from proposing a disabled action at all, but a write directive is never trusted
      // just because the model omitted or ignored the note.
      if (disabledSet.has(directive.tool)) {
        loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: `the "${directive.tool}" action is disabled by administrator policy` })}` }];
        continue;
      }
      const servers = await getServerStore().list();
      const server = servers.find((s) => s.name === directive.server);
      if (!server) {
        loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: `unknown server "${directive.server}"` })}` }];
        continue;
      }
      if (directive.tool === 'create_snapshot') {
        const snapName = directive.spec.name || snapshotName();
        if (!isValidSnapshotName(snapName)) {
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: 'invalid snapshot name' })}` }];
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
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: `unknown instance "${directive.instance}" on "${server.name}"` })}` }];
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
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: e.expose ? e.message : 'invalid configuration' })}` }];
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
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: v.errors.join('; ') })}` }];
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
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: v.errors.join('; ') })}` }];
          continue;
        }
        const description = describeCreateStoragePoolAction(directive.spec.driver, directive.spec.name, server.name);
        const rollback = rollbackForCreateStoragePool(directive.spec.name, server.name);
        const id = getPendingActionTickets().issue({ kind: 'create_storage_pool', userId: req.session.userId, serverId: server.id, spec: directive.spec, perMember, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (directive.tool === 'create_profile') {
        const pv = validateProfile({ name: directive.spec.name, devices: directive.spec.devices });
        if (!pv.ok) {
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: pv.errors.join('; ') })}` }];
          continue;
        }
        try {
          validateConfigEdit({
            description: directive.spec.description, cpu: directive.spec.cpu, memory: directive.spec.memory,
            cloudInitUserData: directive.spec.cloudInitUserData, cloudInitVendorData: directive.spec.cloudInitVendorData, cloudInitNetworkConfig: directive.spec.cloudInitNetworkConfig,
            config: directive.spec.config,
          });
        } catch (e) {
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: e.expose ? e.message : 'invalid profile configuration' })}` }];
          continue;
        }
        const description = describeCreateProfileAction(directive.spec.name, server.name);
        const rollback = rollbackForCreateProfile(directive.spec.name, server.name);
        const id = getPendingActionTickets().issue({ kind: 'create_profile', userId: req.session.userId, serverId: server.id, spec: directive.spec, description });
        return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
      }
      if (!isValidInstanceName(directive.spec.name)) {
        loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: 'invalid instance name' })}` }];
        continue;
      }
      const client = await clientFactory(server);
      const resolvedTarget = await resolveTarget(client, directive.spec.target);
      if (!resolvedTarget.ok) {
        loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: resolvedTarget.error })}` }];
        continue;
      }
      const incusSpec = buildCreateSpec(directive.spec);
      const description = describeCreateAction(directive.spec, server.name, resolvedTarget.target);
      const rollback = rollbackForCreateInstance(directive.spec.name, server.name);
      const id = getPendingActionTickets().issue({ kind: 'create_instance', userId: req.session.userId, serverId: server.id, spec: incusSpec, target: resolvedTarget.target, description });
      return { reply: visibleText, trimmed, pendingAction: { id, description, rollback } };
    }
    if (directive.type !== 'read') { finalVisibleText = visibleText; break; }
    const toolResult = await executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages, getUpdatesStore, getBackupStore, getConfidenceCache, getAlertStore });
    loopMessages = [
      ...loopMessages,
      { role: 'assistant', content: rawReply },
      { role: 'user', content: `[Tool result] ${JSON.stringify(toolResult)}` },
    ];
    if (i === MAX_READ_ROUNDTRIPS - 1) {
      finalVisibleText = `${visibleText} (Note: I stopped checking more details to keep this response fast — ask again if you need more.)`.trim();
    }
  }
  return { reply: finalVisibleText, trimmed };
}

// Streams one round's reply token-by-token to the client over an already-open SSE
// response, filtering out the fenced jarvis-action/json block entirely (it was never
// shown to the human even in the non-streaming path — parseDirective strips it before
// visibleText ever reaches a response) while still returning the FULL raw text
// (fence included) once done, since runChatLoop needs the complete text to run
// parseDirective on, exactly as the non-streaming path already does.
//
// Buffers only the current incomplete line — fences are always emitted on their own
// line (see JARVIS_ACTION_INSTRUCTIONS / FENCE_RE), so holding back a partial last
// line is enough to avoid ever forwarding a fence marker that arrived split across
// two stream chunks.
async function streamRoundToClient(res, writeSSE, assistant, messages, system) {
  const OPEN_RE = /^```(?:jarvis-action|json)[ \t]*$/;
  let acc = '';
  let sent = 0;
  let inFence = false;
  for await (const token of assistant.chatStream({ messages, system })) {
    acc += token;
    let nl;
    while ((nl = acc.indexOf('\n', sent)) !== -1) {
      const line = acc.slice(sent, nl);
      if (!inFence && OPEN_RE.test(line.trimEnd())) {
        inFence = true;
      } else if (inFence && line.trim() === '```') {
        inFence = false;
      } else if (!inFence) {
        writeSSE('token', { text: `${line}\n` });
      }
      sent = nl + 1;
    }
  }
  if (!inFence && sent < acc.length) writeSSE('token', { text: acc.slice(sent) });
  return acc;
}

export function assistantRoutes({ resolveAssistant, buildSnapshot, getServerStore, clientFactory, getPendingActionTickets, synthesizeSpeech, fetchRemoteImages, getUpdatesStore, getBackupStore, getAssistantConfigStore, getConfidenceCache, getAlertStore }) {
  const router = Router();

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
    const system = `${JARVIS_PERSONA}${JARVIS_ACTION_INSTRUCTIONS}${policyNote}\n\n${snapshot}`;
    const { bounded, trimmed } = boundMessages(messages);
    return { assistant, disabledSet, system, bounded, trimmed };
  }

  router.post('/api/assistant/chat', asyncHandler(async (req, res) => {
    const prepared = await prepareChat(req, res);
    if (!prepared) return;
    const { assistant, disabledSet, system, bounded, trimmed } = prepared;
    const result = await runChatLoop(bounded, system, {
      assistant, getRawReply: (msgs) => assistant.chat({ messages: msgs, system }), trimmed,
      disabledSet, getServerStore, clientFactory, getPendingActionTickets, req,
      fetchRemoteImages, getUpdatesStore, getBackupStore, getConfidenceCache, getAlertStore,
    });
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
      const { assistant, disabledSet, system, bounded, trimmed } = prepared;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const writeSSE = (type, payload) => res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
      const result = await runChatLoop(bounded, system, {
        assistant, getRawReply: (msgs) => streamRoundToClient(res, writeSSE, assistant, msgs, system), trimmed,
        onRoundResolved: () => writeSSE('round_continue', {}),
        disabledSet, getServerStore, clientFactory, getPendingActionTickets, req,
        fetchRemoteImages, getUpdatesStore, getBackupStore, getConfidenceCache, getAlertStore,
      });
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

  router.post('/api/assistant/speak', asyncHandler(async (req, res) => {
    // No explicit length cap here beyond type/emptiness — relies on express.json()'s
    // default 100KB body limit to bound how much text a single synthesis call can see;
    // SYNTHESIS_TIMEOUT_MS in lib/piperTts.js separately bounds how long synthesis runs.
    const { text } = req.body || {};
    if (!text || typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    const audio = await synthesizeSpeech(text);
    res.setHeader('Content-Type', 'audio/wav');
    res.send(audio);
  }));

  router.post('/api/assistant/actions/:id/approve', requireRole('operator'), asyncHandler(async (req, res) => {
    // Check ownership before consuming — a non-owner's failed attempt must never
    // burn the proposal for the actual owner (defense-in-depth; the id is a
    // random secret only the proposing session ever sees, but this costs nothing).
    const peeked = getPendingActionTickets().peek(req.params.id);
    if (!peeked) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    if (peeked.userId !== req.session.userId) { req.jarvisAudit = classifyJarvisAction(peeked); return res.status(403).json({ error: 'forbidden' }); }
    const data = getPendingActionTickets().consume(req.params.id);
    if (!data) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    req.jarvisAudit = classifyJarvisAction(data);
    // Re-check policy at approval time, not just proposal time — a ticket can sit for
    // up to 5 minutes (see lib/wsTickets.js), and an admin may have disabled this exact
    // action in the meantime. The ticket is already consumed either way (never reissued).
    const { disabledActions } = await getAssistantConfigStore().getConfig();
    if (Array.isArray(disabledActions) && disabledActions.includes(data.kind)) {
      return res.status(403).json({ error: `the "${data.kind}" action is disabled by administrator policy` });
    }
    const server = await getServerStore().get(data.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    if (data.kind === 'create_snapshot') {
      await client.createSnapshot(data.instance, data.snapshotName, false);
      return res.status(201).json({ ok: true, name: data.snapshotName, instance: data.instance });
    }
    if (data.kind === 'delete_snapshot') {
      await client.deleteSnapshot(data.instance, data.snapshot);
      return res.status(200).json({ ok: true, name: data.snapshot, instance: data.instance });
    }
    if (data.kind === 'restore_snapshot') {
      await client.restoreSnapshot(data.instance, data.snapshot);
      return res.status(200).json({ ok: true, name: data.snapshot, instance: data.instance });
    }
    if (data.kind === 'start_instance' || data.kind === 'stop_instance' || data.kind === 'restart_instance') {
      const action = data.kind.replace('_instance', '');
      await client.instanceAction(data.instance, action);
      return res.status(200).json({ ok: true, name: data.instance, instance: data.instance });
    }
    if (data.kind === 'delete_instance') {
      await deleteInstanceWithStop(client, data.instance);
      return res.status(200).json({ ok: true, name: data.instance });
    }
    if (data.kind === 'set_instance_profiles') {
      await client.patchInstance(data.instance, { profiles: data.profiles });
      return res.status(200).json({ ok: true, name: data.instance });
    }
    if (data.kind === 'update_instance_config') {
      // Re-fetch rather than trust anything cached on the ticket beyond the resolved intent —
      // the ticket can sit for a few minutes, and architecture/devices/profiles must reflect
      // the instance's actual current state, same as the direct Config dialog's own route.
      const inst = await client.getInstance(data.instance);
      const current = inst.config || {};
      const nextConfig = mergeConfig(current, data.intent);
      await client.putInstance(data.instance, {
        architecture: inst.architecture,
        config: nextConfig,
        devices: inst.devices,
        ephemeral: inst.ephemeral,
        profiles: inst.profiles,
        description: 'description' in data.intent ? data.intent.description : inst.description,
      });
      return res.status(200).json({ ok: true, name: data.instance });
    }
    if (data.kind === 'create_network') {
      await createNetworkWithRollback(client, data.spec.type, data.spec.name, { description: data.spec.description, ...data.spec.values }, data.perMember || []);
      return res.status(201).json({ ok: true, name: data.spec.name });
    }
    if (data.kind === 'create_storage_pool') {
      await createStoragePoolWithRollback(client, data.spec.driver, data.spec.name, { description: data.spec.description, ...data.spec.values }, data.perMember || []);
      return res.status(201).json({ ok: true, name: data.spec.name });
    }
    if (data.kind === 'create_profile') {
      const intent = validateConfigEdit({
        description: data.spec.description, cpu: data.spec.cpu, memory: data.spec.memory,
        cloudInitUserData: data.spec.cloudInitUserData, cloudInitVendorData: data.spec.cloudInitVendorData, cloudInitNetworkConfig: data.spec.cloudInitNetworkConfig,
        config: data.spec.config,
      });
      await client.createProfile({ name: data.spec.name, description: intent.description ?? data.spec.description ?? '', config: mergeConfig({}, intent), devices: buildDevices(data.spec.devices) });
      return res.status(201).json({ ok: true, name: data.spec.name });
    }
    await client.createInstance(data.spec, data.target);
    res.status(201).json({ ok: true, name: data.spec.name });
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
