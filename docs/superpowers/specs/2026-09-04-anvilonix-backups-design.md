# Anvilonix Backups — Design

**Date:** 2026-09-04
**Status:** Approved (design)
**App:** `anvilonix-backups/` (new top-level project in this repo)
**Relationship to Incus Control:** extraction + supersession of `incus-control`'s
existing Backups & Retention sub-project (see
`2026-07-29-incus-control-backups-retention-design.md`), generalized to a second
source type and given first-class restore.

## Summary

A standalone backup server for the homelab, in the shape Proxmox VE/Proxmox Backup
Server already split: the hypervisor (Incus) keeps its own fast, on-host
**snapshots**; Anvilonix is the separate service that exports full, portable
**backups** off the host, retains them under policy, ships copies to remote
storage, and can restore them — for Incus instances (containers, VMs, and
Incus-managed OCI app containers alike) *and*, new in this project, containers on
standalone Docker Engine hosts.

Incus Control keeps snapshot management exactly as it is today (an on-host,
same-storage-pool operation that belongs next to day-to-day instance management).
Its existing backup/schedule/retention/target code is retired once Anvilonix
reaches parity (Phase 3) and Incus Control instead polls Anvilonix's status API
(Phase 6) to keep showing backup health on its own dashboard.

## Why

Proxmox VE's split works because the two halves have different failure domains
and different audiences: a snapshot is worthless if the host's storage dies with
it; a backup only matters if it *doesn't* share that failure domain. Bundling the
backup half inside Incus Control coupled it to that app's release cycle, its UI
shell, and its single-cluster assumption — and gave it no way to also cover
Docker Engine hosts, which aren't Incus servers and were out of scope entirely.
Splitting it out:

- lets Anvilonix ship, restart, and scale independently of Incus Control;
- gives it a source-agnostic core (Incus *and* Docker are just two collector
  plugins over the same store/retention/target pipeline);
- makes restore a first-class feature instead of a deferred non-goal, which it
  was in the original design (*"No restore-from-remote wizard"*);
- keeps the size and blast radius of Incus Control down, per the original
  motivation for this conversation.

## Architecture

```
┌─────────────┐   mTLS    ┌──────────────────┐        ┌─────────────────┐
│ Incus server │◄─────────┤                  │        │  local disk /   │
└─────────────┘           │  Anvilonix       ├───────►│  S3 / SFTP       │
┌─────────────┐   mTLS    │  Backups         │        │  (storage        │
│ Docker host  │◄─────────┤                  │        │   targets)       │
└─────────────┘           └──────┬───────────┘        └─────────────────┘
                                  │
                                  │ status/health API (polled, read-only)
                                  ▼
                          ┌──────────────────┐
                          │  Incus Control    │
                          │  dashboard        │
                          └──────────────────┘
```

- **Sources** are the systems Anvilonix backs up: Incus servers and Docker Engine
  hosts, both reached over their own **mTLS** remote API — the same trust model
  Incus Control already uses for Incus, and one Docker Engine's remote API
  supports natively (`dockerd --tlsverify`). Anvilonix owns its own source
  registry and its own pinned certs; it does not read Incus Control's server list.
- **Collectors** are a small plugin interface per source type —
  `{ testConnection, listResources, createBackup, exportStream, restore }` —
  so the store/retention/target/scheduler core never branches on source type.
  - *Incus collector*: `POST/GET/DELETE /1.0/instances/{name}/backups` and the
    pinned export stream — a near-verbatim port of Incus Control's existing
    `incusClient`/`incusTransport`. Containers, VMs, and OCI app containers are
    all "instances" to this API, so no extra branching is needed for OCI.
  - *Docker collector* (Phase 5): container config via `docker inspect`, each
    named volume's data via a short-lived helper container streaming a tar, and
    optionally the image itself (`docker save`) when it isn't a plain re-pullable
    tag. Docker Engine has no native "backup" primitive, so this is genuinely new
    code, not a port.
- **Store** (`lib/*Store.js`, atomic JSON on a PVC — the same pattern Incus
  Control's `operationalStore`/`backupStore` already use): sources, schedules,
  run history, storage targets. A dedicated, larger PVC (or a mounted NFS share)
  holds the `local` storage target's actual backup blobs, separate from the small
  state-JSON volume.
- **Storage targets**: `local` (a mounted directory — the default, first-class
  target, since most homelab users have a NAS/large-disk mount before they have
  S3 or SFTP set up), `s3`, `sftp` — the latter two are direct ports of Incus
  Control's uploader interface and implementations.
- **Scheduler**: single in-pod cron-like loop, `replicas: 1` + `strategy:
  Recreate` — identical reasoning to Incus Control's (no leader election needed).
- **Restore** (new): pushes a stored backup back to a source. Incus: import via
  Incus's own instance-from-backup endpoint. Docker: recreate volumes from the
  stored tar, `docker load` the image if one was bundled, recreate and start the
  container from the stored inspect-derived spec. Defaults to restoring onto the
  same source it came from; restore-to-a-different-source is a Phase 4 stretch
  goal, not a v1 requirement.
- **Status API**: a small, read-only, token-authenticated endpoint
  (`GET /api/status`) summarizing last-run/failure state per source/resource and
  storage used — polled by Incus Control (Phase 6) the same way Incus Control
  already polls Incus servers themselves. This is what avoids re-building
  alerting/metrics/Jarvis inside Anvilonix: it publishes state, the existing
  dashboard displays it.

## Phases

Each phase is working, testable software on its own and gets its own plan,
review, and deploy.

### Phase 1 — Project bootstrap, Incus collector, local storage

The MVP: stand up the project, authenticate, register an Incus server as a
source, back up one of its instances on demand, and retrieve that backup later
from durable local storage. Deliberately combines what the original Incus
Control design split across "Phase 1 (lifecycle)" and "Phase 3 (targets)",
because a backup that only exists as a one-time download isn't durable — and
durability is this project's entire purpose from day one.

- Single-admin session auth, ported near-verbatim from Incus Control's
  `auth/auth.js` / `lib/userStore.js` / `bin/init.js` (proven code, its own
  existing test coverage — re-derived here, not re-designed).
- `lib/sourceStore.js`: Incus sources only in Phase 1 — `{id, name, type:'incus',
  apiUrl, fingerprint, clientCertEnc, clientKeyEnc}`, credentials encrypted with
  `lib/secretBox.js` (ported verbatim) under a new `ANVILONIX_SECRET`.
- `lib/incusClient.js` / `lib/incusTransport.js`: trimmed port — connectivity
  test, `createBackup`/`listBackups`/`getBackup`/`deleteBackup`, pinned export
  stream.
- `lib/backup.js`: verbatim port (naming, validation, spec-building,
  normalization — pure, already proven).
- `lib/storageTargets/local.js`: new — `{upload(stream,key), list(prefix),
  remove(key), test()}` against a mounted directory, matching the same interface
  Phase 3 extends to S3/SFTP.
- Routes: source CRUD (admin), on-demand backup create/list/delete (operator),
  download (operator, streamed from the local target — not re-fetched from the
  source every time).
- UI: a source list, a per-source resource/backups view, create-now + download +
  delete.

### Phase 2 — Scheduler + retention

Direct generalization of Incus Control's existing `backupSchedule.js` /
`backupRetention.js` / `backupScheduler.js` — pure logic ports essentially
unchanged, re-keyed from `serverId/instance` to `sourceId/resourceType/resource`
so the same schedule shape covers Incus and (later) Docker resources uniformly.

### Phase 3 — Remote targets: S3 + SFTP

Port of `lib/backupTargets/{s3,sftp}.js` and the target-management routes,
unchanged in mechanism. This is the point at which Anvilonix reaches parity with
what Incus Control's backup feature already did — and where that code gets
retired from Incus Control.

### Phase 4 — Restore

New. `collector.restore(source, resource, backupRef)` per collector type. Incus:
stream the stored tarball to Incus's instance-from-backup import endpoint,
poll the resulting async operation like every other Incus write. Docker: recreate
volumes, untar data in, `docker load` the image if bundled, recreate the
container from the stored config, start it. UI: a Restore action per stored
backup, with an explicit confirmation naming exactly what will be
overwritten/recreated.

### Phase 5 — Docker collector

`lib/dockerClient.js`: mTLS remote Docker Engine API client — `testConnection`,
`listContainers`, `inspectContainer`. `lib/dockerBackup.js`: orchestrates a
helper container per named volume to stream a tar of its contents, an optional
`docker save` of the image, and packages inspect JSON + volume tars + optional
image into one archive using the same on-disk backup-record shape Incus backups
use, so the store/retention/target/restore/UI code needs no source-type
branching beyond the collector boundary.

### Phase 6 — Status API + Incus Control integration

`GET /api/status` (token-gated) on Anvilonix. On the Incus Control side (a small
change in that repo, not this one): a read-only "Backup Server" panel that polls
it, and retirement of Incus Control's now-superseded backup UI/routes/scheduler
in favor of linking to Anvilonix.

## Security

- Source credentials (Incus client cert/key, Docker client cert/key) and remote
  storage-target secrets are encrypted at rest (AES-256-GCM, `secretBox`) under
  `ANVILONIX_SECRET` (K8s Secret, same pattern as Incus Control's
  `SESSION_SECRET`/`BACKUP_SECRET`). Secrets are write-only over the API — never
  returned, responses show `{configured:true}`.
- Server/host identity is pinned by fingerprint (Incus) / CA+cert (Docker) at
  registration time, same MITM protection Incus Control already relies on.
- The status API is separately token-gated (not the admin session cookie), since
  it's meant to be called machine-to-machine by Incus Control.
- Backup **create/delete/restore/download** and source/target management are
  operator/admin-gated respectively, mirroring Incus Control's existing role
  split.
- No encryption of backup *contents* beyond what the storage target itself
  provides (S3 HTTPS, SFTP transport, local disk) — same stance Incus Control's
  design took.

## Data & deployment

- New top-level `anvilonix-backups/` project in this repo, same shape as
  `incus-control/`: `Dockerfile` (node:22-bookworm-slim; no extra system
  packages needed — the Docker collector talks to the remote Engine API over
  TLS, never a local `docker` binary), `docker-compose.yml` for a standalone
  path, `k8s/anvilonix-backups/` manifests (namespace, configmap, two PVCs —
  a small one for state JSON, a larger one for the `local` storage target's
  blobs — deployment, service), and a new `argocd/applications.yaml` entry.
- State: `data/sources.json`, `data/schedules.json` (or one combined store,
  decided at Phase 1 plan time), `data/targets.json`, `data/runs.json` — same
  atomic-write-on-PVC discipline as every existing store in this repo.
- Standard GitOps deploy per phase: build/push `anvilonix-backups:vN`, bump
  `k8s/anvilonix-backups/deployment.yaml`, push `main`.

## Testing

- Pure logic (`backup.js`, `backupSchedule.js`, `backupRetention.js`,
  `secretBox.js`, collector-independent helpers) unit-tested with `node --test`,
  largely reusing existing test cases from Incus Control's suite as a starting
  point.
- Routes via `supertest` against fake collectors and fake uploaders/targets — no
  real Incus, Docker, S3, or SSH in tests, same discipline as Incus Control.
- Scheduler tested with an injected clock and a fake `runBackup`.
- Docker collector's volume tar/untar and restore paths get their own fake
  Docker Engine API test double (Phase 5 plan detail) — never a real Docker
  daemon in CI.

## Non-goals (v1)

- No whole-source (all-instances-at-once) bundled backup — schedules stay
  per-resource, same as Incus Control's design.
- No encryption of backup contents itself.
- No multi-replica scheduler / distributed locking (`replicas` stays 1).
- No cron-expression UI — presets only (hourly/daily/weekly), same as Incus
  Control's.
- No restore-to-a-different-source in v1 (Phase 4 ships same-source restore
  only; cross-source is a later stretch goal).
- No Jarvis/AI integration inside Anvilonix itself — that stays Incus Control's
  job, fed by the Phase 6 status API.
