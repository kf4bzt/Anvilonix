# Connection consistency check — 2026-10-22

Administration → **Connection check** compares Control's Incus connections with Backups' Incus sources. The two registries are maintained separately and match only by exact HTTPS endpoint plus certificate fingerprint; backup protection, schedules, policies, recovery and deletion all need exactly one match. Each Control connection is shown as one of: one matching source, no Backups source, several matching sources, duplicate Control connection, same endpoint but different fingerprint, or a non-HTTPS-origin endpoint. Backups sources with no matching connection are listed with the reason. Docker sources are not compared.

Read-only and Dashboard-only: it uses the existing Control session and Backups' read-only status token, and returns names, ids and endpoints, never credentials or encrypted blobs. Nothing is registered, changed or removed; fix mismatches in Control or Backups.

Decided against, for now: sharing Control's client certificate and key with Backups, and one-step registration into Backups. Dashboard itself holds no connection credentials (they are environment/Kubernetes Secret values and are never returned to the browser), so there is nothing of its own to encrypt at rest.

Code: `connectionConsistency` and the `/connection-consistency` route in `lib/protection.js`, `connectionCheck` in `public/workspace/native-ui.js`, `test/connection-consistency.test.js`. Deploying needs only the Dashboard image.

## Why nothing beyond the read-only check was built — 2026-10-22

The remaining idea was one-step registration: adding a connection in Dashboard would also create the Backups source. Before building it I compared the live registries (endpoints and short fingerprint prefixes only, no credentials): Control has one server, `NewLabCluster` at `https://192.168.1.214:8443` (fingerprint `B6:CE:B7…`), and Backups has one Incus source, `incus-lab`, with the same endpoint and fingerprint prefix, holding its own encrypted client credentials. They already match, so there is no gap for the feature to close.

It would also have moved credentials: Backups has no server-held client certificate to reuse (each source stores its own pasted pair), so one-step registration would mean copying an existing source's key pair inside Backups, and the new Incus server would still need to trust that certificate by hand. That adds a credential-copying path for a convenience that is not needed with a single cluster. The read-only Connection check already reports a missing, duplicated or mismatched source the moment a second cluster is added, and `docs/backup-destinations.md` covers the other credential Dashboard handles. Revisit only if you add clusters often.
