# Native recovery release — 2026-10-09

Dashboard 0.8.0 adds Protection → Recovery points → Restore as new and persistent Recovery jobs. The Backups engine performs imports using its existing pinned mTLS connection; credentials and archive paths never pass to the browser. Dashboard issues single-use, audience-bound recovery-management tickets after checking the current Control administrator. Backups checks its persisted operator/admin role on every preview and apply.

Recovery requires a uniquely matched original Incus source, the original instance still present for storage/member metadata, a local backup, a different unused destination name and safe-import API extensions. The current original pool/member is reviewed and checked again on apply. Incus validates archive compatibility during import; this version does not pre-verify archive integrity, check available disk capacity, fetch remote archives or support removed-source/cross-cluster recovery.

The job is saved before dispatch. Imports disable boot.autostart and assign fresh instance and generation UUIDs. Completion requires a stopped instance, the job marker and the expected UUID. No start, delete, overwrite or automatic retry is part of recovery. Guest machine identities, network addresses and attached devices must be reviewed before manually starting a recovered instance. A successful import is not application health verification.

One recovery runs at a time. The same user/request ID and body return the existing job. Conflicting reuse is rejected. An import failure, uncertain response or worker restart becomes Needs review; inspect the destination and Incus operations before further action. An uncertain destination is blocked from another workspace recovery; reconciliation controls are deferred. Job history is retained up to 5000 rows and then fails closed. Current UI/status reports the latest 100 rows.

Validation: 55 Dashboard tests and 244 Backups tests passed. Live smoke test uses only anvilonix-recovery-check and anvilonix-recovery-copy, with ownership in /tmp/anvilonix-recovery-ownership.json. The first import revealed Incus retains UUIDs; the corrected release overrides and verifies fresh UUIDs.

Images:
- Dashboard recovery-20261009-r1 sha256:4b6ed3bd25583b19447f6be58e005ff65873b824fdc7556002de73aaa2e18333
- Backups recovery-20261009-r2 sha256:78e62d85200bf906d1024cc4ee6c812bdde783f69a83625f9dcd29775cec2d16

Previous images for rollback (check active jobs before any restart): Dashboard monitoring-20261009-r2 sha256:9e89cde52ea3c2f81186af9d00159a871ff6deb528daf97c58f92d1cf7116205; Backups schedules-20261009-r2 sha256:1c30043c1acc63e9d69f2bddd7ae9e48f654ff12cb7c838a994f8462372c5384. Preserve data volumes and all existing SSO Argo patches. Backups image override is /tmp/anvilonix-recovery-backups-argocd.json. No Git commits or pushes were made.

Final live validation: the corrected import succeeded, remained Stopped with autostart disabled, had a fresh UUID, and preserved the original stopped test instance. Both disposable test instances and their 199,797,975-byte local archive were removed after exact ownership checks. Test operation and recovery records remain for audit. Existing service backups were not restored or removed.
