# Incus Control — Cluster Safety: Evacuate Guard + Recovery Runbook

**Date:** 2026-07-29
**Status:** Approved (design)
**App:** `incus-control/`

## Background

A live incident exposed two gaps in the cluster tooling. An operator, from the
control panel, evacuated the **only** member of a single-node cluster and then
deleted the environment entry. The Incus host ended up with its clustered
database (cowsql) reporting **`no available cowsql leader`**: every API call
hung, `systemctl stop incus` hung (the daemon was blocked on the dead DB), and
the panel could not reach the environment at all. Recovery required host-level,
daemon-stopped surgery over SSH — force-kill the daemon, back up the database,
`incus admin cluster recover-from-quorum-loss`, restart, `incus cluster restore`.

Two lessons:

1. **Prevention** — the panel let a single click take an action that can strand
   the sole cluster member with nowhere to migrate to.
2. **Recovery** — once the environment went dark there was no in-app guidance;
   the operator had to already know the cowsql recovery dance.

## Framing constraint (drives the whole design)

When the failure is `no available cowsql leader`, **the Incus REST API is down**,
so the control panel cannot reach it. An in-app "Recover" button therefore
**cannot** run `recover-from-quorum-loss` — that is a host-level, daemon-stopped
operation. What the app *can* do:

- **Prevent** the dangerous action client-side, before it is sent.
- **Guide** recovery with **static** content that renders from the (healthy)
  panel pod even while the target Incus host is unreachable.

No new code reaches into a broken Incus. No SSH, no host execution from the app.

## Goal

Make it hard to strand the cluster from the panel, and easy to recover when an
environment goes dark.

---

## Prong A — Evacuate guard (prevention)

### A1. Per-member `available` flag (server, tested)

`lib/clusterView.js` `normalizeMember` gains a tested boolean `available`,
derived from the member's status string:

- `available: true` when `status === 'Online'`.
- `available: false` for everything else (`Evacuated`, `Offline`, `Unknown`, …).

Case-insensitive compare on the trimmed status. This is the single source of
truth for "can this member currently take workloads," and it is unit-tested in
`test/clusterView.test.js` (or the existing normalizeMember test file).

`routes/cluster.js` already runs members through `normalizeMember`, so the flag
flows to the client with no route change.

### A2. Client-side typed-confirm on the last available member

In `public/app.js`, `memberAction(member, action)` (currently a plain
`confirm()`) is extended so that when `action === 'evacuate'` **and** evacuating
this member would drop the available-member count to zero, it routes to a
**typed-confirm dialog** instead of the plain confirm.

"Would drop to zero" = of the members currently `available`, this member is the
last one (`clusterMembers.filter(m => m.available).length <= 1 && thisMemberIsAvailable`).
The single-member cluster is the common case and is covered by this rule.

Dialog copy:

```
⚠  Evacuate '<member>' — the only available cluster member

This stops every instance on this member. There is no other member to
migrate them to, and the panel may lose contact with this environment
until you restore it.

Type the member name to confirm:  [__________]
                         [ Cancel ]  [ Evacuate ]
```

- Implemented as a `<dialog>` in `index.html` (matching the existing
  `showModal()`/`close()` pattern used by the recovery-restore dialog).
- The **Evacuate** button stays disabled until the typed input exactly matches
  the member name.
- On confirm, the existing evacuate request fires unchanged
  (`POST /api/servers/:id/cluster/members/:member/evacuate`).
- Normal evacuates (other members still available) keep the current plain
  `confirm()` — no added friction where it isn't warranted.

The server route stays permissive: evacuating the sole member is a legitimate
maintenance operation, so this is a UX gate, not a block.

---

## Prong B — Recovery runbook (guided recovery)

### B1. Static recovery panel

A **"Cluster recovery"** panel rendered entirely from static content in
`public/app.js` / `index.html`. It reproduces the incident runbook as ordered,
copy-pasteable steps, package paths primary with snap paths noted inline:

1. **Diagnose** — `sudo journalctl -u incus -n 80 --no-pager`; the tell-tale
   line is `no available cowsql leader`.
2. **Force the daemon down** — `sudo systemctl kill --signal=SIGKILL incus.service`,
   `sudo systemctl stop incus.socket`, verify with `ps aux | grep -i incusd`,
   `sudo pkill -9 incusd` if needed.
3. **Back up the database** — `sudo cp -a /var/lib/incus/database /var/lib/incus/database.bak-$(date +%s)`
   (snap: `/var/snap/incus/common/incus/database`).
4. **Inspect + recover** — `sudo incus admin cluster list-database`, then
   `sudo incus admin cluster recover-from-quorum-loss`.
5. **Restart** — `sudo systemctl start incus.socket incus.service`, then
   `incus cluster list`.
6. **Un-evacuate** — `incus cluster restore <member>`, `incus start <name>`.

Each command block has a **copy button**. A short preamble states the framing
constraint: this is a host-level operation over SSH; the panel cannot do it for
you because the API is down. A caution notes: back up before
`recover-from-quorum-loss`, and confirm exact subcommands with
`incus admin cluster --help` for the installed Incus version.

The panel is static markup/text — it renders correctly even when the target
Incus host is unreachable, because it is served by the panel pod, not fetched
from Incus.

### B2. Two entry points

1. **Always-visible** — a "Cluster recovery" link/button in the cluster view
   header (`cluster-head`), so the runbook is discoverable *before* disaster.
2. **Auto-surfaced** — in the existing "could not reach this environment" error
   branch of `loadCluster()` (alongside the current Refresh-fingerprint button),
   add a "See recovery steps" affordance that opens the same panel.

Opening/closing the panel is local UI state (a `<dialog>` or a toggled section);
no navigation rebuild required.

---

## Files touched

- `lib/clusterView.js` — add tested `available` flag to normalized members.
- `test/clusterView.test.js` (or existing normalizeMember test) — unit tests for
  the `available` mapping across Online / Evacuated / Offline / Unknown.
- `public/app.js` — last-available detection + typed-confirm routing in
  `memberAction`; recovery panel render + open/close wiring + both entry points.
- `public/index.html` — `<dialog>` for the typed-confirm; markup for the recovery
  panel and its trigger(s).
- `public/styles.css` (if present) — minimal styling reused from existing dialog
  / panel classes.
- `test/cluster-safety.test.js` (new) — string-assertions on `app.js`/`index.html`
  for the guard and the runbook (the repo's established front-end test pattern):
  the typed-confirm dialog exists and is gated on the member name; the runbook
  contains the key commands (`recover-from-quorum-loss`,
  `systemctl kill --signal=SIGKILL`, `database.bak`, `cluster restore`).

## Testing

- **Unit (real logic):** `normalizeMember` `available` flag — Online → true;
  Evacuated/Offline/Unknown/empty → false; case/whitespace tolerance.
- **Front-end (string-assertion, existing pattern):** typed-confirm dialog markup
  and gating present; both recovery entry points wired; runbook command strings
  present with both package and snap paths.
- `node --test` full suite green; `node --check public/app.js server.js`.

## Non-goals (YAGNI)

- No SSH or host-command execution from the app.
- No app-driven `recover-from-quorum-loss` (impossible: API is down).
- No per-environment install-type config — one static runbook shows both variants.
- No deep auto-diagnosis beyond "environment unreachable"; the runbook's step 1
  tells the operator how to confirm the cowsql cause themselves.
- No change to the permissive server-side evacuate/restore routes.

## Deployment

Standard GitOps: build/push `192.168.1.156:5000/incus-control:v42`, bump
`k8s/incus-control/deployment.yaml`, push main; ArgoCD rolls it out.
