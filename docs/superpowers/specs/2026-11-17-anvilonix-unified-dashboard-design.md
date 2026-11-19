# Unified Dashboard (Control becomes API-only) — Design

**Date:** 2026-11-17
**Status:** Draft (design)
**Apps:** `anvilonix-dashboard/`, `incus-control/`, `deploy/`

## Summary

Make the Anvilonix Dashboard the **only user interface** for Incus management.
Incus Control keeps running as a separate backend process with its own stores,
reconcilers and Incus credentials, but no longer serves a UI by default. The
`/classic/` view is retired. Operators install one Compose bundle and sign in at
one URL, and a guided first run takes them from an empty install to a registered
Incus connection.

Jarvis and GitOps are **ported** to the Dashboard as UIs over Control's existing
APIs. Their engines (LLM providers, approval tickets, reconciler, repo
credentials) stay in Control.

## Non-goals

- Merging processes, a shared database or separate workers. The earlier decision stands (README "Migration still to complete").
- Removing the separate Deploy, Monitoring and Backups UIs. That is a later decision.
- New roles or delegated privileges.

## Phase A — Refresh the parity audit

The audit in `anvilonix-dashboard/docs/control-parity-audit.md` uses a route count
from 2026-10-26. Add `deploy/ci/parity-audit.mjs`, which:

1. Lists every route Control declares, by parsing `router.<method>(` and `app.<method>(` in `incus-control/routes/*.js` and `server.js`.
2. Lists every Control path the Dashboard calls (`control.request(` and `reviewedRequest(` call sites, normalizing `${…}` segments to `:param`).
3. Prints covered routes, uncovered routes and an allowlist of routes that are intentionally Control-only or internal. The allowlist is checked into the repo.

CI fails when a new Control route is neither covered nor allowlisted. The output
replaces the stale table in the audit doc.

Expected remaining gaps (to be confirmed by the script):

| Gap | Plan |
|---|---|
| Cluster setup: enable, add/remove member, refresh fingerprint (4 routes) | Port with the existing reviewed-change pattern (exact-name confirmation, review IDs). These are rare and high risk, so they get extra warnings. |
| Ceph health and config (1 route and UI) | Port as a read-only panel in Infrastructure, shown only when a Ceph pool exists. |
| Send digest now (1 route) | Port as a button in alert settings. |
| Jarvis (13 routes) | Phase B |
| GitOps (9 routes) | Phase C |

**Status (2026-11-17):**
- **Delivered:** the script and CI gate (`deploy/ci/parity-audit.mjs`, `parity-allowlist.json` and the `test:control-dashboard-parity` CI job).
- **Matching:** evidence is path-fragment based, with a reviewed allowlist.
- **Remaining gaps beyond the table above:** the script found more than the table lists: load balancers (8 routes), network forwards (5), Connection Doctor (3), the guided maintenance action review and template-from-instance. See `anvilonix-dashboard/docs/control-parity-audit.md`.
- **Next:** port these, one feature at a time.

## Phase B — Port Jarvis

**Feasibility: yes, moderate size.** Jarvis's safety properties depend on
server-side state in Control: provider keys, policy, pending-action tickets, and
the rule that only the proposing session may approve. The Dashboard already
makes changes with the signed-in user's own upstream Control session, so those
properties carry over unchanged if the Dashboard is only a UI and proxy.

- **Chat:** Dashboard route `POST /api/workspace/assistant/chat/stream` proxies Control's SSE `POST /api/assistant/chat/stream` with the user's session. It streams events through without buffering. It relies on the existing abort-on-close and SSE recovery logic, with a 120 s idle limit, and is subject to the same same-origin and CSRF checks as other workspace routes.
- **Proposals:** they are rendered from the directive events. **Approve** and **Reject** call Control's existing approval routes through `reviewedRequest`. Control re-checks role, policy and ticket ownership; the Dashboard adds no authorization of its own.
- **Explain / Suggest a fix** buttons are added where Control has them and the Dashboard has the matching view: Logs, Alerts, Confidence factors, Update awareness and Operation failures.
- **Admin:** provider config, model, write-tool policy and usage go under Settings → Assistant. Provider keys are write-only in the UI and are never echoed. This uses Control's existing masked responses.
- **Conversation persistence:** per-user, in the browser, the same as Control today.
- **Voice control is dropped (decision 2026-11-17).** It had reliability and latency problems in use. It is not ported, and it is removed along with Control's UI in Phase D. Any Control routes and settings used only for voice are deleted then, not allowlisted in the parity script. A faster, better voice option may be designed later as a separate spec; nothing in this port should depend on the old implementation.
- **CSP:** the chat renderer must not use `innerHTML` for model output. Port `renderJarvisMarkdown` with its existing table and code-fence fixes onto DOM APIs.

**Status (2026-11-17):** ported. Changes from the plan above:
- Chat, approvals, explain, settings, policy and usage are implemented.
- Replies are rendered by an escape-first Markdown renderer rather than DOM APIs. All model text is escaped before formatting, and XSS tests cover it.
- Explain buttons on other pages are not yet wired in.
- Account-setup approvals send no account data, matching Control's own UI.
- Control adds `availableActions` to its config response for the policy editor.

## Phase C — Port GitOps

**Feasibility: yes, small to moderate.** It has never been configured, so it is the lowest priority within this spec.

- GitOps Center gets four tabs in the Dashboard: Repository settings, Drift, Files (editor, revert, delete) and GitOps Audit. All of them use Control's existing 9 routes.
- Drift approval goes through the same pending-action ticket flow as Jarvis proposals, so it reuses the Phase B approval component.
- The repository token is write-only and handled as it is today.
- Auto-apply stays a per-server switch with its existing semantic bounds checks.

**Status (2026-11-18):** ported. Changes from the plan above:
- **Drift approval** is a review on the drift item itself, not a Jarvis ticket. Control stores drift durably, so a Jarvis-style ticket would add nothing. The Dashboard sends a revision of the reviewed plan and refuses with 409 if a newer sync changed it.
- **Typed-name checks:** deleting an instance through drift, and removing a declared file, both need the name typed back.
- **Refused pushes:** Control reports these as 401. The Dashboard maps them to 502 with Control's reason, so they are not mistaken for an expired sign-in.
- **Audit tab** is fed by Control's `/api/operations/audit` filtered to GitOps actions, as in Control's own UI.
- **Parity:** the 11 GitOps routes are now covered and their allowlist entries are removed.

## Phase D — Retire Control's UI and `/classic`

- Control gains `CONTROL_UI=disabled|enabled`, defaulting to **disabled** from the release after Phases A–C ship.
  - When disabled, Control serves no static UI. `/` returns a small page saying "Incus Control is running as the Anvilonix backend. Open the dashboard at `<DASHBOARD_URL>`", where `DASHBOARD_URL` is optional.
  - All `/api/*`, WebSocket and `/metrics` routes are unchanged.
  - `enabled` remains for one release as an escape hatch, then the UI is deleted (`incus-control/public/` is about 1.2 MB).
- The Dashboard removes `/classic/` and its links. Requests to `/classic/*` redirect to `/workspace/`.
- Login stays Control's identity. Dashboard sign-in already uses Control's auth API, so there is no change.
- The Control README, `GETTING_STARTED_CHECKLIST.md` and the Ansible/deploy docs are updated, and the CHANGELOG has an operational-impact note.

**Status (2026-11-18):** deployed (Control 0.2.0-alpha.59, Dashboard 0.21.0). Verified on docker-host: Control's `/` serves the backend page, `/app.js` returns 404, and the Dashboard's `/classic/` returns 301 to `/workspace/`. The UI is deleted after one more release. Changes from the plan above:
- **Voice:** nothing left to delete. Control's voice input and output were already removed (commit `6d8ae86`), with no voice-only routes or settings left.
- **Control-UI-only routes stay for one release.** The overview, form schemas, backup status and diagnostic tickets serve only Control's UI, but `CONTROL_UI=enabled` still needs them. They go when `incus-control/public/` is deleted.
- **`/lib` static serving is fixed and gated.** It had been registered inside the error handler, so it only took effect after an error. It is now registered with the UI, and only while `CONTROL_UI=enabled`.
- **The Dashboard drops Incus Control as a linked app.** No "Open management" or "Advanced tools" links, and no `CONTROL_PUBLIC_URL` / `SSO_CONTROL_SECRET` (Control never had the SSO client). `CONTROL_PUBLIC_URL` is still read as a fallback for `INCUS_CONTROL_URL`.
- **The classic overview's files are deleted** (`public/index.html`, `app.js`, `style.css`). `/classic` and `/classic/*` redirect (301) to `/workspace/`.
- **Docs:** Control's README and `GETTING_STARTED_CHECKLIST.md` now point at the Dashboard, as does the deploy port-map note. Control's CHANGELOG stopped at alpha.38, so the operational note is the ROADMAP entry instead.

**UI deleted (2026-11-19, Control 0.2.0-alpha.63).** `incus-control/public/` now holds only
the shared palette and the generated `build-info.json`. Server-side modules that lived there
moved to `incus-control/shared/` (topology graph and alert context, which the Dashboard
copies; cloud-init presets). Removed with it: `CONTROL_UI` (an old `enabled` value logs a
warning), the UI-only routes (overview, form schemas, backup status, dashboard snapshot,
diagnostic tickets, refresh-fingerprint, template-spec, net-config/NICs, disk, snapshot
schedule and metadata, image prune, instance monitoring detail, maintenance plan),
`ANVILONIX_PUBLIC_URL`, Control's browser tests and their CI job. The maintenance review
token path (`maintenance-action-review`) stays: it is an API safety check, not UI code.

## Phase E — One install

- New `deploy/anvilonix/compose.yml` bundle:
  - Control and Dashboard are required.
  - Backups, Monitoring and Deploy are optional Compose profiles.
  - Everything shares the internal `anvilonix-net` network.
  - **Control publishes no host port by default.** Only the Dashboard is published. Prometheus `/metrics` access is opt-in through a profile or published port.
- `deploy/anvilonix/init.sh` (idempotent):
  - Generates `SESSION_SECRET`, `BACKUP_SECRET` and the integration tokens into `.env` with mode 0600.
  - Never overwrites existing values.
  - Prints Control's client certificate fingerprint for trusting on Incus.
- Versions are pinned together (the existing coordinated pinned rollouts in `deploy/ci`). A bundle version maps to one tested set of image tags.

**Status (2026-11-18):** implemented in `deploy/anvilonix/`, not yet used on docker-host. Changes from the plan above:
- **Profiles:** Backups, Monitoring, Deploy and **Hosts** (host-updates step 4).
- **No shared `env_file`:** each service gets only its own settings, through `environment:`. One `.env` holds every app's secret under its own name (`CONTROL_SESSION_SECRET`, `DASHBOARD_SESSION_SECRET` and so on).
- **`init.sh` also writes `COMPOSE_PROFILES`** and the internal addresses of the chosen apps. The Dashboard and Control link only apps that run, so an app you don't run isn't reported as unavailable. `none` turns them all off; no arguments keeps the current choice.
- **`init.sh` creates Control's client certificate** (ECDSA P-384, `data/control/tls/`) when missing and prints its fingerprint. It also creates `anvilonix-net`, which stays external so other projects (the Gateway) can join it.
- **No Control config file:** its defaults already point at `data/tls`.
- **Ports:** `compose.ports.yml` optionally publishes Control (`/metrics`) and the optional apps' pages, bound to `127.0.0.1` by default.
- **Pinned set:** tags are fixed in `compose.yml`, not overridable, and the new CI job `test:anvilonix-bundle` fails when a pin differs from an app's released version. Each release must bump the bundle in the same commit.
- **Bundle or per-app layout, never both on one host.** They share container names. docker-host keeps its per-app layout for now.
- **Validated:** the real images were started locally with the backups and hosts profiles. All four services were healthy, first-run setup worked through the Dashboard, and the Dashboard reported Backups and Hosts connected. Control published no port but answered on `anvilonix-net`, and the ports overlay published `/metrics` on `127.0.0.1`.

**Moving docker-host (2026-11-19):** `deploy/anvilonix/migrate.py` moves a per-app host
into the bundle in place: a generated `compose.override.yml` keeps the existing data,
volumes, ports and settings, `.env` takes the secrets from the running containers, and
`apply` rolls back on its own if the bundle is not healthy. The GitOps poller also
watches `deploy/anvilonix`, so releases deploy from the bundle pins.

## Phase F — Guided first run

**Status (2026-11-18):** built. Control serves its public client certificate at
`GET /api/client-certificate` (admin); the Dashboard shows the steps below on the overview
while no connection exists, then a dismissible checklist. See
`anvilonix-dashboard/docs/first-run.md`.

When the Dashboard detects **no Incus connection registered**, an administrator
sees a first-run flow instead of an empty overview:

1. **Trust Control's client certificate on Incus.** Show the certificate and the exact `incus config trust add-certificate` command, with a copy button.
2. **Register the server.** Enter the URL, then independently verify the SHA-256 fingerprint. This is the existing registration flow, and it never auto-trusts.
3. **Connection check.** Run Connection Doctor, which already exists.
4. **Optional integrations.** Link Backups and Monitoring if their profiles are running; their status is detected through the existing integration health checks.
5. **Suggested next steps:** declare services, review backup coverage, run a first restore drill, and view N-1 readiness.

**First administrator (delivered 2026-11-17).** Before this change, the first user
could only be created with `bin/init.js` on the command line. Now, while Control has
no users, the Dashboard's sign-in page shows a **Create the first administrator**
form. It is protected by a one-time setup token that Control logs and writes to
`<data>/setup-token`. Alternatively, `INITIAL_ADMIN_USERNAME` with
`INITIAL_ADMIN_PASSWORD_FILE` creates the account at startup. Neither path depends
on Control's UI. The first-run flow above starts after this sign-in.

## Testing

- Parity script: unit tests on fixture route files, and CI wiring.
- Jarvis port:
  - SSE proxy (streaming, abort, idle timeout, error mid-stream).
  - Approval through the Dashboard with the same session.
  - Refusal for a different session.
  - Policy-disabled tools.
  - Markdown renderer XSS cases.
  - Browser tests for chat and proposals.
- GitOps port: browser tests for each tab, using a fake repo through Control mocks.
- Control `CONTROL_UI=disabled`: static routes are gone, APIs and WebSockets are unaffected, `/metrics` is unchanged.
- Bundle: `deploy/ci` smoke test that brings up the bundle with only the required services, runs `init.sh` twice (idempotent), and checks that sign-in and first run render.
- Live: run first-run on a fresh lab VM against a lab Incus server.

## Order and releases

A → B → C can ship incrementally, because each adds Dashboard features without
removing anything. D ships after A–C are live and used for at least one release. E
and F can be developed in parallel with B and C. E ships with D.

## Open questions

1. ~~Control first-user bootstrap~~: resolved. It was CLI-only; token and settings paths were added (see Phase F).
2. Once Control has no UI, should Control's own login page and session handling for browsers be removed, or kept for the API?
