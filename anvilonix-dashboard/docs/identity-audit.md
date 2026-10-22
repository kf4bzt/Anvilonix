# Shared identity audit — 2026-10-22

Administration → **Identity audit** compares Control's users with the accounts in Deploy and Backups. Workspace sign-in into an app needs an existing account with the same username there, and each app then applies its own local role; nothing today shows where those accounts are missing or differ. The table lists each Control user with a per-app result (Matches, Role differs, No account, Unknown) and lists accounts in Deploy or Backups that have no Control user. Usernames compare case-insensitively. Monitoring uses its own Basic login and has no accounts to compare.

Read-only: no account, role, password or setting is created or changed. Dashboard reads Control's `/api/users` with your session, and asks Deploy and Backups through a new single-use, 30-second, audience-bound `identity-audit` code. Each app redeems it, requires that your username has a **local administrator** account there, and returns usernames and roles only, never hashes, capped at 500. An app that is not updated, unreachable, or where you lack a local admin account is shown as Unknown with the reason rather than failing the page.

Not built: operator/viewer access to Dashboard (it stays administrator-only), and creating or disabling users in one place. Both are separate, larger changes.

Code: Dashboard `lib/identity.js`, `app.js`, `public/workspace/native-ui.js`, `test/identity.test.js`; Backups and Deploy `routes/workspaceIdentity.js` (new, registered in each `server.js`, with `test/workspaceIdentity.test.js`). Deploying needs the Dashboard, Backups and Deploy images; Deploy was not part of the previous rollout.
