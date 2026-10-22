# Local backup deletion — 2026-10-22

Protection → Recovery points → **Delete local copy…** removes one local archive after a review. Dashboard checks the Control administrator session and the unique source match, then mints a single-use `recovery-management` code; Backups redeems it and checks its own operator/admin role.

Safeguards: the review shows size, other local copies and recorded off-site copies of the same backup. Apply needs the exact `instance/backup` name and the review's revision (size, mtime and copy counts; any change rejects it). If no other local copy and no recorded S3 copy exists, an explicit acknowledgement is also required. Deletion is refused while a backup run for the resource is active or unconfirmed, or a recovery using that backup is running.

Scope: only the local file. Off-site (S3/SFTP) copies, the instance, other backups and retention settings are untouched. S3-only recovery points and sources not matched to a live connection cannot be deleted here. There is no database audit row; each deletion writes one structured `backup-deleted` line (user, source, instance, backup, size, request ID) to the Backups container log.

Not built: restore-in-place. Backups' own in-place restore deletes the instance before importing, so a failed import loses it. The agreed safer design (stop, rename the original aside, import under the original name, never delete) needs an Incus rename call that neither Control nor Backups has, plus relaxing Backups' "destination must differ" rule.

Code: Backups `routes/workspaceBackupDeletion.js` (new, registered in `server.js`, `test/workspaceBackupDeletion.test.js`); Dashboard `lib/protection.js`, `app.js`, `public/workspace/native-ui.js`, `test/protection-requests.test.js`. Deploying needs both images.
