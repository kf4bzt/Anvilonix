// Parses the single fenced ```jarvis-action JSON block Jarvis may emit when it
// wants to read specific data or propose a write. Anything malformed or
// unrecognized degrades to "no directive" rather than erroring — this is
// parsed from model output, which is never fully trustworthy input.
//
// Also accepts a plain ```json tag — models occasionally use the generic
// language tag instead of the custom one even when told otherwise. Content
// still has to pass strict shape validation either way, so accepting this
// near-miss doesn't widen what counts as a valid directive, only how
// forgivingly it's recognized.

import { NETWORK_TYPES } from './networkForm.js';
import { POOL_DRIVERS } from './storagePoolForm.js';

const FENCE_RE = /```(?:jarvis-action|json)\s*\n([\s\S]*?)\n```/;

// Canonical list of write-directive tool kinds, with an admin-facing label for
// each. Shared by the policy config API/UI (which tools an admin can disable)
// and the pending-action audit classifier — this is the single source of truth
// for "what write actions does Jarvis know how to propose".
export const WRITE_TOOLS = [
  { kind: 'create_instance', label: 'Create instance' },
  { kind: 'create_snapshot', label: 'Create snapshot' },
  { kind: 'delete_snapshot', label: 'Delete snapshot' },
  { kind: 'restore_snapshot', label: 'Restore snapshot' },
  { kind: 'start_instance', label: 'Start instance' },
  { kind: 'stop_instance', label: 'Stop instance' },
  { kind: 'restart_instance', label: 'Restart instance' },
  { kind: 'delete_instance', label: 'Delete instance' },
  { kind: 'set_instance_profiles', label: 'Change instance profiles' },
  { kind: 'update_instance_config', label: 'Update instance configuration' },
  { kind: 'create_network', label: 'Create network' },
  { kind: 'create_storage_pool', label: 'Create storage pool' },
  { kind: 'create_profile', label: 'Create profile' },
];
export const WRITE_TOOL_KINDS = WRITE_TOOLS.map((t) => t.kind);

function isNonEmptyString(v) { return typeof v === 'string' && v.length > 0; }
function isStringArray(v) { return Array.isArray(v) && v.every((x) => typeof x === 'string'); }
function isPerMemberMap(v) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  return Object.values(v).every((mv) => typeof mv === 'object' && mv !== null && !Array.isArray(mv));
}

function validate(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.type === 'read' && parsed.tool === 'list_instances') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_instances', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'get_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'read', tool: 'get_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_snapshots') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'read', tool: 'list_snapshots', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_images') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_images', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'search_remote_images') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.query)) return null;
    return { type: 'read', tool: 'search_remote_images', server: parsed.server, query: parsed.query };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_cluster_members') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_cluster_members', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_networks') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_networks', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_storage_pools') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_storage_pools', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_profiles') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_profiles', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'get_confidence') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'get_confidence', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_alerts') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_alerts', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'get_updates') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'get_updates', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'get_backups') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'read', tool: 'get_backups', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'create_instance') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!isNonEmptyString(spec.name)) return null;
    if (spec.type !== 'container' && spec.type !== 'virtual-machine') return null;
    if (!isNonEmptyString(spec.image) && !isNonEmptyString(spec.imageFingerprint)) return null;
    if ('profiles' in spec && !isStringArray(spec.profiles)) return null;
    if ('cpu' in spec && typeof spec.cpu !== 'string') return null;
    if ('memory' in spec && typeof spec.memory !== 'string') return null;
    if ('target' in spec && !isNonEmptyString(spec.target)) return null;
    if ('cloudInitUserData' in spec && typeof spec.cloudInitUserData !== 'string') return null;
    if ('cloudInitVendorData' in spec && typeof spec.cloudInitVendorData !== 'string') return null;
    if ('cloudInitNetworkConfig' in spec && typeof spec.cloudInitNetworkConfig !== 'string') return null;
    const cleanSpec = { name: spec.name, type: spec.type };
    if (isNonEmptyString(spec.image)) cleanSpec.image = spec.image;
    if (isNonEmptyString(spec.imageFingerprint)) cleanSpec.imageFingerprint = spec.imageFingerprint;
    if (spec.profiles) cleanSpec.profiles = spec.profiles;
    if (spec.cpu) cleanSpec.cpu = spec.cpu;
    if (spec.memory) cleanSpec.memory = spec.memory;
    if (isNonEmptyString(spec.target)) cleanSpec.target = spec.target;
    if (spec.cloudInitUserData) cleanSpec.cloudInitUserData = spec.cloudInitUserData;
    if (spec.cloudInitVendorData) cleanSpec.cloudInitVendorData = spec.cloudInitVendorData;
    if (spec.cloudInitNetworkConfig) cleanSpec.cloudInitNetworkConfig = spec.cloudInitNetworkConfig;
    return { type: 'write', tool: 'create_instance', server: parsed.server, spec: cleanSpec };
  }
  if (parsed.type === 'write' && parsed.tool === 'create_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    const spec = parsed.spec;
    if (spec !== undefined && (typeof spec !== 'object' || spec === null)) return null;
    if (spec && 'name' in spec && !isNonEmptyString(spec.name)) return null;
    const cleanSpec = {};
    if (spec && isNonEmptyString(spec.name)) cleanSpec.name = spec.name;
    return { type: 'write', tool: 'create_snapshot', server: parsed.server, instance: parsed.instance, spec: cleanSpec };
  }
  if (parsed.type === 'write' && parsed.tool === 'delete_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.snapshot)) return null;
    return { type: 'write', tool: 'delete_snapshot', server: parsed.server, instance: parsed.instance, snapshot: parsed.snapshot };
  }
  if (parsed.type === 'write' && parsed.tool === 'restore_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.snapshot)) return null;
    return { type: 'write', tool: 'restore_snapshot', server: parsed.server, instance: parsed.instance, snapshot: parsed.snapshot };
  }
  if (parsed.type === 'write' && parsed.tool === 'start_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'start_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'stop_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'stop_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'restart_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'restart_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'delete_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'delete_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'set_instance_profiles') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    if (!isStringArray(parsed.profiles) || parsed.profiles.length === 0 || !parsed.profiles.every((p) => p.length > 0)) return null;
    return { type: 'write', tool: 'set_instance_profiles', server: parsed.server, instance: parsed.instance, profiles: parsed.profiles };
  }
  if (parsed.type === 'write' && parsed.tool === 'update_instance_config') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if ('cpu' in spec && typeof spec.cpu !== 'string') return null;
    if ('memory' in spec && typeof spec.memory !== 'string') return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('cloudInitUserData' in spec && typeof spec.cloudInitUserData !== 'string') return null;
    if ('cloudInitVendorData' in spec && typeof spec.cloudInitVendorData !== 'string') return null;
    if ('cloudInitNetworkConfig' in spec && typeof spec.cloudInitNetworkConfig !== 'string') return null;
    // Only the curated limits + description + cloud-init fields — not the advanced
    // key/value table, which is open-ended low-level Incus config a model shouldn't
    // freely edit. At least one field must actually be present, or there's nothing to
    // propose.
    const curatedFields = ['cpu', 'memory', 'description', 'cloudInitUserData', 'cloudInitVendorData', 'cloudInitNetworkConfig'];
    if (!curatedFields.some((f) => f in spec)) return null;
    const cleanSpec = {};
    for (const f of curatedFields) if (f in spec) cleanSpec[f] = spec[f];
    return { type: 'write', tool: 'update_instance_config', server: parsed.server, instance: parsed.instance, spec: cleanSpec };
  }
  if (parsed.type === 'write' && parsed.tool === 'create_network') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!NETWORK_TYPES.includes(spec.type)) return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('values' in spec && (typeof spec.values !== 'object' || spec.values === null || Array.isArray(spec.values))) return null;
    if ('perMember' in spec && !isPerMemberMap(spec.perMember)) return null;
    return { type: 'write', tool: 'create_network', server: parsed.server, spec: { type: spec.type, name: spec.name, description: spec.description || '', values: spec.values || {}, perMember: spec.perMember || {} } };
  }
  if (parsed.type === 'write' && parsed.tool === 'create_storage_pool') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!POOL_DRIVERS.includes(spec.driver)) return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('values' in spec && (typeof spec.values !== 'object' || spec.values === null || Array.isArray(spec.values))) return null;
    if ('perMember' in spec && !isPerMemberMap(spec.perMember)) return null;
    return { type: 'write', tool: 'create_storage_pool', server: parsed.server, spec: { driver: spec.driver, name: spec.name, description: spec.description || '', values: spec.values || {}, perMember: spec.perMember || {} } };
  }
  if (parsed.type === 'write' && parsed.tool === 'create_profile') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('cpu' in spec && typeof spec.cpu !== 'string') return null;
    if ('memory' in spec && typeof spec.memory !== 'string') return null;
    if ('cloudInitUserData' in spec && typeof spec.cloudInitUserData !== 'string') return null;
    if ('cloudInitVendorData' in spec && typeof spec.cloudInitVendorData !== 'string') return null;
    if ('cloudInitNetworkConfig' in spec && typeof spec.cloudInitNetworkConfig !== 'string') return null;
    if ('config' in spec && (typeof spec.config !== 'object' || spec.config === null || Array.isArray(spec.config))) return null;
    if ('devices' in spec && !Array.isArray(spec.devices)) return null;
    return {
      type: 'write',
      tool: 'create_profile',
      server: parsed.server,
      spec: {
        name: spec.name, description: spec.description || '', cpu: spec.cpu || '', memory: spec.memory || '',
        cloudInitUserData: spec.cloudInitUserData || '', cloudInitVendorData: spec.cloudInitVendorData || '', cloudInitNetworkConfig: spec.cloudInitNetworkConfig || '',
        config: spec.config || {}, devices: spec.devices || [],
      },
    };
  }
  return null;
}

export function parseDirective(replyText) {
  const match = FENCE_RE.exec(replyText);
  if (!match) return { directive: null, visibleText: replyText };
  const visibleText = (replyText.slice(0, match.index) + replyText.slice(match.index + match[0].length)).trim();
  let parsed;
  try { parsed = JSON.parse(match[1]); }
  catch { return { directive: null, visibleText }; }
  return { directive: validate(parsed), visibleText };
}
