# Incus Control — Image Browser Design Spec

**Date:** 2026-07-23
**Status:** Approved design → ready for implementation plan
**App:** `incus-control/` (additive feature on the live app; current image `:v4`)
**Base:** `docs/superpowers/specs/2026-07-22-incus-control-panel-design.md` (Phase 1, deployed)

## Context

Phase 1 ships instance creation via a dialog where the user **types** an image alias (e.g. `debian/12`) that is pulled from the `images:` simplestreams remote. There is no way to discover what images exist. This feature adds a **browsable image catalog** — both the remote `images.linuxcontainers.org` catalog and the images already cached **locally** on the selected Incus server — and lets the user pick one to pre-fill the create dialog.

Incus exposes no REST endpoint to list a *remote's* images (the CLI fetches simplestreams client-side), so the panel backend fetches and parses the simplestreams catalog itself. The app pod's internet egress to `images.linuxcontainers.org` is confirmed working.

## Goals

- A **"Browse images"** action opening an in-app modal with **Remote** and **Local** tabs.
- Remote rows show which instance **types** (container / VM) each image supports; arch-filtered to the selected server so only runnable images appear.
- Selecting an image **pre-fills the existing create dialog** (alias/fingerprint + type); the user still sets name/CPU/memory/disk.
- Read-only, authenticated; no new privileged surface.

## Non-Goals

- No image deletion, import, copy, or caching management.
- No multi-remote picker (single default remote, URL stays configurable).
- No change to the manual "type an alias" create path (kept working).

## Architecture

### Backend

**`lib/simplestreams.js`** — remote catalog fetch + parse.
- `parseRemoteImages(imagesJson, { arch })` — **pure, unit-tested**. Maps `imagesJson.products` to a trimmed list `{ alias, os, release, variant, container, vm }`:
  - `alias` = first entry of the product's `aliases` (comma-separated) — e.g. `debian/12`.
  - `os` = `product.os`, `release` = `product.release_title || product.release`, `variant` = `product.variant`.
  - `container` = latest version has an item whose `ftype` ∈ {`squashfs`, `root.tar.xz`}.
  - `vm` = latest version has an item whose `ftype` ∈ {`disk-kvm.img`, `disk1.img`, `disk.qcow2`}.
  - Include only products whose `arch` equals the requested `arch`; drop products with neither type available.
  - "latest version" = the entry in `product.versions` with the lexically greatest key (dates sort correctly).
- `fetchRemoteImages({ imageServer, arch, fetchFn })` — fetches `${imageServer}/streams/v1/images.json` via `fetchFn` (injectable; defaults to global `fetch`), calls `parseRemoteImages`. In-memory cache keyed by `imageServer` with a 10-minute TTL (catalog is large and slow-moving). Cache is bypassable for tests by injecting `fetchFn`.

**`lib/incusClient.js`** — add `listImages()` → `GET /1.0/images?recursion=1` (returns the raw Incus image array).

**`lib/imageNormalize.js`** — `normalizeLocalImage(img)` — **pure, unit-tested**. Maps a raw Incus image to `{ alias, os, release, arch, type, fingerprint, description }`:
  - `alias` = `img.aliases?.[0]?.name` || `img.fingerprint.slice(0,12)`.
  - `os`/`release`/`description` from `img.properties` (`os`, `release`, `description`).
  - `arch` = `img.architecture`; `type` = `img.type` (`container` | `virtual-machine`); `fingerprint` = `img.fingerprint`.

**Arch mapping** (`lib/archMap.js`, pure): Incus reports kernel arches; simplestreams uses Debian names. `incusArchToSimplestreams(a)`:
`x86_64→amd64`, `aarch64→arm64`, `armv7l→armhf`, `i686→i386`, `ppc64le→ppc64el`, `s390x→s390x`, `riscv64→riscv64`; unknown → returned unchanged. The server's native arch is `serverInfo().environment.architectures[0]`.

**`routes/images.js`** (both authed; read-only):
- `GET /api/servers/:serverId/images/remote` → resolve client via `clientFactory`, `serverInfo()` for arch, `fetchRemoteImages(...)` arch-filtered → JSON list.
- `GET /api/servers/:serverId/images/local` → `client.listImages()` → `normalizeLocalImage` each → JSON list.
- Both use the same `clientFor(req, res)` 404-sentinel pattern as `routes/instances.js` (unknown server → 404).
- Injected dependencies: `getServerStore`, `clientFactory`, and `fetchRemoteImages` (so route tests use fakes, no network).

**`routes/instances.js` — `buildCreateSpec` change**: if `body.imageFingerprint` is set, `source = { type: 'image', fingerprint: body.imageFingerprint }` (local, no server); else the existing remote `{ type:'image', alias: body.image, server: body.imageServer || 'https://images.linuxcontainers.org', protocol:'simplestreams' }`. Create validation: require `body.image` **or** `body.imageFingerprint` (currently requires `image`).

### Frontend (`public/`)

- **"Browse images"** button (operator+, `op-only`) in the header next to "New instance".
- **`#images-dialog`** modal: Remote/Local tabs, a search `<input>` (filters os/release/alias, client-side), a type filter (All/Container/VM), and a results `<table>`.
  - Remote rows: columns OS, Release, Variant, Type badges; action cell has **Use as Container** and/or **Use as VM** buttons (only for available types).
  - Local rows: columns Alias, OS, Release, Type; one **Use** button.
- Picking an image sets a module-level `selectedImage`:
  - remote → `{ kind:'remote', alias, server, type }`
  - local → `{ kind:'local', fingerprint, type }`
  then closes the images modal, pre-fills the create dialog (`#c-image` = alias/fingerprint display, `#c-type` = type), and opens it.
- Create submit builds the body from `selectedImage`: local → `imageFingerprint` + `type`; remote → `image` (alias) + `imageServer` + `type`; manual (no `selectedImage`) → `image` from the text field as today. `selectedImage` is cleared after submit/cancel.

## Data shapes

Remote image: `{ alias, os, release, variant, container: boolean, vm: boolean }`
Local image: `{ alias, os, release, arch, type, fingerprint, description }`
Create body additions: `imageFingerprint?: string` (local); `image?`, `imageServer?`, `type` unchanged.

## Security & Testing

- All new routes are `GET`, behind `/api` `requireAuth`; no role-gating needed (read-only discovery). Create remains operator-gated.
- No secrets involved; egress only to the public image server. Remote URL configurable via `body`/config default.
- **Tests** (`node --test`):
  - `parseRemoteImages` against a small `images.json` fixture: alias extraction, container/VM detection from `ftype`, arch filter, drop-neither-type.
  - `normalizeLocalImage` for alias fallback + field mapping.
  - `incusArchToSimplestreams` mapping table.
  - `routes/images.js` remote + local via injected fake `clientFactory` and fake `fetchRemoteImages` (unknown server → 404; happy path shapes).
  - `buildCreateSpec` local-fingerprint path (source has `fingerprint`, no `server`) and unchanged remote path; create route accepts `imageFingerprint` without `image`.
  - Static test asserts the `browse-images` button + `images-dialog` markup present.

## Deployment

- No new k8s resources. Rebuild image, bump tag `:v4 → :v5`, update `k8s/incus-control/deployment.yaml`, commit, ArgoCD syncs (Recreate strategy).

## Open questions / follow-ups

- Remote catalog cache is per-pod in-memory (fine for single replica); revisit if replicas > 1.
- Later: local-image delete/import, multi-remote registry, "already cached" badge on remote rows.
