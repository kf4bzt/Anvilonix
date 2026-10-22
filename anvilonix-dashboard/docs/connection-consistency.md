# Connection consistency check — 2026-10-22

Administration → **Connection check** compares Control's Incus connections with Backups' Incus sources. The two registries are maintained separately and match only by exact HTTPS endpoint plus certificate fingerprint; backup protection, schedules, policies, recovery and deletion all need exactly one match. Each Control connection is shown as one of: one matching source, no Backups source, several matching sources, duplicate Control connection, same endpoint but different fingerprint, or a non-HTTPS-origin endpoint. Backups sources with no matching connection are listed with the reason. Docker sources are not compared.

Read-only and Dashboard-only: it uses the existing Control session and Backups' read-only status token, and returns names, ids and endpoints, never credentials or encrypted blobs. Nothing is registered, changed or removed; fix mismatches in Control or Backups.

Decided against, for now: sharing Control's client certificate and key with Backups, and one-step registration into Backups. Dashboard itself holds no connection credentials (they are environment/Kubernetes Secret values and are never returned to the browser), so there is nothing of its own to encrypt at rest.

Code: `connectionConsistency` and the `/connection-consistency` route in `lib/protection.js`, `connectionCheck` in `public/workspace/native-ui.js`, `test/connection-consistency.test.js`. Deploying needs only the Dashboard image.
