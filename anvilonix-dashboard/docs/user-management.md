# Control user management — 2026-10-22

Administration → **Users** lists Control's accounts and lets an administrator add a user, change a role, reset a password and delete a user. Dashboard calls Control's existing admin-only `/api/users` with the signed-in administrator's own session; Control stores the accounts, hashes passwords and enforces roles. No new credentials, tokens or storage are added to Dashboard, and a test confirms a submitted password never reaches Dashboard's data files.

Checks Dashboard adds because Control lacks them: usernames are 1–64 letters, digits, dot, dash or underscore; passwords are 12–128 characters with no line breaks (Control accepts any non-empty password); role changes and password resets need the exact username typed; deletion needs the exact username; you cannot change your own role or delete your own account. Control itself refuses to demote or delete the last administrator and returns the same user-facing errors for duplicate names. Passwords are write-only: they are never returned or shown again.

Limits, deliberately:
- **Dashboard sign-in is still administrator-only.** A viewer or operator you create here can use Control but cannot sign in to Dashboard. Read-only and operator access to Dashboard is a separate, larger change because Dashboard also reads Deploy, Monitoring and Backups with service credentials that a non-admin must not see.
- **Deploy and Backups keep separate accounts.** Workspace sign-in into those apps needs a same-named local account. Use **Identity audit** to find gaps; creating or removing accounts in those apps is not built.
- Changing a password or role does not end the user's existing Control sessions (Control re-reads the persisted role on each request, so a demotion takes effect on the next call; a changed password does not revoke a live session). Deleting a user stops their sessions working at their next request.
- No audit record is kept by Dashboard; Control's own logging applies.

Code: `lib/users.js`, the `/users` routes in `lib/native.js`, `manageUsers` in `public/workspace/native-ui.js`, `test/users.test.js`. Deploying needs only the Dashboard image.
