# Restore in place (rename-aside) — 2026-10-22

Protection → Recovery points → **Restore in place…** restores a backup under the instance's own name without ever deleting anything. Backups' built-in in-place restore stops the instance, deletes it, then imports, so a failed import loses the original; this flow does not use it.

Steps:
1. **Move the original aside.** The instance must already be **stopped** (Dashboard never stops one here). You choose the new name (default `<name>-pre-restore-<date>`) and type the instance name. Dashboard queues a durable `rename-instance` operation bound to the instance UUID; Control renames it and Dashboard confirms the old name is gone and the new one exists. Nothing is deleted or started.
2. **Normal reviewed restore.** The existing "Restore as new" review opens with the original name prefilled. It is unchanged: pool and member selection, compatibility checks, device isolation, stopped import with autostart disabled and a fresh UUID, post-import checks and a persistent recovery job. If the original no longer exists, step 1 is skipped.

If the restore fails or is uncertain, the original is still there under its new name; nothing is rolled back automatically (the recovery pipeline never cleans up after an uncertain outcome). After checking the target, rename it back, or delete the failed copy first, using the same rename (Control `POST /api/servers/:id/instances/:name/rename`). Remove the old copy afterwards with Delete instance once you are satisfied.

What changed in the services:
- **Control:** a new administrator-only `POST /api/servers/:serverId/instances/:name/rename` (new file `routes/instanceRename.js`, `renameInstance` in `lib/incusClient.js`, registered in `server.js`). It requires the reviewed UUID, a stopped instance and a free target name.
- **Backups:** the recovery route no longer rejects a destination name equal to the backup's instance name. Overwrite protection is unchanged: the existing "destination already exists" checks still run at review and again immediately before import, so the original name works only once it is free.
- **Dashboard:** `/servers/:id/instances/:name/rename` and the Restore in place dialog.

Notes: Backups schedules and stored backups are keyed by instance name, so the restored instance resumes the original's backup history and the renamed original has none; native deployment records are keyed by name and are not rewritten; a clustered instance keeps its member. Not built: stopping the instance for you, automatic rollback, and renaming from the instance details screen.

**Deploying needs all three images** (Control, Backups, Dashboard). The Dashboard button works only with the new Control; with the old Control the rename step fails cleanly with a 404 before anything changes. Code: Control `routes/instanceRename.js` + `test/instanceRename.test.js`; Backups `routes/workspaceRecovery.js` + `test/workspaceRecovery.test.js`; Dashboard `lib/native.js`, `public/workspace/native-ui.js`, `test/instance-rename.test.js`. The button itself has not been exercised in a browser.
