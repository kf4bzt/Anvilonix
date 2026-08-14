# Roadmap

## Completed

- Milestone 1 — Modern Foundation (v0.2).
- Milestone 2 — Instance Workspace (v0.3): dedicated instance workspace, console/terminal, logs with follow/search/download, snapshots & restore, configuration editor with validation, network/storage device views, and instance-level metrics.
- Milestone 3 — Infrastructure Management (v0.4): storage/network/profile management, image lifecycle, multi-server overview, bulk actions, audit history.
- Cluster Management (epic): manage and grow an existing cluster (members, evacuate/restore, move, enable, join tokens).
- Milestone 4 — Operations (v0.5): scheduled backups & retention, notifications/alerts, update awareness, deployment templates, automation run history.
- Milestone 5 — Assistant Preview (v0.6): read-only multi-provider Jarvis Chat, log/error/alert/confidence/update explanation, configuration guidance, and suggested remediation plans.
- Milestone 6 — Approved AI Actions (v0.7): Jarvis proposes typed write directives a human must explicitly approve, with permission checks, audit attribution, rollback guidance, and admin policy controls.
- Cluster-aware Operations (epic): per-member alerts, placement-skew advisory, Fleet Overview rollup, cluster-aware instance/network/storage-pool placement in both the UI and Jarvis.
- Monitoring Integrations (epic): unauthenticated Prometheus `/metrics` endpoint — server reachability, active alerts (total and per-server/rule breakdown), backup run outcomes, confidence scores, and build/runtime info.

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
- Network management
- Profile management
- Image lifecycle and cleanup — ✅ Delivered (v0.2.0-alpha.26)
- Multi-server overview and health — ✅ Delivered (v0.2.0-alpha.27)
- Bulk actions — ✅ Delivered (v0.2.0-alpha.28)
- Audit/event history — ✅ Delivered (v0.2.0-alpha.25)

## Cluster Management (epic)

- Phase A — manage an existing cluster (members view, launch-on-member, evacuate/restore, move) — ✅ Delivered (v0.2.0-alpha.29)
- Phase B — form/grow clusters (enable, mint join tokens, remove members; join via CLI helper) — ✅ Delivered (v0.2.0-alpha.30)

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
- Cluster-aware network/storage pool create & edit — ✅ Delivered: per-member-required field validation for driver/types that need it (e.g. macvlan/physical parent interface, dir/nfs/btrfs/zfs/lvm device path)
- Jarvis `create_network`/`create_storage_pool` cluster-aware `perMember` support — ✅ Delivered: Jarvis resolves a real per-member spec at proposal time on a clustered server, same validated path as the direct UI
- Jarvis `create_instance` target-member placement — ✅ Delivered (:v118): the write directive gains an optional `target` field, resolved against the real cluster member list at proposal time

## Monitoring Integrations (epic) — ✅ Delivered

- Prometheus `/metrics` endpoint — ✅ Delivered (:v113): unauthenticated scrape target, built entirely from data already computed on the normal alert-evaluation cycle; never triggers a live call to a registered Incus server
- Backup run outcomes — ✅ Delivered (:v114): `incus_control_backup_runs_recorded` and per-server/instance last-run success + timestamp gauges
- Confidence scores — ✅ Delivered (:v115): `incus_control_confidence_score` via the opportunistic confidence cache
- Per-server alert breakdown by rule — ✅ Delivered (:v116): `incus_control_alerts_active_by_rule`, so Prometheus can alert on which server/rule is firing, not just a global severity total
- Version/build info gauge — ✅ Delivered (:v117): `incus_control_build_info{version,node_version}`

## Future

- GitOps deployment workflows
- Plugin/extension model
- Mobile-focused administration experience
