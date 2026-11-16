# Local images and reviewed cache cleanup

In the unified workspace, open Infrastructure → Shared Incus connections → Local images beside the connection. The same connection controls also appear under Administration. Inventory lists local images in the connection's current Incus project, full fingerprints, type, estimated size, and cleanup eligibility. Refresh reads new inventory without deleting anything.

Only images explicitly marked cached, with a complete empty alias list, a full 64-character fingerprint, a known size/upload timestamp, and no matching `volatile.base_image` reference in the all-project instance inventory are eligible. Aliased, non-cached, referenced and unverifiable images are retained. Missing all-project access or incomplete inventories fail closed. Active Incus operations block review/apply. The reviewed batch is limited to 100 eligible images.

Review cached image cleanup lists exactly which fingerprints would be deleted and the sum of their reported sizes. The exact connection name is required; reviews expire after five minutes. Reviews are bound to the initiating administrator session, connection ID, endpoint and certificate fingerprint. Browser-submitted fingerprints cannot replace the reviewed list. Application uses a durable idempotent operation and blocks other native Dashboard mutations on the same connection while cleanup runs. Operators and viewers cannot use these admin routes.

Control rechecks image metadata, all-project instance references and active operations before each deletion. Newly downloaded images are never added to the reviewed batch. Every deletion is checked against the expected remaining inventory before proceeding. A changed inventory or failed/uncertain deletion stops the batch and requires inspection; it is never retried automatically. Previously completed deletions cannot be rolled back. Dashboard history records the outcome without storing raw guest configuration.

Deleting image-cache entries does not delete instances or snapshots, but future instance creation may require downloading an image again. A remote source might no longer have that image. Reported image bytes are estimates and are not a claim about actual disk space reclaimed. Cross-project references are checked conservatively even when a same-fingerprint image may exist independently in another project. There is no atomic lock against external clients or Incus automatic cache maintenance; a race after the last read remains possible. The legacy Control prune endpoint remains available unchanged; this Dashboard workflow uses new reviewed `image-cleanup` endpoints.

Deploy matching Control and Dashboard images before using Local images. Tests use synthetic inventories and browser fixtures; no production image is deleted for validation.

Reference: [Incus image handling](https://linuxcontainers.org/incus/docs/main/image-handling/).
