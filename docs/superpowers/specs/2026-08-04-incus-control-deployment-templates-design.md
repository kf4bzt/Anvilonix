# Incus Control — Deployment Templates — Design

## Context

Milestone 4 (Operations) has two sub-projects left: deployment templates and automation run history. Update Awareness (the third) shipped across 3 phases (`:v58`-`:v60`). This spec covers **deployment templates**, chosen as the next one to build.

Today, launching a common workload type means re-filling the entire New Instance form every time — image, type, CPU/memory/disk, profiles, network, ports. There's no existing "template" or "preset" concept in the codebase (`RESOURCE_TEMPLATES` in `public/app.js` is an unrelated set of blank defaults used by the storage/network/profile editors).

## Goal

Let a user save the current New Instance form as a named, reusable template, and load one back into the form on a later launch — cutting repetitive form-filling for workload types the user creates often (e.g. "standard web container", "test VM").

## Scope decisions (from brainstorming)

- **What a template captures:** everything in the create form — image source, type (container/VM), CPU/memory/disk, storage pool, profiles, network, ports, and the "start after creation" checkbox. Only the instance **name** stays per-launch (never templated — names must be unique per launch).
- **Scope:** templates are **global**, shared across all configured servers — not per-server. This means a template's saved profile/network names might not exist on every server (profiles and networks are server-specific resources); applying a template is **best-effort** for exactly those two fields (see below), everything else applies unconditionally.
- **Apply flow:** a "Load from template" dropdown on the existing New Instance dialog pre-fills the form. The user still reviews and clicks Launch — no one-click bypass of the review step.
- **Who can manage templates:** **operator** role — the same role already required to create instances (`routes/instances.js`'s `const operator = requireRole('operator')`). Templates are reusable form presets, not infrastructure configuration, so they sit at the same risk level as the action they assist. The existing `#new-instance` button is already gated `.op-only` in the UI, so template management naturally lives behind the same gate.

## Architecture

**Data model:** new `lib/templateStore.js` + `data/templates.json`, a flat list mirroring `lib/serverStore.js`'s exact CRUD pattern (`list/get/add/update/remove`, atomic tmp-file + rename writes, `randomUUID()` ids). Each entry:

```json
{
  "id": "uuid",
  "name": "user-given name",
  "createdBy": "username",
  "createdAt": "iso-timestamp",
  "spec": {
    "type": "container | virtual-machine",
    "protocol": "oci (optional, omitted for simplestreams)",
    "image": "alias or OCI image ref",
    "imageServer": "registry/image-server URL",
    "imageFingerprint": "optional, set only if saved from a local-image launch",
    "cpu": "string",
    "memory": "string",
    "disk": "string",
    "pool": "string",
    "profiles": ["string", "..."],
    "network": "string",
    "ports": [{ "...": "OCI port mapping shape, same as today's create form" }],
    "start": true
  }
}
```

The `spec` shape is intentionally identical to what the New Instance form's submit handler already builds (`public/app.js`'s `#create-form` submit listener) — no new normalization or validation logic for the template's own contents. A saved template is just "the form state, named and persisted."

**Where it lives in the UI:** no new nav item, no new center — scoped entirely to the New Instance dialog, where it's used:
- A **"Load from template"** dropdown at the top of the dialog (populated from `GET /api/templates`, fetched when the dialog opens). Selecting one pre-fills every field it has a value for; the **name field stays untouched** (still auto-suggested/blank as today).
- A **"Save as template"** button alongside the existing Cancel/Launch buttons, which reads the currently-filled form (the same values the submit handler already reads) and prompts for a template name, then `POST /api/templates`.
- A **"Manage templates"** link opening a lightweight list dialog (mirroring the existing Resources dialog's list+Edit+Delete pattern) for renaming/deleting saved templates — no need to re-fill a whole form to rename one.

**Best-effort profile/network application:** on template load, the dialog already has the currently-selected server's live profile list (checkboxes) and network list (dropdown) loaded. When pre-filling from a template:
- For each profile name in the template's `profiles` array, check it **only if** that profile name exists in the currently-loaded profile checkbox list for this server. Profile names not present are silently left unchecked (not an error, not a warning dialog — the rest of the template still applies).
- For the `network` field, set the dropdown **only if** that network name exists in the currently-loaded network options for this server. If not present, leave the network field at its default (blank/unset).

No other field needs existence-checking: image/CPU/memory/disk/pool/ports are free-text inputs in the current form and are set as plain values regardless of server — if a value turns out to be invalid for this server (e.g. a local-image fingerprint that doesn't exist here), the create request fails the exact same way it would if the user had typed that same invalid value by hand today. No new validation path is needed for those fields.

**Routes:** `GET/POST/PUT/DELETE /api/templates`, all gated `operator` role (matching `routes/instances.js`'s existing role for creating instances). No per-server scoping in the route (`serverId` is not part of the path) — this is a global resource list, consistent with the "global, shared across all servers" scope decision.

## Error handling

- `GET /api/templates` failing (e.g. corrupt `templates.json`) should degrade the same way other list-fetch failures in this app do — the "Load from template" dropdown shows empty/unavailable rather than blocking the rest of the New Instance dialog from working.
- Deleting a template that's already gone (double-click, stale UI) returns the same `404`-tolerant shape `serverStore`'s `remove()` already establishes (`false` if not found, not a thrown error).
- No cross-server validation beyond the profile/network best-effort described above — this is deliberately simple, matching the scope decision that templates are convenience presets, not a source of truth requiring strict consistency.

## Testing

Consistent with the rest of the codebase:
- Pure/store-level tests for `lib/templateStore.js` mirroring `test/` coverage style for `serverStore`-shaped stores (create temp dir, exercise list/get/add/update/remove, confirm atomic-write behavior via the existing pattern).
- API tests with a fake server store, covering operator-role gating and CRUD behavior (mirroring `test/instances-api.test.js`'s `makeApp`/`loggedInAgent` style).
- String-assertion UI tests for the New Instance dialog's new dropdown/buttons and the best-effort profile/network pre-fill logic, mirroring `test/updates-ui.test.js`'s style.
