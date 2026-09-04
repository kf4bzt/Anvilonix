# Phase 7 — Instance inventory (list VMs/containers/OCI containers by host)

Follow-on requested after Phase 6 shipped: right now Anvilonix has no way to
discover what's actually running on a registered source — every workflow
requires already knowing an instance's exact name. This phase adds a live,
read-only inventory: for each registered source, list its VMs/containers
(Incus) or OCI containers (Docker), tagged with which source ("host") each
one is on.

`lib/incusClient.js`'s `listInstances()` and `lib/dockerClient.js`'s
`listContainers()` already exist (built in earlier phases) and are currently
unused anywhere in the app — this phase is mostly wiring them up.

Same TDD conventions as every prior phase: failing test, verify it fails,
implement, verify it passes, full suite, `node --check`, commit, push, one
task at a time.

## Design decisions

- **Live query, not cached.** Consistent with how the rest of the app works
  (no polling loop anywhere except the backup scheduler) — a "Refresh"
  button re-queries on demand.
- **One aggregated endpoint, not one call per source.** `GET /api/instances`
  fans out to every registered source in parallel and returns one combined
  response, so the UI needs a single fetch. Mirrors incus-control's
  `/api/overview` pattern: **one unreachable source must never break the
  whole list** — each source's entry carries its own `reachable`/`error`,
  same as that route's per-server fault isolation.
- **Normalize to a common shape**, not each backend's raw response:
  `{name, type, status, member}`. `type` is `'container'`/`'virtual-machine'`
  for Incus, `'docker'` for Docker sources. `member` is the Incus cluster
  member the instance is actually running on (from `location`) when the
  source is clustered, empty otherwise — the *source* itself already answers
  "which host" at the top level (its registered name), `member` is the
  finer-grained answer for a clustered source specifically.
- **Session-auth like the sources list**, not the token-gated status API —
  this is for the logged-in UI, not machine-to-machine polling.
- **UI convenience**: clicking a listed instance selects its source and
  fills the "Load backups" instance field, since the whole point is removing
  the need to already know an instance's name.

## Task 1: `lib/instanceList.js` — pure normalizers

**Files:** Create `lib/instanceList.js`; Test: `test/instanceList.test.js`

- [ ] **Step 1: Write the failing test.** `normalizeIncusInstance(inst)` —
maps `{name, type, status, location}` → `{name, type, status, member}`,
`member` empty when `location` is `'none'`/absent. `normalizeDockerContainer(c)`
— maps Docker's `{Names: ['/web-01'], State, Image}` → `{name: 'web-01',
type: 'docker', status, image}`, stripping the leading slash Docker always
puts on container names.
- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

## Task 2: `GET /api/instances`

**Files:** Create `routes/instances.js`; wire into `server.js`; Test:
`test/routes-instances.test.js`

- [ ] **Step 1: Write the failing test** — two sources (one Incus, one
Docker) via fake client factories, assert the combined response shape and
that one source's client throwing doesn't drop the other source's results
(fault isolation, same as Task 1's design decision).
- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement**, reusing the same credential-decrypt-then-
build-client pattern `routes/backups.js`'s `clientFor` already established,
factory chosen by `source.type` exactly like the existing dispatch.
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

## Task 3: UI — Instances section

**Files:** Modify `public/index.html`, `public/app.js`; Test: extend
`test/public-app.test.js`

- [ ] **Step 1:** Add `#instances-section` between Sources and Backups: a
table (Host / Name / Type / Status) and a Refresh button.
- [ ] **Step 2:** `loadInstances()` populates it on page load (like
`loadSources()`); a row click selects that source and fills the "Load
backups" instance field.
- [ ] **Step 3:** String-assertion test for the wiring, run, commit.

## Task 4: Deploy + live verify

- [ ] Full suite green, build/push next `vN`, bump `k8s/anvilonix-backups/
deployment.yaml` (3 places), push, ArgoCD hard-refresh, poll for `1/1
Running`.
- [ ] Live check against the real registered sources (Incus Cluster,
gitlab-runner-docker) via port-forward + a temporary session, same pattern
as every prior live check this session.
