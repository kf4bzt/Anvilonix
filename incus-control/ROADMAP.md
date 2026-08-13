# Roadmap

## Completed

- Milestone 1 — Modern Foundation (v0.2).
- Milestone 2 — Instance Workspace (v0.3): dedicated instance workspace, console/terminal, logs with follow/search/download, snapshots & restore, configuration editor with validation, network/storage device views, and instance-level metrics.
- Milestone 3 — Infrastructure Management (v0.4): storage/network/profile management, image lifecycle, multi-server overview, bulk actions, audit history.
- Cluster Management (epic): manage and grow an existing cluster (members, evacuate/restore, move, enable, join tokens).
- Milestone 4 — Operations (v0.5): scheduled backups & retention, notifications/alerts, update awareness, deployment templates, automation run history.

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

## Milestone 5 — Assistant Preview (v0.6)

- Read-only assistant, multi-provider (Anthropic/OpenAI/Gemini/Ollama), in-app configured — ✅ Delivered (:v64-v67)
- Log and error explanation (Logs dialog) — ✅ Delivered (:v64)
- Natural-language inventory queries — ✅ Delivered via Jarvis Chat (:v67): live fleet-snapshot-aware chat, not a separate query builder
- Configuration guidance
- Suggested remediation plans
- Context-aware “Explain” actions throughout the UI — partial: Logs dialog only; Jarvis Chat (:v67) covers ad hoc questions elsewhere in the app instead of per-surface Explain buttons

## Milestone 6 — Approved AI Actions (v0.7) — ✅ Delivered

- Structured action plans — ✅ Delivered: Jarvis proposes a typed write directive (create/delete instance, snapshots, networks, storage pools, profiles, power actions, etc.), never executed inline
- Permission checks — ✅ Delivered: approving a proposal requires operator role, and only the session that proposed it may approve or reject it
- Human confirmation before execution — ✅ Delivered: every write is issued as a short-lived pending-action ticket; nothing runs until a human explicitly approves it
- Action audit trail — ✅ Delivered: approved Jarvis actions are attributed to their real event (e.g. `snapshot.delete.viaJarvis`), not a generic label, so the Audit center reflects what actually happened
- Safer rollback guidance — ✅ Delivered: every proposed action carries a rollback note — how to undo it, or an honest statement that it can't be (delete, restore) — shown before and after approval
- Policy controls for allowed operations — ✅ Delivered: admins can disable individual write tools from the Jarvis AI tab; enforced both when Jarvis proposes an action and again at approval time

## Future

- Cluster-aware operations
- Advanced monitoring integrations
- GitOps deployment workflows
- Plugin/extension model
- Mobile-focused administration experience
