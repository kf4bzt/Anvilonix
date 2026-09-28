// validateToolCall(name, args) re-validates a tool call's arguments after
// they come back from a provider's native tool-calling API, as
// defense-in-depth — provider-side JSON-Schema enforcement strictness varies
// by provider/model, so this never simply trusts it. Anything malformed or
// unrecognized degrades to "no directive" rather than erroring — this is
// parsed from model output, which is never fully trustworthy input.

import { NETWORK_TYPES } from './networkForm.js';
import { POOL_DRIVERS } from './storagePoolForm.js';

// Canonical list of write-directive tool kinds, with an admin-facing label for
// each. Shared by the policy config API/UI (which tools an admin can disable)
// and the pending-action audit classifier — this is the single source of truth
// for "what write actions does Jarvis know how to propose".
export const WRITE_TOOLS = [
  { kind: 'create_instance', label: 'Create instance' },
  { kind: 'recreate_instance', label: 'Recreate instance (destructive)' },
  { kind: 'create_backup', label: 'Create backup' },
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
  { kind: 'move_instance', label: 'Move instance' },
  { kind: 'evacuate_member', label: 'Evacuate cluster member' },
  { kind: 'restore_member', label: 'Restore cluster member' },
];
export const WRITE_TOOL_KINDS = WRITE_TOOLS.map((t) => t.kind);

function isNonEmptyString(v) { return typeof v === 'string' && v.length > 0; }
function isStringArray(v) { return Array.isArray(v) && v.every((x) => typeof x === 'string'); }
function isPerMemberMap(v) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  return Object.values(v).every((mv) => typeof mv === 'object' && mv !== null && !Array.isArray(mv));
}

// Re-validates a native tool call's arguments, returning either null (malformed
// or unrecognized) or a clean `{tool, ...fields}` object — the same shape the
// old fenced-block `validate()` used to return, minus the `type` field (read
// vs write is now looked up from TOOL_DEFS_BY_NAME by the caller, not trusted
// from anything the model sends).
export function validateToolCall(name, args) {
  const parsed = args && typeof args === 'object' ? args : {};
  if (name === 'list_instances') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'list_instances', server: parsed.server };
  }
  if (name === 'get_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { tool: 'get_instance', server: parsed.server, instance: parsed.instance };
  }
  if (name === 'list_snapshots') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { tool: 'list_snapshots', server: parsed.server, instance: parsed.instance };
  }
  if (name === 'list_images') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'list_images', server: parsed.server };
  }
  if (name === 'search_remote_images') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.query)) return null;
    return { tool: 'search_remote_images', server: parsed.server, query: parsed.query };
  }
  if (name === 'list_cluster_members') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'list_cluster_members', server: parsed.server };
  }
  if (name === 'list_networks') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'list_networks', server: parsed.server };
  }
  if (name === 'list_storage_pools') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'list_storage_pools', server: parsed.server };
  }
  if (name === 'list_profiles') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'list_profiles', server: parsed.server };
  }
  if (name === 'get_confidence') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'get_confidence', server: parsed.server };
  }
  if (name === 'list_alerts') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'list_alerts', server: parsed.server };
  }
  if (name === 'get_updates') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { tool: 'get_updates', server: parsed.server };
  }
  if (name === 'get_backups') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { tool: 'get_backups', server: parsed.server, instance: parsed.instance };
  }
  if (name === 'create_instance' || name === 'recreate_instance') {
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
    if ('devices' in spec && !Array.isArray(spec.devices)) return null;
    for (const field of ['pool', 'disk', 'network']) if (field in spec && !isNonEmptyString(spec[field])) return null;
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
    if (spec.devices) cleanSpec.devices = spec.devices;
    for (const field of ['pool', 'disk', 'network']) if (spec[field]) cleanSpec[field] = spec[field];
    return { tool: name, server: parsed.server, spec: cleanSpec };
  }
  if (name === 'create_backup') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { tool: 'create_backup', server: parsed.server, instance: parsed.instance };
  }
  if (name === 'create_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    const spec = parsed.spec;
    if (spec !== undefined && (typeof spec !== 'object' || spec === null)) return null;
    if (spec && 'name' in spec && !isNonEmptyString(spec.name)) return null;
    const cleanSpec = {};
    if (spec && isNonEmptyString(spec.name)) cleanSpec.name = spec.name;
    return { tool: 'create_snapshot', server: parsed.server, instance: parsed.instance, spec: cleanSpec };
  }
  if (name === 'delete_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.snapshot)) return null;
    return { tool: 'delete_snapshot', server: parsed.server, instance: parsed.instance, snapshot: parsed.snapshot };
  }
  if (name === 'restore_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.snapshot)) return null;
    return { tool: 'restore_snapshot', server: parsed.server, instance: parsed.instance, snapshot: parsed.snapshot };
  }
  if (name === 'start_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { tool: 'start_instance', server: parsed.server, instance: parsed.instance };
  }
  if (name === 'stop_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { tool: 'stop_instance', server: parsed.server, instance: parsed.instance };
  }
  if (name === 'restart_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { tool: 'restart_instance', server: parsed.server, instance: parsed.instance };
  }
  if (name === 'delete_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { tool: 'delete_instance', server: parsed.server, instance: parsed.instance };
  }
  if (name === 'set_instance_profiles') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    if (!isStringArray(parsed.profiles) || parsed.profiles.length === 0 || !parsed.profiles.every((p) => p.length > 0)) return null;
    return { tool: 'set_instance_profiles', server: parsed.server, instance: parsed.instance, profiles: parsed.profiles };
  }
  if (name === 'update_instance_config') {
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
    return { tool: 'update_instance_config', server: parsed.server, instance: parsed.instance, spec: cleanSpec };
  }
  if (name === 'create_network') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!NETWORK_TYPES.includes(spec.type)) return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('values' in spec && (typeof spec.values !== 'object' || spec.values === null || Array.isArray(spec.values))) return null;
    if ('perMember' in spec && !isPerMemberMap(spec.perMember)) return null;
    return { tool: 'create_network', server: parsed.server, spec: { type: spec.type, name: spec.name, description: spec.description || '', values: spec.values || {}, perMember: spec.perMember || {} } };
  }
  if (name === 'create_storage_pool') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!POOL_DRIVERS.includes(spec.driver)) return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('values' in spec && (typeof spec.values !== 'object' || spec.values === null || Array.isArray(spec.values))) return null;
    if ('perMember' in spec && !isPerMemberMap(spec.perMember)) return null;
    return { tool: 'create_storage_pool', server: parsed.server, spec: { driver: spec.driver, name: spec.name, description: spec.description || '', values: spec.values || {}, perMember: spec.perMember || {} } };
  }
  if (name === 'move_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.target)) return null;
    if ('live' in parsed && typeof parsed.live !== 'boolean') return null;
    return { tool: 'move_instance', server: parsed.server, instance: parsed.instance, target: parsed.target, live: parsed.live === true };
  }
  if (name === 'evacuate_member' || name === 'restore_member') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.member)) return null;
    return { tool: name, server: parsed.server, member: parsed.member };
  }
  if (name === 'create_profile') {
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
