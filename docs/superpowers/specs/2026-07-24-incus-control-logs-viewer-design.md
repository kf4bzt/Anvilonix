# Incus Control — Instance Logs Viewer

**Date:** 2026-07-24
**Status:** Approved

## Goal

Let an operator view logs for any instance — containers, VMs, and OCI/Docker containers —
with a source selector (Console vs the instance's log files).

## Background (verified against the live server)

- `GET /1.0/instances/{name}/console` → the **console ring buffer** as raw
  `application/octet-stream` text. For LXC containers it's the boot/console output; for VMs
  the serial console; for **OCI containers it's the app's stdout/stderr** (probed
  `uptimekuma-lab` → "Welcome to Uptime Kuma … [SERVER] INFO …"). The buffer is **retained
  after stop**, so logs work for stopped/crashed instances.
- `GET /1.0/instances/{name}/logs` → JSON envelope whose `metadata` is a list of log-file
  paths, e.g. `["/1.0/instances/{name}/logs/lxc.log"]` (VMs also get `qemu.log`; crash
  dumps appear when present).
- `GET /1.0/instances/{name}/logs/{file}` → raw file content.

The existing transport (`lib/incusTransport.js`) JSON-parses every response and discards the
raw body, so raw endpoints need the raw bytes exposed.

## Scope

**In:** operator-gated backend routes to list log sources and fetch a source's content; a
frontend Logs dialog (source dropdown + Refresh + scrollable content) reachable from every
tile.

**Out (YAGNI):** live streaming/follow (WebSocket tail — a deferred phase 2); log download to
file; clearing the console buffer; log search/filter.

## Design

### Backend

**`lib/incusTransport.js`** — the resolved object gains `raw` (the accumulated response body),
alongside the existing `json`. One additive line; existing callers (which read `json`) are
unaffected.

**`lib/incusClient.js`** — a raw-response helper and three methods:

```js
async function callRaw(method, path) {
  const { statusCode, json, raw } = await request({ method, path });
  if (json && json.type === 'error') {
    const e = new Error(json.error || `incus error ${statusCode}`);
    e.statusCode = json.error_code || statusCode || 500; e.expose = true; throw e;
  }
  if (statusCode >= 400) { const e = new Error(`incus error ${statusCode}`); e.statusCode = statusCode; throw e; }
  return raw || '';
}
// …
listLogs: (name) => call('GET', `/1.0/instances/${enc(name)}/logs`),          // → array of paths
getConsoleLog: (name) => callRaw('GET', `/1.0/instances/${enc(name)}/console`),
getLogFile: (name, file) => callRaw('GET', `/1.0/instances/${enc(name)}/logs/${enc(file)}`),
```

**`routes/instances.js`** — two operator-gated routes (via existing `clientFor` + `operator`):

- `GET …/instances/:name/logs` → `{ sources: ['console', ...<file basenames>] }`. `listLogs`
  failures degrade to just `['console']` (console is always available).
- `GET …/instances/:name/logs/:source`:
  - Reject a bad source name early: `source === 'console'` OR matches `/^[A-Za-z0-9._-]+$/`,
    else **400** (guards path traversal; `enc()` also encodes the segment).
  - `source === 'console'` → `getConsoleLog`; else `getLogFile(name, source)`.
  - Respond `{ content }` (empty string when the buffer is empty).

**Gating:** operator (logs can contain secrets), matching the existing Console button.

### Frontend

**Tile** — a **Logs** button on **every** tile, in the existing `op-only` actions row
(unconditional — works for stopped instances too): after the Console button, before Delete.

**`#logs-dialog`** (header bar like the other dialogs):
- Header: title `Logs — <name>`, a **source `<select>`** (`#logs-source`), a **Refresh**
  button (`#logs-refresh`), spacer, Close.
- Body: a scrollable monospace `<pre id="logs-content" class="logs-content">`.

**`app.js`:**
- `openLogs(name)`: set title, `showModal`, fetch `GET …/logs` → populate `#logs-source`
  (fallback `['console']` on error), select `console`, then `loadLogs()`.
- `loadLogs()`: `GET …/logs/<source>` → set `#logs-content` textContent to the cleaned text
  (or `(empty)`), scroll to bottom (newest). Errors → `Error: <msg>` in the pre.
- **Clean for display** (readability): strip ANSI escape codes and normalize CR:
  `const cleanLog = (s) => String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n');`
- Wire: `#logs-close` → close; `#logs-refresh` → `loadLogs`; `#logs-source` change → `loadLogs`.
- All content via `textContent` (no `innerHTML`); instance name and source `encodeURIComponent`-ed.

**CSS** (`styles.css`): `.logs-content { max-height:65vh; overflow:auto; white-space:pre-wrap;
word-break:break-word; font-family:monospace; font-size:.8rem; background:#0b0f14;
padding:.6rem; }` and `#logs-dialog { width:min(900px,94vw); }`.

### Error handling

Server surfaces Incus errors (unreachable/pin/permission) with their message; an invalid
source → 400; the list route degrades to `['console']` so the dialog always opens.

### Testing

- `test/incusClient.test.js` — `getConsoleLog`/`getLogFile` return the transport `raw`;
  `listLogs` returns the path array; `callRaw` surfaces an error envelope (rejects).
- `test/instances-api.test.js` — GET logs lists `['console', 'lxc.log', …]`; GET
  logs/console → console content; GET logs/<file> → file content; invalid source → 400;
  viewer forbidden (403) on both routes.
- `test/static.test.js` — assert `id="logs-dialog"`.
- Live: open Logs on the OCI container → see uptime-kuma output; switch source to `lxc.log`;
  open Logs on a stopped instance → retained buffer shows; confirm a viewer has no Logs button.

## Deployment

Ships as image `:v26` via the established flow (podman build/push, bump
`k8s/incus-control/deployment.yaml`, push `main`, ArgoCD sync, rollout + live-verify).
