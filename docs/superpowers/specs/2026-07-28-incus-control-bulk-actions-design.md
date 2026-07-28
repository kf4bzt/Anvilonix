# Incus Control — Bulk Actions (design)

Date: 2026-07-28
Status: Approved (brainstorming). Fourth and final sub-project of Roadmap **Milestone 3 — Infrastructure Management (v0.4)**.

## Problem

Instance actions are one-at-a-time (row menu). Managing many workloads — starting a
batch, snapshotting before a change, cleaning up several at once — is tedious. This adds
multi-select + a bulk action bar that applies an action across the selection and reports
per-item results.

## Goals

- Select multiple instances (checkboxes + select-all) and apply Start / Stop / Restart /
  Snapshot / Delete to the selection.
- Confirm destructive/disruptive actions (Stop/Restart/Delete) with the affected names;
  Delete additionally requires a typed confirmation.
- Report per-item results (N succeeded, M failed) so one failure doesn't hide the rest.
- Reuse the existing per-instance endpoints — no new backend.

## Non-goals

- No backend bulk endpoint (client-side loop over existing routes; best-effort per item).
- No bulk edit of config/networks/ports (out of scope; those stay per-instance).
- No new roles — bulk mutations are operator-gated exactly like the per-instance ones.

## Decisions (from brainstorming)

1. **Actions:** Start, Stop, Restart, Snapshot (recovery point), Delete.
2. **Confirmation:** Stop/Restart/Delete open a dialog listing the affected instance
   names; **Delete** additionally requires typing the count to arm the button. Start and
   Snapshot run immediately (non-destructive). A result summary follows every bulk run.
3. **Implementation:** frontend-only, looping the existing endpoints directly (not the
   `act()`/`del()` helpers, which toast + reload per call) — one summary + one reload.

## Architecture (frontend only — `public/app.js`, `public/index.html`, `public/styles.css`)

### Selection
- A **checkbox column** (leftmost) in `#instances-table`; a **select-all** checkbox in the
  header selects the currently *filtered* rows.
- Selection tracked in a module-scope `selectedInstances = new Set()` (by instance name).
- Checkbox `change`/`click` calls `stopPropagation()` so it doesn't open the row drawer;
  toggling updates the Set and the bulk bar.
- **Reconciler integration:** `instanceRow` renders the leading checkbox (checked from the
  Set); `updateInstanceRow` re-syncs `checkbox.checked = selectedInstances.has(name)` so
  selection survives the in-place refresh. **The new leading column shifts every positional
  cell index in `updateInstanceRow` by +1** (name→1, status→3, recovery→4, confidence→5,
  ip→6, image→7, cpu→9, mem→10) and the empty-state `colSpan` 11→12; the thead gains a
  leading `<th>` holding the select-all checkbox. This index shift is the primary
  regression risk — call it out for review.

### Bulk bar
- `#bulk-bar` (op-only, `hidden` when the selection is empty): shows **"N selected"**,
  buttons **Start / Stop / Restart / Snapshot / Delete**, and **Clear**.
- `updateBulkBar()` toggles visibility and the count from `selectedInstances.size`.

### Actions + confirmation
- **Start**, **Snapshot** → run immediately. Snapshot auto-names each point
  `bulk-<YYYYMMDD-HHMMSS>`.
- **Stop**, **Restart**, **Delete** → `#bulk-confirm-dialog` lists the affected names.
  **Delete** shows a text input; the Delete button stays disabled until the typed value
  equals the selection count (e.g. `3`).
- **Role:** the bar is `op-only`; the underlying routes already enforce operator.

### Apply + results
- `applyBulk(action, names)` loops the selection and calls the endpoint **directly** per
  item (no per-item toast/reload):
  - start/stop/restart → `POST /api/servers/${currentServer}/instances/${enc(name)}/action` `{ action }`
  - snapshot → `POST …/instances/${enc(name)}/snapshots` `{ name: bulkName }`
  - delete → `DELETE …/instances/${enc(name)}`
  Each wrapped in try/catch → `{ name, ok, error }`.
- `summarizeBulkResults(results)` (pure function in app.js) → a summary string like
  `"3 succeeded · 1 failed"` plus the failed names.
- After the loop: one `toast(summary, ok? 'success' : 'error')` (failures also `logEvent`ed),
  one `await loadInstances()`, and `selectedInstances.clear()` + `updateBulkBar()`.

## Data flow

```
check rows → selectedInstances Set → updateBulkBar (shows "N selected")
click a bulk action
  Start/Snapshot → applyBulk immediately
  Stop/Restart/Delete → #bulk-confirm-dialog (Delete: type count to arm) → applyBulk
applyBulk: for each name → direct endpoint call → collect {name, ok, error}
  → summarizeBulkResults → one toast + one loadInstances + clear selection
```

## Error handling

- Per-item failure is caught and recorded; the loop continues; the summary reports it.
- A running instance being deleted is handled server-side (DELETE force-stops first, per
  the existing route).
- No selection / empty registry → bulk bar hidden; nothing to do.

## Testing

`public/app.js` is a classic browser script (not importable by `node --test`, no jsdom
harness), so bulk behavior is covered by **markup/wiring string-assertion tests + review**,
consistent with the other frontend features in this app:

- **`test/bulk-actions-ui.test.js`** — asserts: the instances-table checkbox column /
  select-all, `#bulk-bar` with the five action buttons + clear, `#bulk-confirm-dialog`
  with a typed-delete input, and the presence of `selectedInstances`, `applyBulk`,
  `summarizeBulkResults`, `updateBulkBar`, and the direct endpoint calls.
- **`test/static.test.js`** — add `#bulk-bar` assertion.
- **Full suite must still pass** — the `updateInstanceRow` cell-index shift is the
  regression risk; the reviewer must verify each shifted index against the new
  `instanceRow` cell order, and `node --check public/app.js` must be clean.

## Files

- **Modified:** `public/index.html` (checkbox column th + `#bulk-bar` + `#bulk-confirm-dialog`),
  `public/app.js` (selection Set, checkbox in `instanceRow`, `updateInstanceRow` index
  shift + checkbox sync, `updateBulkBar`, `applyBulk`, `summarizeBulkResults`, confirm
  flow, select-all + clear wiring), `public/styles.css` (bulk bar + checkbox cell),
  `test/static.test.js`, `CHANGELOG.md`, `ROADMAP.md`, `package.json` (→ `0.2.0-alpha.28`).
- **New:** `test/bulk-actions-ui.test.js`.

## Delivery

Runtime change → build/push `:v36` + bump `k8s/incus-control/deployment.yaml`, same
GitOps path as `:v35`. Separate, user-gated step. This completes **Milestone 3**.
