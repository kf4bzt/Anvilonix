# Account provisioning in Deploy and Backups — 2026-10-22

Identity audit → **Provision…** (shown on a user who is missing from, or has a different role in, Deploy or Backups). Workspace sign-in into those apps needs an existing local account with the same username, and each app applies its own role; this closes the gaps the audit finds.

What it does, per app you tick: creates the missing account, or changes an existing account's role, to **Control's role for that user**. The role is read from Control by the Dashboard server and never accepted from the browser. Deploy and Backups both treat viewer, operator and admin.

Passwords: a new account gets a random 256-bit password that is hashed on the spot and never seen, returned or logged, so the account works for workspace sign-in only. To let someone log in directly, an administrator sets a password inside that app. Dashboard handles no password in this flow at all.

Safeguards:
- Dashboard needs an administrator session and the exact username typed; it only provisions users that exist in Control. A single-use, 30-second `account-management` code is minted per app.
- Each app redeems the code and requires that **your own username has a local administrator account there**, then validates the username (letters, digits, dot, dash, underscore, up to 64) and role itself.
- The app refuses to change your own role and refuses to demote the last local administrator. It never deletes accounts and never resets an existing password.
- Idempotent: an account that already matches reports "already matched". Results are shown per app, so one app failing (for example not yet updated) does not hide the other's result.
- Each app writes one structured audit line to its container log (`account-created` or `account-role-changed`, with the acting administrator, username and role, never a password).

Not built: deleting or disabling accounts in Deploy or Backups, resetting their passwords, giving a user a different role in an app than in Control, and provisioning in Control itself (use Administration → Users).

Code: Dashboard `lib/identity.js`, `app.js`, `public/workspace/native-ui.js`, `test/identity.test.js`; Backups and Deploy `routes/workspaceAccounts.js` with tests (new, registered in each `server.js`), and `setRole` in Deploy's `lib/userStore.js`. Deploying needs the Dashboard, Backups and Deploy images. The dialog has not been exercised in a browser.
