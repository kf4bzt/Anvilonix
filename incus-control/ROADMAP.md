# Roadmap

## Completed

- Golden image fix (v0.2.0-alpha.62): the temporary preparation copy keeps only its root disk, so a source with port forwards (proxy devices) no longer fails with "address already in use".
- Golden images (v0.2.0-alpha.61): `POST /api/servers/:id/instances/:name/publish-image` publishes an instance's disk as a local image. By default it prepares a network-less temporary copy of a snapshot (clears the machine ID and SSH host keys, resets cloud-init); the snapshot and copy are always removed. `GET .../images/published` lists them, and create accepts `imageSource: "local"`. Replaces the settings-only template-spec for the Dashboard.
- Client certificate for the Dashboard's first run (v0.2.0-alpha.60): `GET /api/client-certificate` (administrators) returns Control's public Incus client certificate and its SHA-256 fingerprint, so the Dashboard's Set up Anvilonix page can show the `incus config trust add-certificate` step. The private key is never read.
- Control's web UI retired (v0.2.0-alpha.59): `CONTROL_UI` defaults to `disabled`, so `/` serves a short page pointing at the Anvilonix Dashboard (`DASHBOARD_URL`). The API, WebSockets, `/metrics` and sign-in are unchanged. `CONTROL_UI=enabled` keeps the old UI for one release. **Operational impact:** bookmarks to Control's UI now land on that page; use the Dashboard.
- GitOps HTTPS clones fixed (v0.2.0-alpha.58): the image installs `ca-certificates`, so cloning an `https://` repository no longer fails certificate verification. Fetch errors now include git's reason, with tokens and URL credentials removed.
- Jarvis available in the Dashboard (v0.2.0-alpha.57): the assistant config response lists `availableActions` for the Dashboard's policy editor.

- Restored Dashboard-backed routes (v0.2.0-alpha.56): managed bridges, network addresses, profile limits, resource profiles, network interfaces, root disk and VM state quota, startup settings and the SPICE console. The Dashboard called these but no release built from `main` served them; the helpers are restored from `wip/unwired-features` and wired. CI now checks that every Control path the Dashboard calls exists.

- Failure simulation, restore drills, forwards and load balancers (v0.2.0-alpha.55): first-run administrator setup (setup token or `INITIAL_ADMIN_*`); opt-in topology capacity data with host failure simulation and N-1 readiness; drill-only guest checks, with drill copies excluded from alerts; Incus network forwards corrected to the listen-address model; load balancers redesigned as HAProxy containers with a generated, `haproxy -c`-validated configuration and backend health.

- Dependency-aware alert context (v0.2.0-alpha.54): direct map signal badges, prerequisite alert paths, a useful Topology Health tab, and explicit stale/unmatched/environment-level signals.

- Maintenance history data integrity (v0.2.0-alpha.53): malformed operational data fails before maintenance submission and is preserved for repair.

- Maintenance history and follow-up (v0.2.0-alpha.52): persistent guided-action baselines and outcomes, read-only state comparisons, attributed service-check notes and record export.

- Guided maintenance actions (v0.2.0-alpha.51): fresh impact review before interactive stop/restart/evacuation, existing final confirmations, and single-use server-validated review tokens.

- Read-only maintenance planning (v0.2.0-alpha.50): fresh topology impact, readiness observations, reported Anvilonix recovery information, uncertainties, and an exportable manual checklist.

- Milestone 1 — Modern Foundation (v0.2).
- Milestone 2 — Instance Workspace (v0.3): dedicated instance workspace, console/terminal, logs with follow/search/download, snapshots & restore, configuration editor with validation, network/storage device views, and instance-level metrics.
- Milestone 3 — Infrastructure Management (v0.4): storage/network/profile management, image lifecycle, multi-server overview, bulk actions, audit history.
- Cluster Management (epic): manage and grow an existing cluster (members, evacuate/restore, move, enable, join tokens).
- Milestone 4 — Operations (v0.5): scheduled backups & retention, notifications/alerts, update awareness, deployment templates, automation run history.
- Milestone 5 — Assistant Preview (v0.6): read-only multi-provider Jarvis Chat, log/error/alert/confidence/update explanation, configuration guidance, and suggested remediation plans.
- Milestone 6 — Approved AI Actions (v0.7): Jarvis proposes typed write directives a human must explicitly approve, with permission checks, audit attribution, rollback guidance, and admin policy controls.
- Cluster-aware Operations (epic): per-member alerts, placement-skew advisory, Fleet Overview rollup, cluster-aware instance/network/storage-pool placement in both the UI and Jarvis.
- Monitoring Integrations (epic): unauthenticated Prometheus `/metrics` endpoint — server reachability, active alerts (total and per-server/rule breakdown), backup run outcomes, confidence scores, and build/runtime info.
- Milestone 7 — GitOps Deployment Workflows (v0.8): declare instances/profiles/networks/storage pools as YAML in a git repo, a background reconciler diffs declared vs. live state and proposes drift through the existing Milestone 6 approval pipeline, plus an in-app file editor (create/edit/revert/delete) with a live resources reference panel, `devices:` support, a per-field diff preview on config drift, stale-drift alerting, a per-server GitOps audit trail view, an opt-in per-server auto-apply mode for low-risk instance config drift, and semantic cpu/memory bounds validation.

# Incus Control Roadmap

## Milestone 1 — Modern Foundation (v0.2)

- Modern application shell and responsive navigation
- Dashboard summaries and host status
- Searchable, sortable, filterable instance table
- Clear state badges and safer action menus
- Resource usage panels and recent activity
- Consistent design tokens, dialogs, empty states, and notifications
- Existing authentication, permissions, API routes, and deployment preserved

## Milestone 2 — Instance Workspace (v0.3) — ✅ Delivered

- Dedicated instance overview page
- Console and terminal workspace
- Logs with follow, search, and download
- Snapshots and restore workflows
- Configuration editor with validation
- Network and storage device views
- Instance-level metrics

## Milestone 3 — Infrastructure Management (v0.4) — ✅ Delivered

- Storage pool management
- Resize storage pools (grow-only, loop-backed pools) — ✅ Delivered (:v135, fixed :v136): Incus supports growing (never shrinking) a loop-file-backed pool's `size` after creation, but only when it has no `source` device — a real device/dataset has no Incus-managed size to grow. Confirmed against the official docs before building: https://linuxcontainers.org/incus/docs/main/howto/storage_pools/. Per-member size editing for clustered pools (size, like source, can differ per member) alongside a plain editable field for standalone pools; every requested per-member resize is validated before any of them are applied, so one member failing grow-only validation can't leave an earlier member already resized. Fixed in :v136: the first version disabled resizing whenever Incus reported a `source` — but Incus populates `source` for EVERY pool, loop-file or real device (for a loop pool it's literally the loop file's own path), so that check would have wrongly disabled resizing on exactly the pools this feature is for; verified against a real cluster's pool (which had both `source` and `size` set) before shipping the fix. Immediately useful in practice: revealed a live 3-member cluster with two members stuck at a 5GiB pool (vs. 30GiB on the third) — the actual root cause of a "no space left on device" migration failure diagnosed the same session
- Network management
- Profile management
- Image lifecycle and cleanup — ✅ Delivered (v0.2.0-alpha.26)
- Multi-server overview and health — ✅ Delivered (v0.2.0-alpha.27)
- Bulk actions — ✅ Delivered (v0.2.0-alpha.28)
- Audit/event history — ✅ Delivered (v0.2.0-alpha.25)
- Cloud-init editor for containers, VMs, and profiles — ✅ Delivered (:v132, extended :v133): Incus has no per-type distinction for cloud-init — containers and VMs use the identical three config keys (`cloud-init.user-data`/`vendor-data`/`network-config`) — but setting them previously meant hand-typing the raw key name and pasting YAML into the generic advanced key/value table, with no snippet help and no warning about cloud-init's biggest gotcha: it runs exactly once, on an instance's very first boot, so editing it later via the Config dialog silently does nothing. Promoted to curated fields (own YAML textareas, five boilerplate-inserting snippet buttons — SSH key, packages, user, run command, hostname) identically in the Create Instance dialog, the Profile editor (the natural way to give the same cloud-init setup to many future instances at once), and the instance Config dialog (which carries the first-boot-only warning explicitly, since editing an existing instance there). Jarvis's `create_instance`/`create_profile`/`update_instance_config` write tools gained the same fields through the same validated path — caught a real bug along the way where the directive parser's per-tool field whitelist was silently dropping (or, for `update_instance_config`, outright rejecting as an empty proposal) any directive touching only cloud-init fields. Extended in :v133: the "Create a user" snippet gained a password option — via cloud-init's hashed `passwd` field plus `lock_passwd: false` (which defaults to locked even with a hash set), never a plaintext password, since cloud-init's own docs warn a plaintext password sitting in instance config is trivially crackable and that config is readable via this app's API/UI indefinitely; the placeholder points at the standard `mkpasswd --method=SHA-512 --rounds=4096` hash-generation command

## Cluster Management (epic)

- Phase A — manage an existing cluster (members view, launch-on-member, evacuate/restore, move) — ✅ Delivered (v0.2.0-alpha.29)
- Phase B — form/grow clusters (enable, mint join tokens, remove members; join via CLI helper) — ✅ Delivered (v0.2.0-alpha.30)
- Bulk Migrate button on Containers/VMs/Docker OCI — ✅ Delivered (:v134): the single-instance "Move…" row-menu action is now also a "⇄ Migrate" button in the existing bulk-action bar (Start/Stop/Restart/Snapshot/Delete) — select one or more instances, pick a target cluster member, migrate them; appears identically across all three workload views since they share one instance-list template. Generalized the underlying move dialog/logic to take an array of names rather than duplicating it, migrating each instance independently and reporting per-instance failures rather than aborting the whole batch on the first error. Also fixed a staleness bug along the way: the target-member picker previously read from a shared global only populated after visiting the Cluster page — now fetches the live member list directly (same fix as the create-instance picker) and shows each member's real CPU model in the option label

## Milestone 4 — Operations (v0.5) — ✅ Delivered

- Scheduled snapshots and backups — ✅ Delivered (:v43-v45)
- Backup targets and retention policies — ✅ Delivered (:v45)
- Notifications and alert rules — ✅ Delivered (:v46)
- Update awareness — ✅ Delivered (:v58-v60)
- Reusable deployment templates — ✅ Delivered (:v61-v62)
- Automation run history — ✅ Delivered (:v63)

## Milestone 5 — Assistant Preview (v0.6) — ✅ Delivered

- Read-only assistant, multi-provider (Anthropic/OpenAI/Gemini/Ollama), in-app configured — ✅ Delivered (:v64-v67)
- Log and error explanation (Logs dialog) — ✅ Delivered (:v64)
- Natural-language inventory queries — ✅ Delivered via Jarvis Chat (:v67): live fleet-snapshot-aware chat, not a separate query builder
- Alerts detail read tool — ✅ Delivered (:v123): a new `list_alerts` tool gives Jarvis full per-alert detail (rule, subject, message, first/last seen) scoped to one server, beyond the one-line "[severity] title" summary already in the fleet snapshot on every turn
- Configuration guidance — ✅ Delivered (:v120): `get_instance`/`list_instances` surface each instance's real CPU/memory limits and profiles, so Jarvis can give specific advice instead of vague suggestions, and propose the fix directly via a new `update_instance_config` write tool (same validated path as the direct Config dialog)
- Suggested remediation plans — ✅ Delivered (:v122): the existing "Suggest a fix" buttons (Alerts, Confidence factors, Update Awareness) now reliably get a concrete proposed action when one exists (start a stopped workload, create a recovery point, raise a resource limit) — and an honest "this app can't act on that" instead of vague advice when no write tool covers the condition (e.g. host-level pressure, daemon version, guest OS updates)
- Context-aware “Explain” actions throughout the UI — ✅ Delivered: Logs dialog, Alerts, Confidence factors, Audit failures, and Update Awareness (daemon/image/guest) items all have an Explain button alongside Jarvis Chat for ad hoc questions
- Streaming chat responses — ✅ Delivered (:v125): a new `POST /api/assistant/chat/stream` (SSE) delivers Jarvis's reply token-by-token as the model generates it, instead of one JSON response after everything (including any invisible read-tool round-trips) finishes. The fenced `jarvis-action` directive block is filtered out server-side as it streams — never sent to the client, matching what was already true non-streaming — while the full text is still accumulated for directive parsing once a round completes. The original `POST /api/assistant/chat` (plain JSON) is unchanged and still fully tested; both now share one `runChatLoop` so every write-tool branch, the proposal-emission nudge, and the action-approval feedback fixes behave identically over either transport
- Chat table rendering hang fix — ✅ Delivered (:v126): a live-observed bug where any Jarvis reply containing a markdown table (e.g. "list every instance") froze the whole tab, not just the chat panel. `renderJarvisMarkdown()`'s paragraph fallback explicitly excluded pipe-table rows, but a streamed table header line arrives before its `|---|---|` separator row on every single token-by-token render — no branch advanced the line cursor, so the render loop spun forever on the very first partial re-render. The unmatched line now renders as plain text for that pass; the next token's re-render upgrades it to a real table once complete
- Chat table horizontal scroll fix — ✅ Delivered (:v127): a wide reply (e.g. list_instances' 12-column detail table) was forced to exactly 100% of the chat bubble's width with nothing to overflow, so `overflow-x:auto` never triggered — the browser just shrank every column until text wrapped one letter per line. Tables now render inside a dedicated `.jarvis-table-scroll` wrapper that owns the horizontal scroll, sized to their natural content width
- Fenced code block rendering — ✅ Delivered (:v128): `renderJarvisMarkdown()` had no handling at all for triple-backtick fences — a multi-line command (e.g. the cluster-join helper's `incus admin init`) fell into the plain-paragraph branch, leaking stray `` `` `` artifacts instead of a real code block. Renders as `<pre><code>`, consumed verbatim (no inline bold/code interpretation), safely to end-of-input if the closing fence hasn't streamed in yet
- Conversation persistence across reload — ✅ Delivered (:v129): the chat history lived only in a plain JS variable, so closing or refreshing the tab silently dropped the whole conversation, including any pendingAction still awaiting Approve/Reject. Now persists to localStorage on every render (capped to the last 200 entries), filtering out corrupt data and a dangling empty-content placeholder left by an interrupted mid-stream reload
- SSE dropped-connection recovery — ✅ Delivered (:v130): a stream that closed mid-reply without a terminal `done`/`error` event (network hiccup, proxy cutting an idle-too-long response) left the chat bubble stalled forever with no exception, no error shown, and no way to know Jarvis wasn't still "thinking". Now detected and treated as an interrupted turn: one silent automatic retry when nothing was lost yet and the failure looks transient (excluding explicit server-reported errors, which a retry can't fix), otherwise a visible error with a manual Retry button that re-asks the same question as a fresh turn

## Milestone 6 — Approved AI Actions (v0.7) — ✅ Delivered

- Structured action plans — ✅ Delivered: Jarvis proposes a typed write directive (create/delete instance, snapshots, networks, storage pools, profiles, power actions, etc.), never executed inline
- Permission checks — ✅ Delivered: approving a proposal requires operator role, and only the session that proposed it may approve or reject it
- Human confirmation before execution — ✅ Delivered: every write is issued as a short-lived pending-action ticket; nothing runs until a human explicitly approves it
- Action audit trail — ✅ Delivered: approved Jarvis actions are attributed to their real event (e.g. `snapshot.delete.viaJarvis`), not a generic label, so the Audit center reflects what actually happened
- Safer rollback guidance — ✅ Delivered: every proposed action carries a rollback note — how to undo it, or an honest statement that it can't be (delete, restore) — shown before and after approval
- Policy controls for allowed operations — ✅ Delivered: admins can disable individual write tools from the Jarvis AI tab; enforced both when Jarvis proposes an action and again at approval time
- Reliable proposal emission — ✅ Delivered (:v119): fixes a live-observed failure mode where Jarvis would describe a proposal ("here's the proposal... please confirm") without emitting the fenced directive block, leaving no Approve button. The system prompt now states the block IS the proposal, with no separate confirm-in-words step, and the chat loop adds a bounded one-shot server-side retry that nudges the model to actually emit it
- Action-approval feedback loop — ✅ Delivered (:v121, extended :v124): fixes a live-observed failure mode where Jarvis had no way to learn a proposal it made had actually been approved/executed, so a follow-up like "what's it set to now?" got answered from its stale pre-change read. Approving or rejecting now pushes a `[Action approved]`/`[Action rejected]` notice into the conversation, so Jarvis knows to re-check with a fresh read instead of repeating itself. Also hardens the chat route to reduce outgoing messages to exactly `{role, content}` before they reach a provider, since the client's local message objects carry UI-only fields that must never leak into a provider's API body. Extended in :v124 to the two remaining paths of the same bug: a ticket that expires (5-minute TTL) or otherwise fails to approve/reject now pushes `[Action expired]`/`[Action failed]` too, so Jarvis never implies an action executed when it didn't

## Cluster-aware Operations (epic) — ✅ Delivered

- Per-member Incus version and IP address on cluster member cards — ✅ Delivered (:v103): reuses the daily update-scanner cache and cluster member URL, no new Incus API calls
- Per-cluster-member memory pressure alerts — ✅ Delivered (:v111)
- Per-cluster-member storage pool pressure alerts — ✅ Delivered (:v111)
- Placement-skew advisory in Operational Confidence — ✅ Delivered (:v111)
- Cluster rollup in Fleet Overview — ✅ Delivered (:v111)
- Cluster-aware instance placement picker — ✅ Delivered (:v112): create-instance target picker shows per-member load, or auto-place
- Per-member real CPU model in the placement picker — ✅ Delivered (:v131): fixes a live-observed failure where creating a VM or container succeeded or failed outright depending on which cluster member it landed on, when that member's physical CPU didn't support what the workload needed. Incus has no config to pick a different emulated CPU (VMs are host-passthrough, containers have no CPU emulation at all), so the only real lever is choosing a compatible host up front — the target-member dropdown and Cluster page member cards now show each member's actual CPU vendor/model, sourced from `/1.0/resources?target=<member>` (already called for load info, previously discarded down to a thread count)
- Per-member storage % on cluster member cards — ✅ Delivered (:v137): Cluster page member cards previously showed CPU and memory pressure per member but no storage signal, even though the session's own migration/resize work showed storage skew across members is exactly the kind of thing that silently breaks a migration. Sums usage across every pool that member reports (`/1.0/storage-pools/:name/resources?target=<member>`, one call per pool per member, same best-effort tolerance as the CPU/memory fetches — a failed call zeros that member's number instead of failing the whole cluster view) into one used/total pair, shown as a single percentage next to Memory; omitted entirely for a member with no reported pool capacity rather than showing a misleading 0%
- Storage % in the migrate target-member picker — ✅ Delivered (:v138): closes the loop on the exact failure diagnosed this session (a migration to a member that turned out to be out of space, surfaced only as a cryptic "no space left on device" from Incus mid-move). The picker already showed each member's CPU model; it now also shows storage %, reusing the same per-member cluster data the Cluster page cards were just extended with — no new API calls
- Color-coded Memory/Storage % on cluster member cards — ✅ Delivered (:v139): the plain numbers required reading every card to spot a stressed member. Now colored good/warn/risk at the same 85%/95% bands the member pressure alert rules already use by default (`lib/alertRules.js`), so a card's color matches what would actually fire an alert — a glance-level cue, not a live read of a server's own (possibly customized) threshold
- Per-instance disk usage column on the instances table — ✅ Delivered (:v140): pool-level storage % (added earlier this session) shows how full a pool is, but nothing showed which instance is actually consuming it. New Disk column (next to CPU/Memory) reads `state.disk.root.usage` for each instance's own root filesystem footprint — deliberately root only, since other disk devices can be host bind-mounts whose "usage" belongs to the host, not the instance, and summing them in would misattribute unrelated capacity. Shows a % bar only when the instance has a size quota set on its root device (`devices.root.size`); most don't, so it falls back to just the raw used bytes with no bar to compare against
- Sort instances by disk usage — ✅ Delivered (:v141): the new Disk column (:v140) made per-instance footprint visible, but finding the biggest consumer still meant eyeballing every row. Adds a "Disk (largest first)" option to the existing instance sort dropdown, sorting on raw used bytes (not %, since most instances have no size quota to compute one against) — the same signal worth checking before a migration or cleanup that the Disk column itself was added for
- Per-instance disk pressure alert — ✅ Delivered (:v142): storage pressure alerts existed for pools and cluster members, but an instance with a real quota set (`devices.root.size`, the same field the Disk % bar reads) had no alert wired to it — a number the UI could show with no guardrail behind it. New `instanceDiskPressure` rule, same 85%/95% warning/critical pattern and configurable threshold as the existing pressure rules, skipped entirely for the common case of an instance with no quota (nothing to be a percentage of). `instanceDiskUsage()` extracted out of `instanceView.js` so the UI's Disk column and this alert read the exact same root-device-only fields the exact same way
- Storage-pressure warning in the create-instance placement picker — ✅ Delivered (:v143): the migrate target picker already showed storage % (earlier this session); the create-instance target picker showed CPU model and memory but not storage, so a member already low on space could still be picked as a new instance's home. Now shows storage % and a "⚠ low on space" / "⚠ critically low on space" flag at the same 85%/95% bands as the pressure alerts, before the instance is created rather than after it starves the member further
- Editable per-instance disk quota — ✅ Delivered (:v143): the Disk % bar and the new disk-pressure alert were both only useful for an instance with `devices.root.size` set, and that previously required editing raw instance config by hand. New "Disk quota" field in the instance Config dialog, next to CPU/Memory, backed by a dedicated `PUT .../instances/:name/disk` endpoint (a device field, not an instance config key, so it can't go through the existing config-editor route) — merges onto the root device's existing (possibly profile-inherited) fields rather than replacing wholesale, same reasoning as the storage-pool per-member PUT fix earlier this session. Unlike a storage pool's own grow-only `size`, an instance's disk quota can be shrunk or cleared; Incus itself rejects a shrink below actual usage, so no extra grow-only rule was added here
- Cluster-aware network/storage pool create & edit — ✅ Delivered: per-member-required field validation for driver/types that need it (e.g. macvlan/physical parent interface, dir/nfs/btrfs/zfs/lvm device path)
- Jarvis `create_network`/`create_storage_pool` cluster-aware `perMember` support — ✅ Delivered: Jarvis resolves a real per-member spec at proposal time on a clustered server, same validated path as the direct UI
- Jarvis `create_instance` target-member placement — ✅ Delivered (:v118): the write directive gains an optional `target` field, resolved against the real cluster member list at proposal time

## Monitoring Integrations (epic) — ✅ Delivered

- Prometheus `/metrics` endpoint — ✅ Delivered (:v113): unauthenticated scrape target, built entirely from data already computed on the normal alert-evaluation cycle; never triggers a live call to a registered Incus server
- Backup run outcomes — ✅ Delivered (:v114): `incus_control_backup_runs_recorded` and per-server/instance last-run success + timestamp gauges
- Confidence scores — ✅ Delivered (:v115): `incus_control_confidence_score` via the opportunistic confidence cache
- Per-server alert breakdown by rule — ✅ Delivered (:v116): `incus_control_alerts_active_by_rule`, so Prometheus can alert on which server/rule is firing, not just a global severity total
- Version/build info gauge — ✅ Delivered (:v117): `incus_control_build_info{version,node_version}`

## Milestone 7 — GitOps Deployment Workflows (v0.8) — ✅ Delivered

Instances, profiles, networks, and storage pools are all declarable, always propose-only —
GitOps drift is another proposer into the existing Milestone 6 approval pipeline, not a new
execution path. An opt-in auto-apply mode for low-risk changes remains deferred to a
follow-up, since it would be the first GitOps action to bypass human approval.

- Per-server repo source config (URL, branch, path, optional token) in a new GitOps tab, credentials at rest via the same encrypted-secret pattern `BACKUP_SECRET` already uses for remote backup targets — ✅ Delivered
- Desired-state format: YAML files under `servers/<server-name>/{instances,profiles}/<name>.yaml`, shaped like the existing `create_instance`/`create_profile` directive specs — ✅ Delivered
- Periodic poll-based reconciler (no inbound webhook), same shape as `updateScanner.js`'s daily cache — fetches the repo, diffs declared spec against live state from the same `listInstances()`/`listProfiles()` calls Jarvis's read tools already use — ✅ Delivered
- Detected drift (new/changed/removed resource) is issued as a pending-action ticket through the existing Milestone 6 pipeline — inherits operator-only approval, audit attribution, rollback guidance, and admin policy controls for free; nothing applies without a human clicking Approve — ✅ Delivered
- In-app GitOps file editor — ✅ Delivered: create or edit a declared instance/profile YAML directly in the GitOps Center and push the commit straight to the connected repo, instead of editing the repo externally. Validates through the exact same directive validator the reconciler itself uses before ever touching git; classifies a push failure into an actionable error (missing write-scope token vs. a genuine non-fast-forward conflict) rather than a bare git error
- "Available resources" reference panel — ✅ Delivered: the file editor shows the server's real profiles/networks/storage pools while typing, click-to-insert at the cursor, with each network labeled with the exact field it needs (`network:` for a managed network, `nictype: bridged` + `parent:` for an unmanaged bridge) so a YAML author doesn't have to guess
- Instance-level `devices:` support — ✅ Delivered: an instance YAML can now attach a nic/disk/gpu/proxy device directly (parity with what profile YAML already supported), so a single instance no longer needs a dedicated profile just to attach one network or pool. Create-time only, matching the same scoping already in place for profiles (no drift/update detection for devices changing after creation)
- Drift diff preview — ✅ Delivered: an `update_instance_config` drift row expands to a Field/Current/Declared table for every changed cpu/memory/cloud-init field, captured at detection time (same staleness tolerance the description text already had) rather than a live re-fetch, so an admin can see exactly what a change will do before approving it
- Single-file rollback — ✅ Delivered: a "Revert" button on a declared instance/profile YAML restores that ONE file's previous git-committed content via a new commit — never a `git revert`/`reset`/force-push, and never touches unrelated files, even in a manually-made multi-file commit. A file with no prior version returns a clear, distinguishable error instead of doing anything.
- Stale-drift alerting — ✅ Delivered: reuses the single admin-configured alert webhook already shared by pressure alerts and the fleet digest — a piece of drift sitting unapproved past a configurable threshold (default 24h) fires an ordinary alert through the exact same fire/resolve/dedup lifecycle every pressure alert already gets, and auto-resolves once the drift is approved, rejected, or no longer detected.
- Full-resource GitOps coverage — ✅ Delivered: networks and storage pools are now declarable *in* the repo (`servers/<server-name>/{networks,storage-pools}/<name>.yaml`), not just attached to an instance as an existing resource. Deliberately create-only, matching the same conservative stance profiles already have — a live network/pool that differs from its declared spec, or one whose file was removed, is only ever flagged as informational drift, never auto-updated or auto-deleted, since per-member update/delete semantics for clustered networks/pools are still unresolved. Auto-apply remains a separate, deliberately-deferred follow-up.
- Per-server GitOps audit trail view — ✅ Delivered: a "GitOps Audit" tab in the GitOps Center shows exactly what GitOps has done on the selected server — commit-driven drift approvals and in-app file edits/reverts — scoped by server and filtered to GitOps-attributable actions only, distinct from the general Audit Center. Required fixing a real gap: the file editor's edit/revert routes previously produced only a generic, resource-less audit row.
- Opt-in auto-apply for low-risk GitOps changes — ✅ Delivered: a per-server switch lets a declared `update_instance_config` change (cpu/memory/cloud-init) apply itself on the next sync, with no manual Approve click. Deliberately narrow — every other drift kind, and always `delete_instance`, stays exactly as manual as before, enforced as a literal kind check rather than a config-driven list a future value could accidentally widen. Auto-applied changes get their own honest, non-human-attributed audit entry (actor `gitops-auto-apply`) written directly to the audit log — previously there was no way to record an action that didn't originate from a person's HTTP request. A failed auto-apply leaves the item pending for manual approval rather than dropping it. Live testing surfaced a pre-existing, not-auto-apply-specific validation gap — see below.
- Semantic bounds validation for cpu/memory config edits — ✅ Delivered: closes the gap the auto-apply live test surfaced. cpu/memory validation previously checked format only, so a syntactically valid but absurd value (e.g. a 1-byte memory limit) was accepted and applied by Incus's own API without complaint, which had OOM-killed a real running container. Now rejects memory below a 16MiB floor and a plain cpu count of zero — percentages and CPU sets are unaffected, and there's deliberately no upper bound, since a fixed ceiling can't know real hardware. Also fixed a related correctness bug: a bad declared value during GitOps drift detection previously aborted an entire server's sync, not just the one bad file.
- GitOps file delete — ✅ Delivered: the file editor supported create/edit/revert but never delete, so removing a declared file required going straight to the git host. A "Delete" button now removes one declared file via its own commit — purely a repo-write operation like edit/revert already are, never touching a live server; the reconciler's existing "file removed" handling still decides the consequence on the next sync.

## Future

- MR/PR-based GitOps review flow as an alternative to direct push, if usage moves from a single admin to a team
- Plugin/extension model
- Mobile-focused administration experience
