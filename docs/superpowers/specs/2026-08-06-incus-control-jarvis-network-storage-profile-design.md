# Incus Control — Jarvis Network/Storage/Profile Management — Design

## Context

Jarvis's action surface currently covers instance/snapshot lifecycle and read visibility into images/cluster members. This spec expands into networks, storage pools, and profiles — read tools for visibility, write tools for the two most common configuration actions: attaching profiles to an existing instance, and creating new networks/storage pools/profiles. This is the largest single Jarvis-Actions addition yet, since network/storage-pool creation goes through a driver/type-specific form pipeline with cluster-aware multi-step creation and rollback — meaningfully more complex than any prior write tool.

## Scope decisions (from brainstorming)

- **Three read tools** (`list_networks`, `list_storage_pools`, `list_profiles`), executing immediately, no approval — reusing the EXACT existing composition `GET /api/servers/:serverId/resources` already assembles (`lib/health.js`'s `normalizeNetwork`/`normalizePool`/`normalizeProfile`, `routes/health.js`'s `assemblePools` helper for pool space).
- **Four write tools**, all requiring approval via the existing ticket flow:
  - `set_instance_profiles` — attach/replace an instance's profile list. The single most immediately useful tool here (e.g. "give this container more CPU by attaching the high-cpu profile").
  - `create_network`, `create_storage_pool`, `create_profile` — each reuses the EXACT existing validate→build→create composition already in `routes/resourceMgmt.js`, so Jarvis can't propose anything the direct UI wouldn't also accept.
- **Scoped to the single-server case only** — no per-member cluster customization (the `perMember` override array in the direct UI stays direct-UI-only; Jarvis always calls the existing cluster-plan builders with an empty `perMember`, which already collapses to a single non-clustered creation step — this is not a new code path, it's the SAME builders' own existing single-server behavior).
- **Format-level validation happens BEFORE ticket issuance** (rejected as a tool-error round-trip, matching how `create_instance`'s `isValidInstanceName` check and `create_snapshot`'s `isValidSnapshotName` check already work) — schema/regex-based checks that don't require a live lookup. **Existence-based failures are deferred to approval time** via Incus's own real error (matching every other write tool's established convention) — e.g. Jarvis is not required to confirm a referenced storage pool actually exists before proposing a profile that references it.
- **Explicitly out of scope**: update/delete on networks, storage pools, or profiles (mirrors how `create_instance` shipped without `update_instance` — editing/removing infrastructure is a much higher-consequence, lower-frequency action); direct device attachment to an instance outside the profile mechanism (`set_instance_profiles` only changes WHICH profiles are attached, never edits a profile's own devices).

## Architecture

### Read tools

**Directive shapes**:
```json
{"type": "read", "tool": "list_networks", "server": "tardis-lab"}
{"type": "read", "tool": "list_storage_pools", "server": "tardis-lab"}
{"type": "read", "tool": "list_profiles", "server": "tardis-lab"}
```

**`lib/assistantDirective.js`'s `validate()`** gains three new branches, each requiring only non-empty `server` — identical shape to `list_instances`/`list_images`.

**`routes/assistant.js`'s `executeReadTool`** gains three new branches:
- `list_networks`: `client.listNetworks()` → map through `normalizeNetwork`.
- `list_storage_pools`: reuses `routes/health.js`'s `assemblePools(client)` helper (moved to a shared location — see File Structure below) → each entry's `used`/`total` reformatted via the existing `formatBytes`.
- `list_profiles`: `client.listProfiles()` → map through `normalizeProfile`.

### Write tool: `set_instance_profiles`

**Directive shape**:
```json
{"type": "write", "tool": "set_instance_profiles", "server": "tardis-lab", "instance": "myapp", "profiles": ["default", "high-cpu"]}
```
`profiles` validated the same way `PUT .../instances/:name/profiles` already validates it: a non-empty array of non-empty strings. Invalid shape → tool-error round-trip before ticket issuance (no existence check on whether each profile actually exists — deferred to Incus's real error at approval time, same convention as everything else).

**Approve dispatch**: `client.patchInstance(data.instance, { profiles: data.profiles })`, `200` (no resource created).

### Write tools: `create_network` / `create_storage_pool`

**Directive shapes**:
```json
{"type": "write", "tool": "create_network", "server": "tardis-lab", "spec": {"type": "bridge", "name": "br-jarvis", "description": "", "values": {}}}
{"type": "write", "tool": "create_storage_pool", "server": "tardis-lab", "spec": {"driver": "dir", "name": "pool-jarvis", "description": "", "values": {}}}
```
`spec.type`/`spec.driver` must be one of the existing `NETWORK_TYPES`/`POOL_DRIVERS` constants (`lib/networkForm.js`/`lib/storagePoolForm.js`) — an unknown value is a tool error before ticket issuance, matching `validateNetworkForm`/`validatePoolForm`'s own "unknown type/driver" rejection. `spec.values` is passed through to the SAME `validateNetworkForm(type, {name, ...values})`/`validatePoolForm(driver, {name, ...values})` the direct route already calls — a validation failure produces a tool-error round-trip with the joined error messages, identical wording to what the direct UI would show.

**New shared functions, extracted from the direct route's existing inline logic** (so both the direct UI and Jarvis's approve dispatch call the exact same code — same "same code path" property `deleteInstanceWithStop` established):
- `lib/createNetworkAction.js`'s `createNetworkWithRollback(client, type, name, sharedValues)`: calls `buildNetworkCluster(type, name, sharedValues, [])` (empty `perMember` — this ALREADY collapses to the single-step non-clustered case, no new logic), loops the returned plan calling `client.createNetwork(step.body, step.target)`, and on any failure calls `client.deleteNetwork(name).catch(() => {})` before re-throwing — extracted verbatim from `routes/resourceMgmt.js`'s current inline `POST /api/servers/:serverId/networks` body.
- `lib/createStoragePoolAction.js`'s `createStoragePoolWithRollback(client, driver, name, sharedValues)`: same extraction for `buildClusterCreate`/`createStoragePool`/`deleteStoragePool`, from the current inline `POST /api/servers/:serverId/storage-pools` body.
- `routes/resourceMgmt.js`'s two `POST` routes are updated to call these extracted functions instead of their inline logic — zero behavior change, verified by the routes' own existing tests continuing to pass unmodified.

**Approve dispatch**: `await createNetworkWithRollback(client, data.spec.type, data.spec.name, {description: data.spec.description, ...data.spec.values})` / the storage-pool equivalent, `200`.

### Write tool: `create_profile`

**Directive shape**:
```json
{"type": "write", "tool": "create_profile", "server": "tardis-lab", "spec": {"name": "high-cpu", "description": "", "cpu": "4", "memory": "", "config": {}, "devices": []}}
```
Validated at proposal time via the SAME `validateProfile({name, devices})` (device shape/name checks) and `validateConfigEdit({description, cpu, memory, config})` (throws on bad cpu/memory format — caught and converted to a tool-error round-trip, same as the other two failure modes) the direct route already uses.

**Approve dispatch**: `client.createProfile({name: data.spec.name, description: intent.description ?? '', config: mergeConfig({}, intent), devices: buildDevices(data.spec.devices)})` — `intent` computed the same way at approval time as at proposal time (re-running `validateConfigEdit` is cheap and keeps the ticket payload as the original untransformed spec, matching how `create_snapshot`'s ticket stores the resolved name rather than re-deriving it — a minor difference in convention that's fine since `validateConfigEdit` is a pure, deterministic function of the same inputs). `201` — this DOES create a resource, matching `create_instance`/`create_snapshot`'s convention (network/storage-pool/profile creation all use `201` for the same reason; only `set_instance_profiles`, which mutates an existing resource, uses `200`).

## UI

No new UI work — the existing generic action-card rendering already renders whatever `pendingAction.description` string the server sends.

## Descriptions (server-generated, never LLM prose)

- `set_instance_profiles`: `Set profiles for "myapp" to [default, high-cpu] on tardis-lab`
- `create_network`: `Create bridge network "br-jarvis" on tardis-lab`
- `create_storage_pool`: `Create dir storage pool "pool-jarvis" on tardis-lab`
- `create_profile`: `Create profile "high-cpu" on tardis-lab`

## System prompt

`JARVIS_ACTION_INSTRUCTIONS` gains seven new directive descriptions (three reads, four writes), same style as the existing eleven. The `create_network`/`create_storage_pool` descriptions explicitly list the valid `type`/`driver` values (from `NETWORK_TYPES`/`POOL_DRIVERS`) so Jarvis never invents one, and note that `values` fields are driver/type-specific (Jarvis should only fill in fields the human specified or that are obviously implied, never placeholder values — same "never invent" instruction already used for `create_instance`'s `profiles`/`cpu`/`memory`).

## Error handling

- Unknown server → same tool-error-and-continue pattern already used for every other directive.
- Format-level validation failures (bad `type`/`driver`, `validateNetworkForm`/`validatePoolForm`/`validateProfile`/`validateConfigEdit` rejections, empty/invalid `profiles` array) → tool-error round-trip before ticket issuance, joined error text mirrors the direct route's own `400` response body.
- Existence-based failures (referenced profile/pool doesn't actually exist, name collision) → surfaces at approval time through Incus's own real error, same as every other write tool.
- Expired/already-consumed ticket → unchanged, same shared handling.

## Testing

- `lib/assistantDirective.js`: unit tests for all seven new shapes.
- `lib/createNetworkAction.js` / `lib/createStoragePoolAction.js`: unit tests for the extracted rollback-on-failure behavior (mirroring `lib/deleteInstance.js`'s test style), plus confirming `routes/resourceMgmt.js`'s EXISTING direct-route tests for these two POST routes still pass unmodified after the extraction (pure-regression proof).
- `routes/assistant.js` chat-route tests: one test per read tool confirming byte fields are human-readable; one test per write tool confirming a validation failure produces a tool-error round-trip BEFORE any client mutation call, and a valid directive produces a `pendingAction` with the correct description and does not execute before approval.
- `POST /api/assistant/actions/:id/approve` tests: one per write kind, confirming the exact underlying client calls (including the rollback path for `create_network`/`create_storage_pool` on a simulated failure) and the correct status code (`200` for `set_instance_profiles`, `201` for the three creates).
