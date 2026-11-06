# S3-only backup storage

Incus workloads may use Local, Local + additional target, or S3 only in Dashboard
Protection. The host running Anvilonix may be a VM or bare metal. S3-only mode
requires the owning Incus member to advertise `direct_backup`; unsupported
members fail closed rather than falling back to a full local archive.

Configure an S3 target in Protection settings with the object-storage API
hostname, port, bucket, region, TLS selection and access/secret keys. Examples
include Garage, an S3 service hosted on Unraid or TrueNAS, AWS S3 and other
compatible services. The NAS operating system alone is not an S3 service.
These are configurable provider integrations, not a claim that every provider
version has been certified. The Garage web UI is not the S3 API endpoint.

Use a pre-existing bucket. Bucket read, object read/write/delete and multipart
upload list/abort permissions are needed for this workflow. Exact policy syntax
depends on the provider.

**Retention.** Since 0.2.3 an S3-only schedule's keep-last / keep-days limits
apply to the bucket, with the same rules as local retention. After each
scheduled archive verifies, that schedule's older scheduled archives on the same
destination beyond the limits are deleted: the completion manifest first (so
discovery can't restore the record), then the archive, then the catalog row. The
newest archive is always kept, even when keep-days alone would remove it (a
failing schedule never deletes its last good copy). Manual archives, paired
system/volume components, volume and database archives, and an archive a
recovery is using are never pruned. Paired schedules require both limits at
zero. A prune that is interrupted leaves the row as `deleting` (not offered for
recovery) and is finished on the next run. Leave both limits at zero to keep
every archive. Prefer this over a bucket lifecycle rule: a lifecycle rule
deletes archives behind the catalog, which then lists recovery points that no
longer exist. A rule that only aborts incomplete multipart uploads is safe.

Prefer HTTPS with a trusted certificate. Private CAs can be added to the Node
process trust configuration (`NODE_EXTRA_CA_CERTS`); verification is never
silently bypassed. Explicit HTTP remains available for private networks that
require it. S3 keys remain encrypted in Backups and are not sent to Incus.
Temporary session credentials can be configured through the target API's
`secret.sessionToken`; automatic IAM credential refresh is not implemented.

## Streaming and coverage

S3-only mode relays Incus's direct POST stream into multipart S3 upload without
writing a full application-local archive. The export omits a named staged backup.
Incus storage drivers may still need working space, snapshots or temporary files.
The worker keeps its one-export queue, persisted uncertain-outcome lock, host
headroom/load checks and cooldown. There is no compression CPU cap.

Disk and snapshot bounds must still be known. Full scheduled coverage includes
system and dependent data volumes, and snapshot history is explicitly selectable.
Independent attached data is not silently included or discarded. Storage-optimized
archives still require a matching storage driver at restore time.

Multipart part size is 32 MiB, with a conservative maximum reviewed archive bound
of 312 GiB. Part size is not a process RSS limit. Each transfer uses backpressure,
90-second idle request limits and a six-hour overall upload/verification deadline.
Failed or ambiguous runs need inspection and never fall back to local storage.
Automatic jobs remain paused wherever the engine's existing recovery hold is set.

## Verification and recovery

A sole remote copy counts as successful only after upload, HEAD size check, a
complete streaming SHA-256/gzip-integrity read-back, metadata identity validation,
and durable completion manifest. Full read-back uses additional bandwidth and
provider requests. Upload verification is not proof of application consistency
or a tested restore. Live application databases may need their own consistency
procedures.

Objects use `anvilonix/v1/<source>/<instance>/<unique-backup>/archive.tar.gz` and
an adjacent `manifest.json`. The catalog survives worker restarts in application
state. Dashboard lists recorded completed S3 points and rechecks the destination,
manifest, size and ETag/version during recovery. Recovery creates a separate,
stopped instance with autostart disabled using the existing reviewed workflow.
It does not overwrite the original instance.

Target configuration is held while catalog records reference it; create a new
target to change endpoint or bucket. Key rotation remains possible. Schedules and
archives prevent target deletion, including paused schedules and uncertain runs.
The aggregate inventory is a catalog, not a continual remote availability probe.

After state loss, add the same endpoint/bucket/region configuration with valid
keys and use **Discover S3 archives** in Protection settings. Discovery reads a
maximum of 20,000 objects / 1,000 completion manifests, validates destination and
object identity and imports matching records without writing to S3. It supports
a newly assigned target ID. Larger buckets require a narrower operator-assisted
recovery procedure. Unfinished objects are not imported as recovery points.
Discovery does not rehash whole archives or verify restores.

Authenticated administrators can also list and download cataloged remote archives
through `/api/backup-targets/:id/archives` and
`/api/backup-targets/:id/archives/:archiveId/download`. Downloads stream without a
full application-local copy. These endpoints use normal Backups authentication.

An S3 destination on the same power/storage domain is not automatically offsite.
This mode changes storage placement; it does not replace a functioning UPS or an
independent recovery copy. Existing local backups and four-app state checkpoints
are unaffected.

## Explicit S3 transfer limits

Manual reviews and instance schedules accept an optional `archiveLimitGiB` integer from 1 through 312 for S3-only destinations. Blank retains conservative disk and snapshot capacity checks. An explicit limit permits unknown or larger disk/snapshot capacities and enforces a ceiling on the actual compressed bytes streamed to S3. Reviews identify it as a transfer ceiling, never a guaranteed archive-size estimate. Exceeding it aborts the multipart transfer and cannot publish a completed manifest or recovery point. Since 0.2.6 the engine then asks Incus, for up to two minutes, whether the export has ended; once Incus confirms it, the run is recorded as failed with the limit in its error and the backup queue stays open. Otherwise it keeps the queue lock, as for any unknown outcome. Pick a limit about 1.5 times the archive's real compressed size. It does not impose a guest filesystem quota, bound uncompressed data, cap Incus CPU/memory/temporary space, or guarantee application consistency. Existing safety serialization, capability checks, source/destination revision checks, excluded-data blockers and stateful snapshot restrictions remain active. Limits are bound into review revisions and request digests, retained in schedules and backup coverage, and rechecked before dispatch.

## Independent attached-volume protection

Dashboard Protection → **Volume backups** manages separate S3-only archives for custom filesystem/block volumes attached in the registered source's default project. The capability is advertised as `customVolumeS3`; independent-volume archives and recovery jobs are not counted as instance backups or instance recovery points. Source credentials remain server-side, and backup/recovery authorization scopes remain separate.

Choose the pool/member/volume, snapshot coverage, export format, S3 target and explicit compressed transfer ceiling. Review lists current attachments; dispatch revalidates source identity, volume configuration, snapshot inventory, attachment mapping and target identity. The export shares the persistent safety lease, serialized queue, cooldown and host-pressure checks with instance exports. Diagnostics sample the volume's host. Independent captures of running applications are not application-atomic; quiesce the application separately when consistency is required.

Volume objects live under `anvilonix/v1/volumes/` with a separate durable `s3VolumeArchives` catalog. Manifests include typed volume metadata and original attachment paths. A completion point requires remote byte count, read-back SHA-256, gzip integrity and matching custom-volume index metadata. Discovery reads completion manifests into this separate catalog, including after source-registration IDs change. Target configuration/deletion is blocked while volume archives reference it. No volume retention deletion is implemented.

Recovery requires an unused volume name and a compatible driver for optimized archives. Current and historical volume capacity limits must be known. Preflight verifies destination capacity and a dedicated Incus `storage.backups_volume` staging volume, including quota usage when a staging quota exists. Incus stages uploaded restore archives on the host; when staging and destination share a pool, their combined space plus reserve must fit. Byte ceilings apply to compressed export transfers, not this restored-capacity bound.

Imports persist a job before dispatch and check streamed SHA-256/length before reporting success. The resulting volume and snapshot inventory are verified, and `used_by` must be empty. Recovery never changes existing attachments, marks a source volume dependent, replaces an existing volume, or attaches restored data automatically. Interrupted/uncertain imports are recorded without retry or cleanup; inspect the volume and Incus operations before further action. A verified unattached import is not application-level restore validation.

Dashboard schedules now offer opt-in paired system/data archives for S3-only destinations. Choose a per-volume compressed ceiling and review the listed custom-volume names and guest paths before saving. The system disk is exported root-only, then every reviewed attached custom volume is exported separately through the same safety queue and cooldown. Each component is verified and cataloged independently. Scheduled component archives retain their scheduled label in both the catalog and durable S3 manifest; manual exports remain labeled manual. The existing selected snapshot coverage and format apply to each component; optimized Btrfs exports retain working-space checks. A volume may require portable format if its optimized preparation cannot be bounded.

A paired schedule binds the source, instance UUID, owning member, root device, volume creation identity and attachment paths. Replaced volumes, changed attachments or moved instances require a fresh schedule review. A failure leaves completed archives intact and reports each component, including not-started components; success requires all component archive identities. History labels these as separate captures, not an atomic application checkpoint. No guest quiescing, dependency flag changes, automatic data attachment or retention cleanup is performed. Recovery still uses the separate system/volume recovery workflows.

Existing schedules are not automatically converted or enabled. The current global recovery hold remains in force until deliberately released. Classic schedule editing cannot change S3-only schedules; use the reviewed Dashboard workflow. Supervised validation with a stopped synthetic fixture has exercised paired exports, isolated restore/file checks, due-schedule dispatch, the normal 60-second timer and startup reload without replay. This does not qualify a running production workload; review its load and consistency requirements before unattended enablement. Application quiescing and database-consistent capture remain separate requirements.

Optimized Btrfs custom-volume exports also require known current/historical volume capacity limits and verified dedicated Incus working-space capacity before dispatch. The driver can prepare a native send file before the response begins. The source preparation phase is covered by the same six-hour total transfer/verification deadline; after response headers, source-stream idle timeout remains ten minutes. Portable custom-volume exports keep the explicit compressed ceiling without claiming a native Btrfs working-space bound.

## Manual online PostgreSQL exports

Protection → **Database exports** provides a separate, reviewed workflow for a single native PostgreSQL database inside a running Incus instance. Choose its database name, an S3 destination and a 1–8 GiB dump ceiling. This initial release supports local PostgreSQL 12–18 on the standard Unix socket/port with the postgres operating-system account and peer authentication; it does not accept database passwords, custom commands, containerized database endpoints or GitLab's packaged installation. GitLab requires its own application backup procedure.

Review binds the source endpoint/certificate, instance configuration/UUID/member, PostgreSQL system identifier, database OID/version and destination identity. The shared safety queue rechecks those bindings, host headroom and guest staging reserve before dispatch. A private postgres-owned temporary directory under `/var/tmp` holds a custom-format pg_dump with a file-size ceiling, a three-minute dump timeout and reduced CPU scheduling priority. This bounds its staged file size, not guest CPU or memory. Transfer and remote read-back verify byte count, SHA-256 and the PostgreSQL archive header before recording completion. Successful runs remove their own guest staging files. Failures retain uncertain state and may leave a private temporary file; inspect the catalog and safety lease instead of retrying automatically.

Database archives have their own catalog and durable completion manifests under `anvilonix/v1/databases/`. They are excluded from instance recovery-point counts and cannot be imported as an instance or volume. The screen exposes the S3 object key and checksum for administrator retrieval. This release does not add database downloads/restores, scheduled exports, retention deletion or automatic database hooks. Target endpoint changes/deletion are blocked while database catalog records reference the target.

A successful online database export is not full application recovery. It excludes cluster-wide roles/passwords/tablespaces and application files, configuration, encryption keys and external storage. Database and filesystem capture times are independent. Completion means the stored export passed byte/hash/header checks; only a separate isolated restore can establish SQL restore validity, and application health needs its own validation. The existing global recovery hold and instance schedules remain unchanged.


### Database catalog recovery

Protection → Database exports → **Discover S3 database archives** rebuilds missing PostgreSQL catalog entries from a selected destination's typed completion manifests. It uses the existing scoped backup-management authorization and explicitly associates discovered records with the selected source's catalog, including after a source registration ID changes. Original source IDs remain visible: this association is an operator choice, not proof that an archive belongs to the currently connected cluster.

Discovery validates destination identity, canonical keys, completion format, bounded byte count, recorded checksums, timestamps and current S3 size/ETag/version. Only allowlisted fields are imported; remote restore claims and credentials are discarded. Existing IDs are never overwritten or rebound, conflicts fail closed, and partial imports survive a later scan error. Scans retain the existing 20,000-object / 1,000-manifest limits. It reads S3 manifests and object metadata, not the dump contents; download and rehash the dump before an isolated restore. No S3 writes/deletes, guest operations, restores, schedule edits or recovery-pass promotion are performed.
