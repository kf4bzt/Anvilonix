# Changelog

**Frozen at v0.2.0-alpha.38.** Incus Control's release notes now live in
[ROADMAP.md](ROADMAP.md) under "Completed", and are written there for every release as it
ships (currently v0.2.0-alpha.74). This file is kept as the historical record up to
alpha.38 and is no longer maintained — add new release notes to the roadmap, not here.

## v0.2.0-alpha.38 — Snapshot and guest-shutdown reviews

- New administrator-only review routes Dashboard already calls: `guest-shutdown/options`, `checkpoints/options`, `checkpoints/preview` and `checkpoints/action-preview`. They only report what an action would do; the routes that apply one are not added yet.

## v0.2.0-alpha.37 — Read-only instance inspection

- New routes Dashboard already calls: `resource-readings`, `guest-storage` and `guest-network` (administrators), and `readiness` (operators). They read Incus state or run fixed read-only commands in the guest; the code had existed only on an unmerged branch.

## v0.2.0-alpha.36 — Release the MAC when moving an instance aside

- The rename route takes an optional `releaseMac`, which clears the instance's generated MAC addresses before renaming it. Restore in place needs this: the restored copy has the same MAC, and Incus won't start either copy while both hold it.

## v0.2.0-alpha.35 — Rename a stopped instance

- New administrator-only `POST /api/servers/:serverId/instances/:name/rename`, bound to the reviewed UUID. It needs a stopped instance and a free target name, and it never starts, stops or deletes anything. Dashboard's Restore in place uses it to move the original aside.

## v0.2.0-alpha.34 — Bare-metal install

- New `DATA_DIR` setting moves every data file (default: the app's `data/` directory, as before, so Docker installs are unchanged).
- `systemd/incus-control.service` runs it as a dedicated `incus-control` user with the code read-only in `/opt/incus-control`, settings in `/etc/incus-control` and data in `/var/lib/incus-control`; the README's "Install on bare metal" covers install, upgrade, backup and moving from Docker. Tested on Debian 13 (Node 20) and Ubuntu 26.04 (Node 22).

## v0.2.0-alpha.33 — Published images

- Ships as a published image (`registry.timsseclab.com/kf4bzt/homelab/incus-control`) that `docker-compose.yml` pulls at a pinned version; building from source moves to `docker-compose.build.yml`.
- Includes the network forward, load balancer and topology changes that were already running in production but had not been committed.

## v0.2.0-alpha.31 — Responsive Dashboard Pipeline

- Dashboard data now comes from one coherent, cached server snapshot, reducing duplicate Incus reads during normal refreshes.
- Dashboard polling pauses in hidden and non-dashboard views, and each refresh completes before another can begin.
- Stalled ordinary Incus API requests now terminate safely instead of holding dashboard refreshes indefinitely.

## v0.2.0-alpha.30 — Cluster Management (Phase B)

- Admins can enable clustering on a host and mint join tokens from the app; removing a member is done via the API (evacuate first).
- Joining a host stays a guided CLI helper: the app shows the join token and the `incus admin init` steps to run on the joining host (it never executes the destructive join).
- Completes the Cluster Management epic.

## v0.2.0-alpha.29 — Cluster Management (Phase A)

- Auto-detects a clustered Incus server and adds a Cluster view: members with status, roles, per-member CPU/memory, and instance counts.
- Launch an instance on a chosen member (or auto), evacuate/restore members (admin), and move an instance to another member.
- First phase of cluster management; forming/growing clusters (Phase B) comes next.

## v0.2.0-alpha.28 — Bulk Actions

- Added multi-select (per-row checkboxes + select-all) to the instances table and a bulk action bar: Start, Stop, Restart, Snapshot, and Delete across the selection.
- Stop/Restart/Delete confirm with the affected instance names; Delete requires typing the count. Each run reports a per-item result summary (N succeeded, M failed).
- Completes Roadmap Milestone 3 (Infrastructure Management).

## v0.2.0-alpha.27 — Multi-Server (Fleet) Overview

- Added a top-level Fleet Overview showing every registered server's health and confidence side by side, with aggregate totals; clicking a server switches to it.
- Added `GET /api/overview`, which fans out over the registry with per-server failure isolation (one unreachable server never blocks the others).
- Extracted the shared per-server confidence evaluation used by the overview and the confidence endpoint. Third Milestone 3 (Infrastructure Management) sub-project.

## v0.2.0-alpha.26 — Image Lifecycle & Cleanup

- Added admin delete for individual local images, and a one-click "Clean up cached images" that removes cached, not-in-use images (reporting removed / freed / skipped).
- The Image Center's local view now shows image size and last-used.
- Second Milestone 3 (Infrastructure Management) sub-project.

## v0.2.0-alpha.25 — Audit / Event History

- Added a generic audit middleware recording every mutation (and login/logout, including failures) with who/action/resource/outcome — request bodies are never logged.
- Added an admin-only Audit center with type, user, and outcome filters.
- Extended the audit API with an `outcome` filter. First of the Milestone 3 (Infrastructure Management) sub-projects.

## v0.2.0-alpha.24 — Instance Configuration Editor

- Added an instance configuration editor to the Config dialog: CPU and memory limits, description, and an advanced config key/value table.
- Added `PUT /api/servers/:serverId/instances/:name/config` (operator) with validation; preserves Incus-managed `volatile.*`/`image.*` keys.
- Shows a save-and-inform restart notice when a running virtual machine's limits change.
- Completes Roadmap Milestone 2 (Instance Workspace).

## v0.2.0-alpha.23.5

- Fixed Recovery Center displaying the generic empty Center workspace.
- Added a dedicated `recovery-mode` layout state.
- Added regression tests for Recovery Center visibility and routing.

## v0.2.0-alpha.23.4

- Converted Recovery Center from a modal dialog into a first-class workspace.
- Aligned Recovery Center navigation and layout with Workload Center and Operations Center.
- Added regression tests for workspace rendering and navigation.

## v0.2.0-alpha.23.3

- Fixed dynamic Create and Refresh actions across Networks, Storage, and Profiles Centers.
- Added delegated Center action handling and regression tests.

## v0.2.0-alpha.23.1

- Fixed the `/healthz` integration test contract mismatch.
- Preserved the endpoint response `{ "status": "ok", "service": "incus-control" }`.

# v0.2.0-alpha.23 — Production Foundations

- Added calm Standard and optional Neon Operations themes with persistent browser preference.
- Added durable recommendation resolved/dismissed state per user and Incus server.
- Added a bounded operational audit store and administrator audit API.
- Added `/readyz` readiness checks alongside `/healthz` liveness.
- Added configuration validation, CI workflow, and production-foundation tests.

## v0.2.0-alpha.21 — Actionable Recommendations

- Made Workload Center recommendations actionable.
- Added context-aware recommendation routing into workload details.
- Added recommendation review, resolve, and dismiss controls.
- Fixed the inert recommendation click caused by calling the nonexistent `openDrawer` function.

## 0.2.0-alpha.20 - Workload Center

- Added a dedicated Workload Center with workload-type views.
- Added prioritized confidence recommendations and session activity.
- Renamed Instances navigation to Workload Center.
- Updated release documentation and tests.

## v0.2.0-alpha.19 — Milestone One Complete

- Fixed Infrastructure Confidence visibility outside the Dashboard.
- Added a centralized, explainable Recommendations Engine.
- Refined confidence results with signal coverage, priority, estimated effort, and potential gain.
- Added the Operations Center and meaningful operational timeline.
- Added Milestone One completion tests and release documentation.

## 0.2.0-alpha.18 — Milestone One: Operational Confidence

- Added the Incus Control Manifesto and first architecture decision record.
- Added a deterministic, explainable backend Confidence Engine.
- Added infrastructure and workload confidence scores, category breakdowns, and actionable recommendations.
- Added Confidence Advisor and “Why this score?” workload explanations.

## [0.2.0-alpha.10] - 2026-07-27

### Added
- Today’s Focus operations briefing on the main dashboard.
- Recovery, capacity, availability, and recent-error recommendations with direct review actions.

### Changed
- Sidebar navigation groups now reflect operational responsibilities.

## [0.2.0-alpha.9.1] - 2026-07-27

### Fixed

- Preserved the existing snapshots API response shape when a snapshot has no Recovery Center metadata.
- Recovery metadata is now included only when metadata exists for that snapshot, preventing `metadata: null` from breaking strict API consumers and tests.

## [0.2.0-alpha.9] - 2026-07-27

### Added
- Recovery status shields in the instance list.
- Fleet Recovery Confidence score and actionable Recovery Advisor.
- Persistent labels, purposes, milestones, and notes for recovery points.
- Background recovery health evaluation for immediate dashboard visibility.

## [0.2.0-alpha.8] - 2026-07-27

### Added

- Dedicated Recovery Center entry in the primary sidebar.
- Fleet-wide recovery health dashboard with aggregate score, protected count, attention count, and total recovery points.
- Search and protection-state filters for recovery status across all instances.
- Recovery attention badge in the sidebar.
- One-click navigation from fleet recovery status into an instance recovery timeline.

### Improved

- Recovery is now a first-class global workflow while retaining detailed per-instance controls.
- Administrators can identify stale or missing recovery points without opening every instance.

## v0.2.0-alpha.7 — Recovery Center

- Reframed snapshots as a Recovery Center.
- Added recovery scoring, meaningful recovery labels, milestone points, and a timeline.
- Added restore preview and protected restart, stop, and delete workflows.
- Added design principles and North Star documentation.

## [0.2.0-alpha.7] - 2026-07-27

### Added
- Integrated Snapshots tab in the instance workspace.
- Create, restore, delete, and refresh snapshots without leaving the drawer.
- Configure automatic snapshot schedule, expiry, and naming pattern.
- Snapshot operations are recorded in the instance Activity tab.

### Improved
- Snapshot management now follows the same focused workflow as metrics and logs.
- Existing role checks and confirmation prompts remain in place for destructive actions.

## [0.2.0-alpha.6]

### Added
- Dedicated Snapshots tab in the instance drawer with validated snapshot names.
- Snapshot list showing creation, stateful, and expiry details.
- Restore and delete actions with confirmations, plus activity entries for snapshot operations.
- Automatic snapshot schedule, expiry, and naming-pattern editor.

## [0.2.0-alpha.5]

### Added
- Browse and read common plain-text files from an instance's `/var/log` directory.
- Grouped log-source selector for Incus logs and instance filesystem logs.

### Security
- Restrict `/var/log` access to validated direct child filenames and exclude compressed files.

## [0.2.0-alpha.4] - 2026-07-27

### Added

- Integrated Logs tab inside the instance workspace.
- Log-source selection for console and available Incus log files.
- Client-side line filtering for fast troubleshooting.
- Live console following over the existing authenticated WebSocket flow.
- One-click log refresh and plain-text download.

### Improved

- Operational troubleshooting no longer requires leaving the instance drawer.
- Live-follow connections are closed safely when switching tabs, instances, or closing the drawer.

## [0.2.0-alpha.3] - 2026-07-27

### Added

- Tabbed instance workspace with Overview, Metrics, and Activity views.
- Per-instance live CPU sparkline history while the dashboard is open.
- Memory context showing instance usage as a percentage of host memory.
- Session-local activity filtering for the selected instance.
- One-click IP address copy action.

### Improved

- Instance details now provide deeper operational context without leaving the dashboard.
- Live metric samples update the open instance workspace automatically.

## [0.2.0-alpha.2] - 2026-07-26

### Added

- Slide-over instance details panel with responsive mobile behavior.
- Keyboard-accessible instance rows and quick actions.
- At-a-glance overview for image, IP, host, creation time, CPU, and memory.
- Direct links from the details panel to console, snapshots, logs, and configuration.

### Improved

- Instance discovery workflow now keeps the main table visible while exposing deeper controls on demand.
- Focus states and keyboard interaction for the instance table.

## [0.2.0-alpha.1] - 2026-07-26

### Added

- Formal product vision for the Portainer + Proxmox + Jarvis direction.
- Milestone-based product roadmap.
- Development and release workflow.
- Definition of done and AI safety principles.

### Baseline confirmed

- Express application and Incus API integration
- Authentication and role-based access
- Multi-server management
- Instances, images, snapshots, health, users, console, and resource APIs
- Responsive dashboard shell and modern instance table
- Docker deployment support
- Automated Node.js test suite

## v0.2.0-alpha.11

- Added true collapsible responsibility-based sidebar groups.
- Correctly grouped infrastructure resources under Infrastructure.
- Added Protection and Administration groups.
- Added persistent group state and recovery attention status indicator.

## 0.2.0-alpha.12

- Replaced Images, Networks, Storage, Profiles, and Host Health navigation popups with full operational centers.
- Added shared Overview, Health, Resources, Activity, and Actions workspace navigation.
- Added contextual health summaries and recommendations for each center.
- Preserved focused dialogs for resource creation/editing and other compact actions.

## 0.2.0-alpha.13

- Split Image Center browsing into dedicated Container Images and Virtual Machine Images catalogs.
- Preserved Remote Catalog and Local Images as source choices within each workload catalog.
- Fixed Local Images navigation by replacing inline module-incompatible handlers with bound event listeners.
- Added empty-state messaging scoped to the selected workload and source.

## 0.2.0-alpha.14

- Removed the dashboard workload list from operational Centers by enforcing a dedicated Center workspace mode.
- Kept the Image Center focused on image catalogs, health, recommendations, and launch actions.
- Established the rule that related workloads are referenced contextually rather than duplicating the Instances workspace.
- Preserved the full instance list exclusively in the Instances workspace.

## v0.2.0-alpha.15
- Launch containers and virtual machines directly from Image Center rows.
- Added contextual launch review and start-after-creation support.

## v0.2.0-alpha.16
- Added image-aware automatic workload names to the launch workflow.
- Checked generated names against workloads already present on the selected Incus server.
- Kept the name field fully editable and added a control for generating the next suggestion.

## 0.2.0-alpha.17

- Added dedicated All Workloads, Containers, Virtual Machines, and Docker OCI workspaces.
- Removed Dashboard-only content from workload navigation views.
- Added type-specific workload metrics, recommendations, search labels, and creation defaults.

## 0.2.0-alpha.22

- Added the production neon operations theme approved from the Workload Center concept.
- Introduced semantic luminous outlines and restrained glow effects across cards, navigation, tables, controls, drawers, and notifications.
- Improved keyboard focus visibility and added reduced-motion handling.
- Preserved the Alpha 21 actionable recommendation workflow and existing responsive behavior.

## v0.2.0-alpha.23.2

- Fixed Storage Center Create Pool and workspace refresh actions by replacing incompatible inline handlers with module-safe event listeners.
- Added regression coverage for the Storage Center creation workflow.
