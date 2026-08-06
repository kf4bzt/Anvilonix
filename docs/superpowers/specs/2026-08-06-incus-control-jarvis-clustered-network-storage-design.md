# Incus Control — Cluster-Aware `create_network` / `create_storage_pool` for Jarvis — Design

## Context

Live verification of the just-shipped `create_network`/`create_storage_pool` write tools (`:v88`) found both fail on a real multi-node Incus cluster with `"not pending on any node (use --target <node> first)"`. Root cause: Incus's clustered deployments require a two-phase creation flow (a "pending" registration per cluster member, then a final call to activate) for BOTH resource types, regardless of whether the driver/type has per-member configuration fields — even `bridge`/`ovn`/`ceph`, which have none, still need the pending step. The direct UI already handles this correctly (`public/app.js` auto-detects clustering and builds a `perMember` array before calling the existing `POST .../networks`/`POST .../storage-pools` routes); Jarvis's write tools never got that auto-detection, so they always send the single non-clustered shape. Confirmed via live testing that the direct UI's own "no perMember rows" request hits the identical Incus error — this is a missing capability, not a Jarvis-introduced regression.

## Scope decisions (from brainstorming)

- **Fix covers both cases**: types/drivers with no per-member fields (`bridge`, `ovn`, `ceph`) work fully automatically — Jarvis needs to supply nothing extra. Types/drivers that genuinely need real per-node values (`dir`, `btrfs`, `zfs`, `lvm` storage; `macvlan`, `physical` networks) become usable too, via a new optional `spec.perMember` directive field Jarvis fills in only when it has (or the human has given it) real per-node values.
- **Auto-detection happens server-side, at proposal time** (before ticket issuance), not client-side — Jarvis has no UI to pre-populate a member list the way the direct UI's dialog does. This is the FIRST time proposal-time write-directive validation makes a real Incus call (`client.getCluster()`/`client.listClusterMembers()`) rather than being purely local/pure-function — a deliberate, called-out exception, justified because there's no other way to know the real cluster member list.
- **The fully-resolved `perMember` array is stored in the ticket at proposal time**, not re-derived at approval time — matching how `create_snapshot` already resolves its final name once, at proposal time, rather than re-deriving it later.
- **Non-clustered servers are completely unaffected** — `perMember` stays `[]`, the exact same single-step path that already works and is already tested.
- **The two extracted shared functions (`createNetworkWithRollback`/`createStoragePoolWithRollback`) gain a fourth parameter**, `perMember = []`, passed straight through to the existing `buildNetworkCluster`/`buildClusterCreate` (their own already-tested clustered-vs-not branching — no new Incus-facing logic). The direct UI's routes in `routes/resourceMgmt.js` get simplified to always call the shared function, collapsing their duplicated inline clustered-branch code.

## Architecture

**Directive shape addition** — `spec.perMember`, optional, a plain object mapping member name to that member's field values:
```json
{"type": "write", "tool": "create_storage_pool", "server": "tardis-lab", "spec": {"driver": "btrfs", "name": "pool-jarvis", "description": "", "values": {}, "perMember": {"node1": {"source": "/dev/sdb"}, "node2": {"source": "/dev/sdc"}}}}
```
Omitted entirely (defaults to `{}`) for the common case. `lib/assistantDirective.js`'s `validate()` gains a shape check: if present, `spec.perMember` must be a plain object whose values are themselves plain objects (each member's field-value map) — malformed shapes are rejected the same way `spec.values` already is.

**`lib/createNetworkAction.js`'s `createNetworkWithRollback`** signature becomes `createNetworkWithRollback(client, type, name, sharedValues, perMember = [])`, passing `perMember` straight to the existing `buildNetworkCluster(type, name, sharedValues, perMember)` instead of hardcoding `[]`. Same change to `lib/createStoragePoolAction.js`'s `createStoragePoolWithRollback`. No other behavior changes — when called with the default `[]`, output is byte-identical to today.

**`routes/resourceMgmt.js`'s two `POST` routes** (`.../networks`, `.../storage-pools`) drop their duplicated inline `if (perMember.length) { ...loop with rollback... } else { call shared function }` branching, replaced with a single unconditional call: `await createNetworkWithRollback(c, type, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);` (same for the pool route). The shared function's own `buildNetworkCluster`/`buildClusterCreate` call already branches correctly on whether `perMember` is empty — the routes no longer need to duplicate that decision.

**`routes/assistant.js`'s write-directive handler**, in both the `create_network` and `create_storage_pool` branches, gains a resolution step BEFORE calling `validateNetworkForm`/`validatePoolForm`:
```javascript
const client = await clientFactory(server);
const cluster = await client.getCluster().catch(() => ({ enabled: false }));
let perMember = [];
if (cluster && cluster.enabled) {
  const raw = await client.listClusterMembers().catch(() => []);
  const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
  perMember = memberNames.map((name) => ({ target: name, values: (directive.spec.perMember && directive.spec.perMember[name]) || {} }));
}
```
`validateNetworkForm(directive.spec.type, {name: directive.spec.name, ...directive.spec.values}, perMember)` is then called with this real, resolved `perMember` — the SAME function already in use, now correctly enforcing "field required on every member" for drivers/types that declare per-member fields, because it has a real member list to check against. On failure, the existing tool-error-round-trip pattern applies unchanged (the error text, e.g. `"Source (device/subvol) is required on every member"`, is genuinely actionable — Jarvis can relay it and ask the human). On success, the resolved `perMember` array (not the raw `directive.spec.perMember` map) is stored in the ticket alongside `spec`.

**Approve dispatch** for both `create_network`/`create_storage_pool` passes the ticket's stored `perMember` as the fourth argument: `createNetworkWithRollback(client, data.spec.type, data.spec.name, {description: data.spec.description, ...data.spec.values}, data.perMember)`.

**System prompt**: the existing `create_network`/`create_storage_pool` descriptions in `JARVIS_ACTION_INSTRUCTIONS` gain a clause explaining `spec.perMember` is optional, only needed for drivers/types with per-member fields, and that Jarvis should ask the human for real per-node values rather than inventing them — same "never invent a placeholder" instruction already used elsewhere.

## UI

No new UI work — `routes/resourceMgmt.js`'s simplification is a pure refactor with no behavior change (verified by its own existing tests passing unmodified), and Jarvis's action cards render generically as always.

## Error handling

- `client.getCluster()`/`listClusterMembers()` failing at proposal time → caught, treated as non-clustered (`perMember: []`). If the server actually IS clustered, this degrades to the OLD single-step call, which Incus will reject with the same `"not pending on any node"` error as before the fix — a safe failure mode (no partial state created), just a less specific error message in that narrow transient-failure window.
- Incomplete/malformed `spec.perMember` shape → rejected at directive-validation time (before any Incus call), same as malformed `spec.values` already is.
- A driver/type requiring per-member fields where Jarvis didn't supply real values for one or more members → `validateNetworkForm`/`validatePoolForm`'s existing "required on every member" check catches it, tool-error round-trip.
- Mid-creation failure on a clustered plan (one member's pending step succeeds, a later one fails) → unchanged existing rollback behavior (`deleteNetwork`/`deleteStoragePool` best-effort cleanup), already covered by the existing rollback tests.

## Testing

- `lib/createNetworkAction.js`/`lib/createStoragePoolAction.js`: new unit tests confirming the fourth `perMember` parameter is passed through to `buildNetworkCluster`/`buildClusterCreate` correctly — a non-empty `perMember` produces the expected multi-step per-member-then-final call sequence (mirroring the existing direct-route cluster tests' assertions).
- `routes/resourceMgmt.js`'s existing tests (`test/network-api.test.js`, `test/storage-pool-api.test.js`) must pass completely unmodified — proof the route simplification is a pure refactor.
- `lib/assistantDirective.js`: unit tests for the new `spec.perMember` shape validation — valid map, malformed (non-object, non-object member value).
- `routes/assistant.js` chat-route tests: a `create_network`/`create_storage_pool` proposal against an injected fake clustered client (`getCluster` returns `{enabled:true}`, `listClusterMembers` returns real member names) resolves `perMember` correctly before ticket issuance; a proposal against a non-clustered fake client (`{enabled:false}`) still produces `perMember: []` (regression check — the fix must not change the already-working single-server path); a driver/type needing per-member fields with an incomplete `spec.perMember` produces a tool-error round-trip with the "required on every member" message BEFORE any client mutation call.
- `POST /api/assistant/actions/:id/approve` tests: a ticket with a real resolved `perMember` dispatches to `createNetworkWithRollback`/`createStoragePoolWithRollback` with that exact array, producing the expected multi-step `client.createNetwork`/`client.createStoragePool` call sequence (per-member then final) against a fake clustered client.
