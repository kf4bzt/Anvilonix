# Incus Control — Image Lifecycle & Cleanup (design)

Date: 2026-07-28
Status: Approved (brainstorming). Second sub-project of Roadmap **Milestone 3 — Infrastructure Management (v0.4)**.

## Problem

The app can browse local and remote images but cannot remove them. Incus auto-caches
images pulled when creating instances from a remote alias; over time these accumulate
and consume storage with no way to reclaim it from the UI. This adds per-image deletion
and a one-click prune of cached, not-in-use images.

## Goals

- Delete an individual local image from the Image Center.
- One-click "Clean up cached images": remove all `cached` images not currently in use,
  reporting how many were removed, how much was freed, and how many were skipped.
- Surface size and last-used so an operator can see what is reclaimable.

## Non-goals

- No cross-referencing of instance base images to compute "in use" (Incus is the arbiter).
- No remote-image management (remote is a read-only catalog).
- No pruning of user-uploaded (non-`cached`) images — prune targets `cached` only.
- No scheduled/automatic cleanup (that is Milestone 4 territory).

## Decisions (from brainstorming)

1. **Scope:** per-image delete **plus** a one-click prune of cached, not-in-use images.
2. **In-use handling:** *rely on Incus.* Prune attempts each cached image and skips any
   Incus refuses (in use); individual delete surfaces Incus's error. No fingerprint
   cross-referencing.
3. **Role:** **admin** for delete and prune (matches resource-management CRUD). Browse
   GET routes stay any-authed.

## Architecture

### Backend

- **`lib/incusClient.js`** — add `deleteImage(fingerprint)` →
  `call('DELETE', '/1.0/images/${enc(fingerprint)}')`. The client already awaits Incus
  async operations, so an in-use failure throws an `Error` with `expose: true`.

- **`lib/imageNormalize.js`** — extend `normalizeLocalImage(img)` with:
  - `size`: `Number(img.size) || 0` (bytes)
  - `cached`: `Boolean(img.cached)`
  - `lastUsedAt`: `img.last_used_at` unless it is the Incus zero time
    (`0001-01-01T00:00:00Z`), in which case `''` (never used)
  - `uploadedAt`: `img.uploaded_at || ''`
  Existing fields (alias/os/release/arch/type/fingerprint/description) unchanged.

- **`lib/imagePrune.js`** (new, injected-client testable):
  `async function pruneCachedImages(client)`:
  1. `const images = await client.listImages();`
  2. For each image with `img.cached` truthy: `try { await client.deleteImage(img.fingerprint); removed++; freed += Number(img.size) || 0; } catch { skipped++; }`
  3. Return `{ removed, freed, skipped }`.
  Operates on raw Incus image objects (needs `cached`/`size`/`fingerprint`).

- **`routes/images.js`** — two new routes, both `requireRole('admin')`:
  - `DELETE /api/servers/:serverId/images/:fingerprint` — validate the fingerprint
    against `/^[a-f0-9]{6,64}$/i` (400 otherwise); `clientFor` 404 sentinel;
    `await c.deleteImage(fingerprint)`; respond `{ ok: true }`. An Incus in-use refusal
    propagates via `asyncHandler` → error middleware (surfaced verbatim).
  - `POST /api/servers/:serverId/images/prune` — `clientFor` 404 sentinel;
    `res.json(await pruneCachedImages(c))`.
  - Existing `images/remote` and `images/local` GET routes stay any-authed.

### Frontend (`public/app.js` — `renderImageCatalog`, + `public/index.html` if needed)

- **Local-images view of the Image Center** (`renderImageCatalog` when
  `imageCatalogSource === 'local'`):
  - Each row shows **size** (`fmtBytes`) and **last used** (formatted date, or "never"),
    and gains an admin-only **Delete** button.
  - A top-of-view admin-only **"Clean up cached images"** button.
- **Delete** (`deleteLocalImage(fingerprint)`): `confirm()` → `DELETE …/images/:fp` →
  success toast + reload the local catalog; on failure show the Incus message inline/toast.
- **Prune** (`pruneImages()`): `confirm()` → `POST …/images/prune` → toast
  `"${removed} removed · ${fmtBytes(freed)} freed · ${skipped} in use skipped"` → reload.
- Admin gating via the existing `.admin-only` class (API enforces regardless).
- Every interpolated value wrapped in `escapeHtml` (matches the center pattern).
- The browse dialog (`localRow`, create-instance picker) is unchanged — it keeps "Use".

## Data flow

```
admin clicks Delete on a local image
  → DELETE /api/servers/:id/images/:fingerprint (admin, hex-validated)
  → c.deleteImage → { ok } | Incus "in use" error (surfaced)
admin clicks Clean up cached images
  → POST /api/servers/:id/images/prune (admin)
  → pruneCachedImages: list → for each cached, try delete → {removed, freed, skipped}
  → toast summary → reload local catalog
```

## Error handling

- Invalid fingerprint → 400 (never reaches Incus).
- Unknown server → 404.
- Non-admin → 403.
- Incus in-use refusal on individual delete → surfaced verbatim (expose) via middleware.
- Prune never fails on an individual in-use image — it counts it as skipped and continues.

## Testing (TDD)

- **`test/imagePrune.test.js`** (fake client): images mixing `cached: true/false`; one
  cached delete throws (in use) → asserts `{ removed, freed, skipped }` counts and that
  non-cached images are never deleted.
- **`test/images-api.test.js`** (extend): DELETE image as admin calls `deleteImage` and
  returns `{ ok }`; 400 on a non-hex fingerprint; 404 unknown server; **viewer/operator
  → 403**; POST prune as admin returns the summary; non-admin prune → 403.
- **`test/imageNormalize.test.js`** (extend): `size`/`cached`/`lastUsedAt` mapping,
  including the zero-time → `''` case.
- **Image Center UI test** (markup/wiring): the prune button id, a per-row delete
  control, and `deleteLocalImage`/`pruneImages` present, admin-gated.

## Files

- **New:** `lib/imagePrune.js`, `test/imagePrune.test.js`, an Image Center UI test file.
- **Modified:** `lib/incusClient.js`, `lib/imageNormalize.js`, `routes/images.js`,
  `public/app.js` (+ `public/index.html` if a prune button needs static markup),
  `test/images-api.test.js`, `test/imageNormalize.test.js`, `CHANGELOG.md`,
  `ROADMAP.md`, `package.json` (→ `0.2.0-alpha.26`).

## Delivery

Runtime change → build/push `:v34` + bump `k8s/incus-control/deployment.yaml`, same
GitOps path as `:v33`. Separate, user-gated step.
