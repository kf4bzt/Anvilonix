// Canonical, provider-agnostic tool definitions for Jarvis's native
// tool-calling. Each entry's `description` carries the per-tool behavioral
// guidance that used to live in routes/assistant.js's JARVIS_ACTION_INSTRUCTIONS
// prose block (cloud-init timing caveats, "never invent a placeholder",
// irreversibility notes, etc.) — a provider's native tool-calling API surfaces
// this text to the model alongside the tool's shape, so it travels with the
// tool instead of a separate giant prompt string.
//
// `parameters` is a JSON-Schema object. Deliberately avoids `oneOf`/`$ref` so
// the same schema is safe to hand to all three provider APIs (Gemini's
// accepted dialect is narrower than plain JSON-Schema) — constraints that
// don't fit a flat object shape (e.g. create_instance needing "image OR
// imageFingerprint") are enforced by validateToolCall() in
// assistantDirective.js instead, exactly as before this migration.
import { WRITE_TOOLS } from './assistantDirective.js';
import { NETWORK_TYPES } from './networkForm.js';
import { POOL_DRIVERS } from './storagePoolForm.js';
import { DEVICE_TYPES } from './profileForm.js';

const serverProp = { type: 'string', description: 'Exact server name from the fleet snapshot.' };
const instanceProp = { type: 'string', description: 'Exact instance name.' };

function readTool(name, description, extraProps = {}, extraRequired = []) {
  return {
    name,
    kind: 'read',
    description,
    parameters: {
      type: 'object',
      properties: { server: serverProp, ...extraProps },
      required: ['server', ...extraRequired],
    },
  };
}

const CLOUD_INIT_PROPS = {
  cloudInitUserData: { type: 'string', description: 'Raw cloud-init user-data YAML (#cloud-config format — packages, users, ssh_authorized_keys, runcmd, etc.), written directly from what the human described. Never invent boilerplate they did not ask for.' },
  cloudInitVendorData: { type: 'string', description: 'Raw cloud-init vendor-data YAML.' },
  cloudInitNetworkConfig: { type: 'string', description: 'Raw cloud-init network-config YAML.' },
};

export const TOOL_DEFS = [
  readTool('list_instances', 'List all instances on a server, including cpuLimit/memoryLimit ("" if unset) and attached profile names, so you can give specific configuration guidance instead of vague advice.'),
  readTool('get_instance', 'Get one instance\'s detail on a server, including cpuLimit/memoryLimit and attached profile names.', { instance: instanceProp }, ['instance']),
  readTool('list_snapshots', 'List an instance\'s existing snapshots.', { instance: instanceProp }, ['instance']),
  readTool('list_images', 'List images already cached/uploaded on a server.'),
  readTool('search_remote_images', 'Search the remote image catalog. "query" is required — never omit it or invent a placeholder; use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available").', { query: { type: 'string', description: 'Search keyword, e.g. an OS name or release.' } }, ['query']),
  readTool('list_cluster_members', 'List a server\'s cluster membership, including each member\'s status, memory, storage, CPU vendor/model, thread count, and Incus version. Always call this when asked about cluster membership, placement, or which member can run a workload — a server\'s NAME is just a label, never proof of its clustering state or of a member\'s hardware. Use the CPU model when recommending a member for a virtual machine, because a VM uses that member\'s physical CPU. Returns {enabled:false} if the server genuinely is not part of a cluster, which is normal, not an error — but that must come from calling this tool, never assumed from the name.'),
  readTool('list_networks', 'List a server\'s networks.'),
  readTool('list_storage_pools', 'List a server\'s storage pools.'),
  readTool('list_profiles', 'List a server\'s profiles.'),
  readTool('get_confidence', 'See a server\'s operational confidence scores and per-workload factor breakdowns (what\'s driving each workload\'s score, e.g. missing backups, host issues).'),
  readTool('list_alerts', 'See full detail (rule, subject, message, first/last seen) of a server\'s currently active alerts — the fleet snapshot already gives a one-line "[severity] title" per active alert on every turn, so call this when you need more than that, e.g. the human asks "what\'s actually firing" or which specific resource an alert is about.'),
  readTool('get_updates', 'See a server\'s update status — its own Incus daemon version/mismatch flags, per-instance image build freshness, and per-instance pending guest OS package updates.'),
  readTool('get_backups', 'See an instance\'s existing backups and its backup schedule.', { instance: instanceProp }, ['instance']),

  {
    name: 'create_backup',
    kind: 'write',
    description: 'Propose an Anvilonix backup of a virtual machine or container, using its existing backup storage configuration. This is an exported backup, not a snapshot. Approval starts a background run; it does not prove completion. Use get_backups to check lastRun afterward. Off-site copy occurs only if configured in Anvilonix. If the integration is unavailable, explain the error; never substitute a snapshot for a requested backup.',
    parameters: { type: 'object', properties: { server: serverProp, instance: instanceProp }, required: ['server', 'instance'] },
  },
  {
    name: 'create_instance',
    kind: 'write',
    description: 'Propose creating an instance. "profiles" must be REAL profile names you already know exist (e.g. from a prior list_profiles read) — never invent or copy a placeholder name. Either "image" or "imageFingerprint" is required. The cloud-init fields are raw YAML written from what the human described, never invented boilerplate — setting them here at CREATE time is exactly when cloud-init actually runs (its very first boot), unlike update_instance_config on an existing instance. "target" only makes sense on a CLUSTERED server — it names an exact cluster member (from a prior list_cluster_members read); omit it entirely to let Incus auto-place, and never invent a member name. Omit any optional field entirely rather than filling it with a placeholder value when you don\'t have a real one.',
    parameters: {
      type: 'object',
      properties: {
        server: serverProp,
        spec: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            type: { type: 'string', enum: ['container', 'virtual-machine'] },
            image: { type: 'string', description: 'A remote catalog alias, e.g. "ubuntu/noble/cloud" or "debian/12". Use the exact alias returned by search_remote_images. Do not include the CLI remote prefix "images:".' },
            imageFingerprint: { type: 'string', description: 'A local image fingerprint.' },
            profiles: { type: 'array', items: { type: 'string' } },
            cpu: { type: 'string', description: 'A whole core count or Incus CPU set, e.g. "2" or "0-3".' },
            memory: { type: 'string', description: 'A size like "512MiB" or "2GiB".' },
            pool: { type: 'string', description: 'Exact storage pool name requested by the user, e.g. unraid-test. Use this field rather than constructing a root device.' },
            disk: { type: 'string', description: 'Root disk size, e.g. 30GiB. Use with pool; do not omit a user-requested disk size.' },
            network: { type: 'string', description: 'Exact network or bridge name, e.g. br0. Look it up with list_networks. A DHCP reservation is configured outside this tool.' },
            target: { type: 'string', description: 'Exact cluster member name to place the instance on.' },
            ...CLOUD_INIT_PROPS,
            devices: {
              type: 'array',
              description: 'Each entry: {name, type: "nic"|"disk"|"gpu"|"proxy", values: {<type-specific fields>}}. Create-time only — there is no way to update an instance\'s devices after creation via this tool.',
              items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string', enum: DEVICE_TYPES }, values: { type: 'object' } } },
            },
          },
          required: ['name', 'type'],
        },
      },
      required: ['server', 'spec'],
    },
  },
  {
    name: 'create_snapshot',
    kind: 'write',
    description: 'Propose snapshotting an existing instance. "spec"/"spec.name" may be omitted entirely and a timestamped name will be generated automatically — only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade"). Snapshots are always stateless, there is no "stateful" field.',
    parameters: {
      type: 'object',
      properties: { server: serverProp, instance: instanceProp, spec: { type: 'object', properties: { name: { type: 'string' } } } },
      required: ['server', 'instance'],
    },
  },
  {
    name: 'delete_snapshot',
    kind: 'write',
    description: 'Propose deleting an existing snapshot. This is irreversible.',
    parameters: { type: 'object', properties: { server: serverProp, instance: instanceProp, snapshot: { type: 'string' } }, required: ['server', 'instance', 'snapshot'] },
  },
  {
    name: 'restore_snapshot',
    kind: 'write',
    description: 'Propose restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that.',
    parameters: { type: 'object', properties: { server: serverProp, instance: instanceProp, snapshot: { type: 'string' } }, required: ['server', 'instance', 'snapshot'] },
  },
  {
    name: 'start_instance',
    kind: 'write',
    description: 'Propose starting a stopped instance.',
    parameters: { type: 'object', properties: { server: serverProp, instance: instanceProp }, required: ['server', 'instance'] },
  },
  {
    name: 'stop_instance',
    kind: 'write',
    description: 'Propose gracefully stopping a running instance.',
    parameters: { type: 'object', properties: { server: serverProp, instance: instanceProp }, required: ['server', 'instance'] },
  },
  {
    name: 'restart_instance',
    kind: 'write',
    description: 'Propose restarting an instance.',
    parameters: { type: 'object', properties: { server: serverProp, instance: instanceProp }, required: ['server', 'instance'] },
  },
  {
    name: 'delete_instance',
    kind: 'write',
    description: 'Propose permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running. Only propose it when the human clearly wants full removal, never as a casual suggestion.',
    parameters: { type: 'object', properties: { server: serverProp, instance: instanceProp }, required: ['server', 'instance'] },
  },
  {
    name: 'set_instance_profiles',
    kind: 'write',
    description: 'Propose replacing an instance\'s attached profile list with the given REAL profile names (from a prior list_profiles read — never invent one), in the exact order they should apply.',
    parameters: { type: 'object', properties: { server: serverProp, instance: instanceProp, profiles: { type: 'array', items: { type: 'string' }, minItems: 1 } }, required: ['server', 'instance', 'profiles'] },
  },
  {
    name: 'update_instance_config',
    kind: 'write',
    description: 'Propose changing an instance\'s CPU limit, memory limit, description, and/or cloud-init config. Include ONLY the field(s) you actually want to change — an omitted field is left exactly as it is now, never cleared. "cpu" is a whole core count or Incus CPU set; "memory" is a size like "512MiB" or "2GiB" (or "" to remove an existing limit — only if the human asked to remove it), grounded in a real value observed via get_instance/list_instances or specified by the human, never invented. CRITICAL: cloud-init only ever runs on an instance\'s very first boot, so changing the cloud-init fields on an EXISTING instance has NO EFFECT if it has already started before — say so plainly rather than implying it will apply. This only covers the curated fields, not the advanced low-level config table.',
    parameters: {
      type: 'object',
      properties: {
        server: serverProp,
        instance: instanceProp,
        spec: { type: 'object', properties: { cpu: { type: 'string' }, memory: { type: 'string' }, description: { type: 'string' }, ...CLOUD_INIT_PROPS }, minProperties: 1 },
      },
      required: ['server', 'instance', 'spec'],
    },
  },
  {
    name: 'create_network',
    kind: 'write',
    description: 'Propose creating a network. "values" holds type-specific fields — fill in ONLY fields the human specified or that are clearly implied, never invent a placeholder value for a field you don\'t actually know. On a CLUSTERED server, some types (macvlan, physical) need a real value per cluster member (e.g. a different parent interface on each node) — supply it via "perMember", keyed by the EXACT member name (from a prior list_cluster_members read), e.g. {"node1":{"parent":"eth0"}}; ask the human for real per-node values rather than inventing them, and omit "perMember" entirely for types with no per-member fields (bridge, ovn).',
    parameters: {
      type: 'object',
      properties: {
        server: serverProp,
        spec: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: NETWORK_TYPES },
            name: { type: 'string' },
            description: { type: 'string' },
            values: { type: 'object' },
            perMember: { type: 'object', description: 'Map of exact cluster member name to that member\'s field values.' },
          },
          required: ['type', 'name'],
        },
      },
      required: ['server', 'spec'],
    },
  },
  {
    name: 'create_storage_pool',
    kind: 'write',
    description: '"nfs" is a friendlier alias for "dir" pointed at an NFS export the human has ALREADY mounted on each cluster member — Incus Control never mounts anything itself, so only propose "nfs" when the human has said the mount already exists. "values" holds driver-specific fields — same "never invent a placeholder" rule as create_network. Same "perMember" rule as create_network — dir/nfs/btrfs/zfs/lvm often need a real per-node device path (for nfs, the local path where that member already has the export mounted), ceph does not.',
    parameters: {
      type: 'object',
      properties: {
        server: serverProp,
        spec: {
          type: 'object',
          properties: {
            driver: { type: 'string', enum: POOL_DRIVERS },
            name: { type: 'string' },
            description: { type: 'string' },
            values: { type: 'object' },
            perMember: { type: 'object', description: 'Map of exact cluster member name to that member\'s field values.' },
          },
          required: ['driver', 'name'],
        },
      },
      required: ['server', 'spec'],
    },
  },
  {
    name: 'move_instance',
    kind: 'write',
    description: 'Propose moving one existing instance from the cluster node it is on now onto another node of the SAME fleet server. The human will say this as "migrate", "move", or "relocate" "from <node> to <node>". Those node names are cluster members (listed in the fleet snapshot, and returned by list_cluster_members), never the server argument. "server" is the fleet server that owns both nodes. "target" is the destination node only. Confirm the instance\'s current host before proposing, and say so if it is not on the source node the human named. "live" defaults to false and must stay false unless the human explicitly asks for a live migration. A running instance cannot be moved cold: if it is running and the human did not ask for a live move, do not set live to true yourself; say that it is running and ask whether they want a live migration or a stop first.',
    parameters: {
      type: 'object',
      properties: {
        server: serverProp,
        instance: instanceProp,
        target: { type: 'string', description: 'Exact cluster member name to move the instance onto.' },
        live: { type: 'boolean', description: 'True only when the human explicitly asked for a live migration. Omit otherwise.' },
      },
      required: ['server', 'instance', 'target'],
    },
  },
  {
    name: 'evacuate_member',
    kind: 'write',
    description: 'Propose evacuating a cluster member before maintenance. This moves every workload on that member onto other members. "member" must be an exact name from a prior list_cluster_members read. This is an administrator action. It does not repair a member that is already offline.',
    parameters: {
      type: 'object',
      properties: {
        server: serverProp,
        member: { type: 'string', description: 'Exact cluster member name to evacuate.' },
      },
      required: ['server', 'member'],
    },
  },
  {
    name: 'restore_member',
    kind: 'write',
    description: 'Propose restoring a cluster member so it can accept workloads again after an evacuation. Workloads that already moved are not moved back. "member" must be an exact name from a prior list_cluster_members read. This is an administrator action.',
    parameters: {
      type: 'object',
      properties: {
        server: serverProp,
        member: { type: 'string', description: 'Exact cluster member name to restore.' },
      },
      required: ['server', 'member'],
    },
  },
  {
    name: 'create_profile',
    kind: 'write',
    description: 'Propose creating a profile. Omit "cpu"/"memory"/cloud-init/"config"/"devices" entirely rather than filling them with placeholder values when you don\'t have real ones. A profile carrying a cloud-init config is the natural way to give the SAME cloud-init setup to multiple future containers/VMs — prefer this over repeating the same cloud-init fields on every create_instance when the human describes a reusable setup.',
    parameters: {
      type: 'object',
      properties: {
        server: serverProp,
        spec: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            description: { type: 'string' },
            cpu: { type: 'string' },
            memory: { type: 'string' },
            ...CLOUD_INIT_PROPS,
            config: { type: 'object' },
            devices: {
              type: 'array',
              description: 'Each entry: {name, type: "nic"|"disk"|"gpu"|"proxy", values: {<type-specific fields>}}.',
              items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string', enum: DEVICE_TYPES }, values: { type: 'object' } } },
            },
          },
          required: ['name'],
        },
      },
      required: ['server', 'spec'],
    },
  },
];

TOOL_DEFS.push({
  ...TOOL_DEFS.find(tool => tool.name === 'create_instance'),
  name: 'recreate_instance',
  description: 'Propose permanently deleting an existing instance and ALL its snapshots, then creating a fresh replacement with the SAME name in ONE approval. Use only when the human explicitly requests delete-and-recreate or a destructive rebuild. Read the existing instance first. Provide complete replacement settings; old settings/data are not automatically retained. The replacement is created stopped. Approval includes private account setup. No automatic rollback or backup; do not claim the old data can be recovered. Never substitute create_instance for a requested recreate.',
});

export const TOOL_DEFS_BY_NAME = new Map(TOOL_DEFS.map((t) => [t.name, t]));

export function jsonSchemaForTool(name) {
  const def = TOOL_DEFS_BY_NAME.get(name);
  return def ? def.parameters : undefined;
}

// Guard against the write-tool list here silently drifting from WRITE_TOOLS
// (the admin policy UI's single source of truth) — every write tool defined
// here must have a matching WRITE_TOOLS entry, and vice versa.
const definedWriteNames = new Set(TOOL_DEFS.filter((t) => t.kind === 'write').map((t) => t.name));
const policyWriteNames = new Set(WRITE_TOOLS.map((t) => t.kind));
for (const name of definedWriteNames) {
  if (!policyWriteNames.has(name)) throw new Error(`assistantTools: write tool "${name}" has no matching WRITE_TOOLS entry`);
}
for (const name of policyWriteNames) {
  if (!definedWriteNames.has(name)) throw new Error(`assistantTools: WRITE_TOOLS entry "${name}" has no matching TOOL_DEFS entry`);
}
