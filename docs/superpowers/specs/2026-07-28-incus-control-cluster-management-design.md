# Incus Control — Cluster Management (design)

Date: 2026-07-28
Status: Approved (brainstorming). New epic (its own milestone), built in two phases. Milestone 4 (Operations) is paused for this.

## Problem

The app manages standalone Incus hosts (one registry entry per endpoint). The user
wants to run workloads across several machines managed from one place, and to form the
cluster from the app. Incus supports this via native clustering.

**Model correction (important for anyone reading this):** Incus clusters are **peer**
clusters, not Kubernetes-style master/worker, and they do **not** pool CPU/RAM into one
aggregate. All members are equal; the distributed database (Raft/dqlite) auto-elects a
leader and manages voting members (3+ members for HA). Each instance runs **on a specific
member**; the value is central management + placement across machines + cluster-wide
storage/networks. This design reflects that reality (no "master" selection, no pooled
resources).

## Goals

- **Phase A — manage an existing cluster:** detect a clustered server, list members with
  per-member health, show instance placement, launch instances on a chosen member,
  evacuate/restore members, and move an instance to another member.
- **Phase B — form/grow a cluster:** enable clustering on a bootstrap host, generate join
  tokens, join separately-registered hosts as members, and remove members — guided, with
  preflight guardrails and typed confirmations.

## Non-goals

- No "master node" selection and no resource pooling (not how Incus works).
- No app-maintained cluster grouping — Incus's `/1.0/cluster/members` is the source of
  truth (auto-detected), so the app never drifts from actual membership.
- No live-migration guarantees for running instances (best-effort; Incus/version decides).

## Decisions (from brainstorming)

1. **Data model:** one registry entry per cluster (any member's endpoint). The app calls
   `GET /1.0/cluster`; if `enabled`, it's a cluster and members are enumerated live. No
   manual is-cluster flag. To join a host in Phase B, that host must ALSO be registered
   (own apiUrl + fingerprint + mTLS trust) so the app can drive its join; afterwards it's
   managed through the cluster entry.
2. **Phase A ops:** members view + per-member health + placement (baseline); launch on a
   chosen member; evacuate/restore; move an instance (stopped relocates cleanly, running
   best-effort).
3. **Phase B:** guided via the API with preflight checks + typed confirmations; admin-only.
   **SCOPE REVISION (2026-07-29):** because the destructive `join` API is version-specific
   and could not be verified against a real host, the app performs **enable clustering,
   mint join token, and remove member via the API**, but the **join itself is a CLI helper**
   — the app displays the minted token + the exact `incus` command to run on the joining
   host, rather than executing the join. This removes any blind destructive code. (The
   original `joinCluster` two-client execution described in Architecture below is deferred;
   it can be revived later once the join body is confirmed against a live host.)
4. **Roles:** views any-authed; launch-on-target + move = operator; evacuate/restore,
   enable, add/join/remove member = admin.

## Architecture

### Backend — `lib/incusClient.js` (new methods)

- `getCluster()` → `GET /1.0/cluster` → `{ enabled, server_name, member_config }`.
- `listClusterMembers()` → `GET /1.0/cluster/members?recursion=1`.
- `getClusterMemberState(name)` → `GET /1.0/cluster/members/${enc(name)}/state`.
- `updateClusterMemberState(name, action)` → `POST /1.0/cluster/members/${enc(name)}/state`
  `{ action }` (`'evacuate'` | `'restore'`) — async op.
- `deleteClusterMember(name, { force } = {})` → `DELETE /1.0/cluster/members/${enc(name)}`
  (append `?force=1` when forced).
- `createInstance(spec, target)` — extend to append `?target=${enc(target)}` when `target`
  is set (POST `/1.0/instances?target=…`).
- `moveInstance(name, target)` → the Incus cross-member move. **EXACT REQUEST SHAPE
  VERIFIED AGAINST THE RUNNING HOST BEFORE THE PHASE-A PLAN IS FINALIZED** (Incus uses a
  migration POST on the instance with a target member; the body differs by version).
  Scope: stopped-instance relocation first; running attempts live migration and surfaces
  Incus's error if unsupported.
- **Phase B:**
  - `setServerConfig(patch)` → `PATCH /1.0` `{ config }` (to set `cluster.https_address`).
  - `enableCluster(serverName)` → `PUT /1.0/cluster` `{ server_name, enabled: true }`.
  - `createClusterMember(serverName)` → `POST /1.0/cluster/members` `{ server_name }` →
    returns a join token.
  - `joinCluster({ serverName, clusterAddress, clusterCertificate, clusterToken, memberConfig })`
    → `PUT /1.0/cluster` on the JOINING host's client. **EXACT JOIN BODY VERIFIED AGAINST
    THE HOST BEFORE THE PHASE-B PLAN IS FINALIZED.**

### Backend — `routes/cluster.js` (new) + instance route changes

- `GET /api/servers/:serverId/cluster` (any-authed): `getCluster()`; if enabled, return
  `{ enabled: true, members: [...] }` where each member merges its list entry with its
  `state` (per-member cpu/mem), fetched with **per-member try/catch isolation** (an offline
  member never breaks the response); if not enabled, `{ enabled: false }`.
- `POST /api/servers/:serverId/cluster/members/:member/evacuate` and `…/restore` (admin)
  → `updateClusterMemberState`.
- `DELETE /api/servers/:serverId/cluster/members/:member` (admin) → preflight (member should
  be evacuated/empty unless `force`), then `deleteClusterMember`.
- Instance create (`POST …/instances`, operator): honor `body.target` (validated as a member
  name) → `createInstance(spec, body.target)`.
- `POST /api/servers/:serverId/instances/:name/move` (operator): `{ target }` (validated) →
  `moveInstance`.
- **Phase B (all admin):**
  - `POST /api/servers/:serverId/cluster/enable` `{ serverName?, httpsAddress? }` — preflight
    `cluster.https_address`; optionally set it; `enableCluster`.
  - `POST /api/servers/:serverId/cluster/members` `{ serverName }` → mint join token.
  - `POST /api/servers/:serverId/cluster/join` `{ joiningServerId, memberConfig? }` — mint a
    token on `:serverId`'s client, read the cluster address + certificate, then execute
    `joinCluster` on `joiningServerId`'s client (both resolved from the registry). Preflight:
    joining host reachable + trusted + not already clustered + no conflicting instances.
- Member/target-name validation reuses/extends `lib/validate.js` (hostname-style names).

### Frontend

- **Cluster view** (a top-level entry shown only when the selected server's
  `GET …/cluster` reports `enabled`): members grid — name, status dot (online/offline),
  roles, URL, per-member CPU/memory, instance count (derived from instances' `location`);
  per-member **Evacuate/Restore** (admin) and **Remove** (admin, typed confirm);
  **Add member** (admin → token) and, when not yet clustered, **Enable clustering** +
  **Join host** (admin). Every value `escapeHtml`-wrapped.
- **Create dialog:** a **Target member** `<select>` (`auto` default + member names) shown
  when the server is a cluster → `body.target`.
- **Instance row action:** **Move…** (operator) → target-member picker → the move route.

## Error handling / safety

- Cluster view: per-member state fetch isolated (offline member → still listed, marked
  offline). Non-cluster server → `{ enabled: false }`, no cluster UI.
- Move: stopped relocates; running best-effort — Incus's error surfaced verbatim.
- Phase B: admin-only; typed confirmations for enable/join/remove; join preflight refuses
  cleanly when the host is unreachable, untrusted, already clustered, or has conflicting
  instances (surfacing Incus's own refusal rather than forcing).
- Remove member: evacuate-first unless explicitly forced (extra typed confirm).

## Testing

- **Pure helpers** (unit): member-state normalizer; join/remove preflight predicates;
  target/member-name validation.
- **Route tests** (injected fake clients): `GET …/cluster` (enabled with members + an
  offline member isolated; not-enabled case); evacuate/restore call-through + admin gating;
  create with `target`; move (stopped path); **Phase B two-client join** (token minted on
  the cluster client, `joinCluster` executed on the joining host's client) + preflight
  refusals; remove-member evacuate-first guard; role gating throughout.
- **UI markup/wiring tests:** cluster view, target-member select, move action, Phase B
  controls (admin-gated).
- **Live verification** of the move + join API shapes against the running Incus host before
  each phase's plan is finalized.

## Files (indicative)

- **New:** `lib/incusClient.js` additions; `routes/cluster.js`; `lib/clusterView.js`
  (normalizers/preflight, pure); frontend cluster view in `public/app.js` + markup in
  `public/index.html` + CSS; tests `test/clusterView.test.js`, `test/cluster-api.test.js`,
  a cluster UI test.
- **Modified:** `routes/instances.js` (create `target` + move route), `server.js` (mount
  `clusterRoutes` with `getServerStore` + `clientFactory`), `public/app.js`/`index.html`
  (create target select, move action), `CHANGELOG.md`, `ROADMAP.md` (new "Cluster
  Management" section), `package.json`.

## Delivery & phasing

**One spec, two implementation plans:**
- **Phase A** (member view + launch-target + evacuate/restore + move) → build, review,
  deploy `:v38`.
- **Phase B** (enable + token + join + remove, guided) → build, review, deploy `:v39`.

Each phase follows the usual GitOps path (build/push image + bump `k8s/incus-control/
deployment.yaml`), user-gated. Phase A ships first so member management is usable and
Phase B is de-risked.

## Caveats (to resolve during implementation)

1. Exact **move** and **join** API request bodies are verified against the running Incus
   version before finalizing each phase's plan.
2. Joining a host that already has instances/storage may be **refused by Incus** or require
   member-specific config; Phase B's join preflight detects and guides rather than forces.
3. `ROADMAP.md` gains a new "Cluster Management" milestone; Milestone 4 (Operations)
   resumes afterward.
