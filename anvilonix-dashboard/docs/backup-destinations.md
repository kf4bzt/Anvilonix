# Backup destination management — 2026-10-22

Protection → Protection schedules → **Backup destinations** lists Backups' off-site destinations and lets an administrator add, edit, test and delete **S3-compatible** destinations. It is the only Dashboard feature that handles storage credentials, so it is deliberately narrow.

Credentials are write-only. The browser sends the access and secret key once; Dashboard forwards them without storing or logging them (it logs no request bodies, and a test pins the fields forwarded); Backups encrypts them with `ANVILONIX_SECRET` immediately. Nothing returns them: the list shows only the name, bucket, endpoint host, whether credentials exist, and how many schedules and stored archives use the destination. If Backups has no `ANVILONIX_SECRET`, saving fails with 501 rather than storing anything weaker.

Access: Dashboard needs an administrator session and mints a single-use, 30-second `destination-management` code; Backups additionally requires that your username has a **local Backups administrator** account (operators are not enough, unlike schedules). Without it the screen reports that it needs one.

Safeguards, all enforced in Backups:
- **Validated before saved.** The endpoint must be a bare host with no scheme or path, the bucket, port, region and TLS flag are checked, and Backups connects to the bucket (15 second limit) with the submitted settings before anything is persisted. A failed check saves nothing and reports the S3 error code.
- **Old keys never go to a new server.** Changing the endpoint, port or TLS setting requires new credentials in the same save. Changing only the name or bucket keeps the stored keys and is re-checked against the bucket.
- **No duplicates.** The same endpoint, port, TLS, region and bucket cannot be registered twice, and names are unique case-insensitively.
- **Used destinations are protected.** Backups' own rules still apply: bucket settings are locked while remote archives exist, and a destination referenced by a schedule or archive cannot be deleted. Deletion also needs the exact destination name. It removes only the stored settings and credentials, never anything in the bucket.
- **Audit.** Each create, update and delete writes one structured line (user, id, name, whether credentials were replaced, never the keys) to the Backups container log.

Not built: SFTP destinations (they are listed as managed in Backups; the SFTP client does not pin host keys, which needs its own review), S3 session tokens in the form (Backups accepts them, the form does not offer them), prefix or path settings, key rotation reminders, and a Control-side change. Plain HTTP is allowed because lab object stores often lack TLS, but the form defaults to HTTPS and labels HTTP as such.

Code: Backups `routes/workspaceTargets.js` (new, registered in `server.js`, `test/workspaceTargets.test.js`); Dashboard `lib/protection.js`, `app.js`, `public/workspace/native-ui.js`, `public/workspace/protection-ui.js`, `test/protection-requests.test.js`. Deploying needs the Backups and Dashboard images. The dialog has not been exercised in a browser or against a real bucket.
