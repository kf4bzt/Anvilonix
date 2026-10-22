# Read-only Dashboard roles — 2026-10-22

Control accounts with the **viewer** or **operator** role can now sign in to Dashboard. They get a read-only workspace: Overview, Infrastructure and Monitoring pages showing the fleet, instances and alerts that their own Control session is allowed to read. Operators are deliberately treated exactly like viewers here: no action buttons, no deployments, no consoles, no backups. Accounts with any other role are refused at sign-in.

**Default-deny.** Only `/api/auth/me` and `/api/dashboard` accept non-administrators (`authAny`). Every other route, including all `/api/workspace/*` routes, `/sso/authorize`, consoles, graphical sessions and the Gateway, keeps the administrator check, so a route added later is administrator-only unless it is explicitly opened. The role is re-read from Control on every request, so demoting an administrator takes effect on their next call, and the read-only dashboard is cached separately so an old administrator snapshot is never served to a demoted session.

**What a read-only user never receives:** anything fetched with Dashboard's integration credentials (Deploy deployments, Monitoring samples, Backups status and Longhorn protection), Dashboard's operation history, application launch links or SSO codes. Those sources show as not configured. Fleet, alert and audit data come from the user's own Control session, so Control's own role rules decide what appears; the audit feed is typically administrator-only in Control and so simply shows as unavailable.

The browser side hides the other pages, redirects them to Overview, removes links to them, hides the alert-rule editor, and shows a read-only banner. These are conveniences only; the server checks are what enforce access, and tests exercise sixteen management routes with a read-only session and assert that no write reaches Control.

Not built: any extra capability for operators (power actions, backup requests), per-resource scoping, and a Control-side change. Monitoring and Protection views for read-only users would need their own redacted projections of the integration data, which is a separate piece of work.

Code: `authAny`/`auth` and the read-only `/api/dashboard` branch in `app.js`, role handling in `public/workspace/workspace.js`, `test/read-only-roles.test.js`. Deploying needs only the Dashboard image. Browser-checked against a local mock Control with viewer and administrator accounts.
