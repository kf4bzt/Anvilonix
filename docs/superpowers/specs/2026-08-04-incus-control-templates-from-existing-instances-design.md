# Incus Control — Deployment Templates: Save From an Existing Instance — Design

## Context

Deployment Templates (shipped on `:v61`) currently only let you save a template from the New Instance form *before* launching — there's no way to capture a template from a container/VM/OCI instance that's already running. This extends that feature to cover the existing-instance case, for all three workload kinds (container, VM, OCI).

## Feasibility (verified live against this cluster's real instances)

- **`volatile.base_image`** (the local image fingerprint) is present in `config` on every instance regardless of source — container, VM, or OCI-derived. This lets a derived template reuse the exact `imageFingerprint` launch path templates already support (Incus always caches to a local fingerprinted image before creating an instance from it, even for remote-alias or OCI launches).
- **`lib/instanceView.js`'s existing `instancePorts(inst)`** already extracts proxy-device port forwards into `{key, host, container, protocol}` — the exact shape (minus `key`) templates already use for `ports`. Confirmed live: `uptimekuma-lab` (an OCI instance) has a real `port-tcp-3001` proxy device that maps cleanly.
- The instance data already loaded in the dashboard UI (`projectInstance`'s trimmed tile view model) does **not** carry `limits.cpu`/`limits.memory`, `profiles`, or device/network info — deriving a full template spec needs a small new server-side piece that reads the raw instance, not just client-side JS over already-fetched data.

## Scope decisions (from brainstorming)

- **UI entry point:** a "Save as template" button in the instance drawer, alongside the existing per-instance actions (Start/Stop, Console, Snapshots).
- **Ports are captured**, reusing `instancePorts()` as-is — relevant for OCI-style single-app instances.
- **Network is best-effort:** only set `network` in the derived spec if the instance has an explicit managed nic device; otherwise leave it blank and let the carried-over `profiles` list handle connectivity (same best-effort philosophy already established for template *application* in the original design).
- **No pool field** — consistent with the original Deployment Templates scope: the create form never collected a storage pool, so derivation doesn't invent one either.

## Architecture

**New pure function**, `lib/instanceToTemplateSpec.js` (mirrors this project's established pure-function-per-concern style, e.g. `lib/imageFreshness.js`, `lib/guestUpdateProbe.js`): `instanceToTemplateSpec(inst) -> spec`, taking a raw Incus instance object (the shape `client.getInstance(name)` returns) and producing:

```json
{
  "imageFingerprint": "config['volatile.base_image']",
  "type": "inst.type",
  "cpu": "config['limits.cpu'] or omitted",
  "memory": "config['limits.memory'] or omitted",
  "profiles": "inst.profiles (array, as-is)",
  "network": "best-effort: the network name of the first expanded nic device that has one, else omitted",
  "ports": "instancePorts(inst), mapped to {host, container, protocol} (drop the 'key' field instancePorts also returns, since templates don't use it)",
  "start": true
}
```

No I/O in this function — same discipline as every other pure lib file in this project.

**New route:** `GET /api/servers/:serverId/instances/:name/template-spec` in `routes/instances.js`, alongside the existing per-instance action routes — `operator` role (matching every other instance action). `GET`, not `POST`, because this is a read-only derivation with no state change. Handler: fetch `client.getInstance(name)`, call `instanceToTemplateSpec`, return the spec as JSON.

**UI:** a `#drawer-save-template` button in the instance drawer. Its click handler fetches the derived spec from the new route, then reuses the *exact same* prompt-for-name → `POST /api/templates` flow already built for "Save as template" from the New Instance form (Task 4 of the original Deployment Templates plan) — no new save logic, just a different spec source feeding the same save path.

## Error handling

- If `client.getInstance(name)` fails (instance deleted between drawer-open and button-click, unreachable server), the route surfaces the error the same way every other instance-scoped route already does — no new error-handling pattern needed.
- An instance with no `volatile.base_image` (should not happen in practice, but defensively): `instanceToTemplateSpec` simply omits `imageFingerprint` from the returned spec rather than throwing — the resulting template would need its image field filled in manually on load, degrading gracefully rather than blocking the save.

## Testing

- Pure-function tests for `instanceToTemplateSpec` (table-driven, mirroring `lib/imageFreshness.js`'s test style) — container/VM/OCI-shaped fixtures, including one with a port-forward device and one with no managed nic device (confirming `network` is correctly omitted).
- API test for the new route (operator role, viewer-403), mirroring `test/instances-api.test.js`'s existing style.
- UI string-assertion tests for the new drawer button, mirroring `test/deployment-templates-ui.test.js`'s style.
