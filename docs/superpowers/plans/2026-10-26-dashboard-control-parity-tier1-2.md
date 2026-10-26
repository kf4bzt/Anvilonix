# Dashboard: Control parity, Tier 1 and Tier 2 — plan, 2026-10-26

Source: `anvilonix-dashboard/docs/control-parity-audit.md`. Goal: close the daily gaps that still send you to Incus Control (alerts, updates, your own password) and the one maintenance task that does (taking a cluster member out for a reboot). Everything reuses existing Control routes; **no Control change is needed** except one optional item flagged below.

## Ground rules (same as the rest of the native tools)

- Dashboard server calls Control with the signed-in user's own session; Control enforces roles again. New Dashboard routes are admin-only by default (the route-authorization test covers them automatically) unless stated.
- Anything that changes infrastructure gets a review step bound to the session and connection, exact-name confirmation, a durable operation with a recorded `intent`, a pre-write re-check, and a reconciliation verifier.
- Tests per feature, the escaping test extended to every new dialog, docs per feature, one rollout pass with a browser checklist.

## Tier 1 (small; one rollout; Dashboard image only)

### 1. Acknowledge alerts

- Control: `POST /api/alerts/:key/ack` (operator or above; returns 404 for an unknown key).
- Dashboard: `POST /api/workspace/alerts/:key/ack` (admin-only like all `/api/workspace`), validates the key shape (`serverId:rule:subject`, bounded length) and forwards. UI: an **Acknowledge** button on each active alert in Overview and Monitoring, then refresh. No review step: it changes notification state only, and Control re-raises the alert if the condition persists.
- Tests: forwards once, rejects malformed keys, 403 for read-only roles, maps Control's 404.
- Decision: whether read-only **operators** should be able to acknowledge (Control allows it; Dashboard currently gives operators no actions). Default in this plan: administrators only.

### 2. Change your own password (all roles)

- Control: `PUT /api/me/password` with `currentPassword` and `newPassword`; it checks the current password and accepts any non-empty new one.
- Dashboard: `PUT /api/auth/password` behind `authAny` (so viewers and operators can use it; it is the only write a read-only role gets, and only on their own account). Enforces 12–128 characters and no line breaks (as in user management), rejects new == current, never stores or logs either value. UI: **Change password** in the identity menu (bottom-left), current + new + repeat.
- Note: Control's sign-in rate limiter does not cover wrong *current* passwords on this route; Dashboard adds a small per-session limit (5 failures per 15 minutes).
- Tests: wrong current password maps to a clear 400, strength rules, both values absent from data files, works for a viewer, does not change the session role, rate limit.

### 3. Update visibility

- Control: `GET /api/updates` (anyone signed in), `POST /api/updates/rescan` (operator), `POST /api/servers/:id/instances/:name/check-updates` (operator; runs a package-manager query **inside the guest** with the guest agent or container exec).
- Dashboard: include a projected copy of `GET /api/updates` in the admin dashboard snapshot (latest Incus version, each member's daemon version and whether it is outdated or mismatched, image freshness, last guest check per instance with pending count). Read-only roles: not included (it comes from their own session, so it could be; keep it admin-only for now). Admin actions: **Rescan** (Infrastructure) and **Check for updates** on a running instance (instance details).
- `check-updates` executes a command in the guest, so it gets a confirmation dialog stating that, but no full review (it changes nothing in the guest).
- UI: an "Updates" panel on Infrastructure and an "Updates" fact on instance details. Absent data is "not checked", never "up to date".
- Tests: projection drops unknown fields, stale/absent states are explicit, rescan and check forward once, instance must be running.

## Tier 2 (larger; second rollout; Dashboard image only)

### 4. Evacuate and restore a cluster member

- Control: `POST /api/servers/:id/cluster/members/:member/evacuate|restore` (admin). It sends Incus `{action}` with no mode, so **each instance follows its own `cluster.evacuate` setting** (Incus default `auto`: migrate when it can, otherwise stop). Control waits for the whole operation, which can take minutes.
- Dashboard review (`POST /api/workspace/servers/:id/members/:member/evacuate/preview`), computed from existing Control reads:
  - the member's current status (must be Online for evacuate, Evacuated for restore) and that at least one **other** member is Online;
  - every instance whose location is that member, with type, status, root disk size and pool, and its effective `cluster.evacuate` value, giving a predicted outcome per instance: *migrates*, *migrates live* (VMs with live migration enabled), *stops* (`stop` or no possible target), or *stays stopped*;
  - warnings: instances on member-local storage are **copied** to another member (time and space), stopped instances are not restarted by a later restore, and the nightly state backup (around 04:20 America/Chicago) restarts the apps.
  - a revision hash of the member state and the instance list; the apply re-checks it.
- Apply: exact member-name confirmation, a durable `evacuate-member` / `restore-member` operation with intent `{member, action}`, long timeout. Restore moves back the instances Incus evacuated (Incus' own bookkeeping).
- Reconciliation verifier: member status `Evacuated` (after evacuate) or `Online` (after restore) → succeeded; otherwise noted. Added to `lib/reconcile.js` and its tests.
- UI: **Evacuate** / **Restore** on each member row in Infrastructure → Resources → Cluster members; the member's status badge shows Evacuated.
- Not in scope: choosing a mode (`live-migrate`, `stop`), or changing instances' `cluster.evacuate` settings. **Optional Control change** if you want the mode chosen in the review: accept `mode` in the evacuate route and pass it to Incus. Default plan: no Control change.

### 5. Move an instance to another member

- Control: `POST /api/servers/:id/instances/:name/move` with `target`; Control decides **live migration automatically when the instance is running**. Running containers cannot be live-migrated in general, and VM live migration needs stateful settings.
- Dashboard therefore offers **stopped instances only** in this build (a cold move): the review shows the current and target member (Online members only, excluding the current one), root disk size and pool (local pools are copied), and binds the instance UUID. Apply: exact instance-name confirmation, durable `move-instance` operation with intent `{target, expectedUuid}`, pre-write check that it is still stopped, on the reviewed member, with the same UUID.
- Reconciliation verifier: the instance reports location = target and the same UUID → succeeded; still on the source → noted.
- UI: **Move to another member…** in instance details (admins, clustered servers only; disabled with an explanation while running).
- Not in scope: live migration (needs a Control change to make it explicit, plus VM stateful checks) and moving between servers that are not in one cluster.

## Build order and size

1. Tier 1 items 1–3, one Dashboard rollout and a short browser pass (acknowledge one alert, change a test account's password as that account, rescan and check one instance).
2. Tier 2 items 4–5, second Dashboard rollout. Verify **move** first on a disposable stopped instance, then **evacuate/restore** on one member during a quiet window with only disposable workloads on it, or with you deciding what moves. Evacuating a member that runs production workloads is a maintenance event, not a test.

Roughly: Tier 1 is a small build (three features reusing Control routes); Tier 2 is a moderate one (two reviewed flows, two verifiers, a cluster-aware UI).

## Decisions needed before building

1. Operators acknowledging alerts: allow (Control already does) or admins only (plan default)?
2. Update visibility for read-only roles: include or admin-only (plan default)?
3. Evacuation mode: follow each instance's `cluster.evacuate` (plan default, no Control change) or add a mode choice (small Control change)?
4. Move: stopped-only cold moves (plan default) or also VM live migration later (Control change)?

## Risks

- Evacuation is a real maintenance operation: workloads stop or move. The review must make that unmistakable, and verification must use a member with only disposable instances or a planned window.
- Moves of instances on member-local storage copy the whole disk; large instances take a long time and need space on the target.
- Long operations can be interrupted by the nightly state backup restart; reconciliation covers the outcome on the next sign-in.
