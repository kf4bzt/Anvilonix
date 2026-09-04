# Phase 8 — Link from incus-control to Anvilonix's own UI

Closes a gap left open at the end of Phase 6: the Backup Server panel shows
Anvilonix's *data* but never actually links to Anvilonix's *UI* — because
Anvilonix's service was never exposed on the network in the first place
(`ClusterIP` only, reachable so far only via `kubectl port-forward`).
Confirmed with the user: expose it the same way incus-control already is
(`LoadBalancer`, no pinned IP — MetalLB assigns one, same as incus-control).

## Design decisions

- **Two separate URLs, never conflated.** `ANVILONIX_URL` (existing, Phase
  6) is the in-cluster DNS address incus-control's *server* uses for its own
  API calls — never resolvable from a browser. A new `ANVILONIX_PUBLIC_URL`
  is the LAN address a *person* opens in their browser. Adding a link using
  the wrong one silently produces a dead link.
- **The link is included even when Anvilonix is unreachable.** That's
  precisely when a human most wants to go look directly — `publicUrl` is
  static config, not live status, so it never depends on the same
  `fetchAnvilonixStatus` call that can fail.

## Task 1: Expose Anvilonix Backups on the network

- [ ] `k8s/anvilonix-backups/service.yaml`: `type: ClusterIP` → `LoadBalancer`
(drop the now-stale comment about port-forwarding), matching
`k8s/incus-control/service.yaml`'s shape exactly — no pinned IP.
- [ ] Push, ArgoCD hard-refresh, poll for the assigned external IP.

## Task 2: Link in the Backup Server panel

**Files:** Modify `incus-control/routes/backupStatus.js`, `server.js`,
`public/app.js`; Test: extend `test/backup-status-api.test.js`,
`test/fleet-ui.test.js`

- [ ] **Step 1: Write the failing test.** `GET /api/backup-status` includes
`publicUrl` from a new `ANVILONIX_PUBLIC_URL`-backed param, present even
when `fetchAnvilonixStatus` returns null (unreachable). UI test: the panel
renders a link using `status.publicUrl` when set.
- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement** — `getAnvilonixPublicUrl` param threaded the
same way `getAnvilonixUrl`/`getAnvilonixStatusToken` already are; the panel
renders "Open Anvilonix Backups →" linking to it, `target="_blank"`.
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

## Task 3: Deploy + live verify

- [ ] Full suite green, build/push incus-control `vN+1`, bump
`k8s/incus-control/deployment.yaml` with the new `ANVILONIX_PUBLIC_URL` env
var set to the LAN IP Task 1 assigned, push, ArgoCD hard-refresh, poll.
- [ ] Live check: confirm the link appears and actually opens Anvilonix's
real login page from a browser on the LAN.
