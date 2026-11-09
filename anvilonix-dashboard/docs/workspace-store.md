# Optional SQLite workspace store — 2026-10-22

`WORKSPACE_STORE=sqlite` stores the operation journal, deployment records and custom templates in one `workspace.db` (WAL, `synchronous=FULL`) instead of three JSON files. Writes become single transactions rather than rewriting a whole file; the interface and the never-replay semantics are unchanged. It uses Node's built-in `node:sqlite` (Node 22.5+, still marked experimental, so Node prints an ExperimentalWarning); no dependency was added. **The default is still the JSON stores, so nothing changes until this is switched on.** Where `node:sqlite` is missing the code falls back to JSON with a warning.

On first start with the flag, each existing JSON file is imported inside one transaction and renamed `<name>.json.migrated`. A corrupt file aborts startup and is left untouched. If the table already has rows the JSON is ignored, so restarting never re-imports stale history. Verified against a copy of the live Dashboard data: 146 operations and 1 deployment imported identically.

**Do not enable it yet.** Until 2026-11 the blocker was the K3s nightly state-backup job, which accepted only the JSON files; that job went with the cluster. Dashboard's `/data` is now protected only by the docker-host instance backups in anvilonix-backups, which copy a running host. A WAL database with `synchronous=FULL` survives a crash-consistent copy, but that hasn't been proven for these backups. Before enabling:
1. Run one restore drill with `WORKSPACE_STORE=sqlite` on a scratch copy: restore `/data` from a docker-host backup taken while Dashboard was running, start Dashboard on it, and check `PRAGMA integrity_check` and the row counts.
2. Set `WORKSPACE_STORE=sqlite` and redeploy Dashboard.

Rollback after enabling: older images only read the JSON files. Rename the `.migrated` files back to restore the history as of the migration; operations recorded afterwards exist only in `workspace.db`.

Tests: `test/sqliteStores.test.js` (skipped on Node < 22.5). Host Node here is 20, so run the suite on Node 22 too: `docker run --rm -v "$PWD":/app -w /app node:22-bookworm-slim node --test` (one gateway test needs `openssl`, which that image lacks), and add `-e WORKSPACE_STORE=sqlite` to exercise the SQLite path through the API tests.
