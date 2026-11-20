# Wall displays

A wall display link opens the Dashboard straight to the wall display (`#wall`) on a spare
screen or TV, read-only, and keeps it signed in.

## Set up once

1. In the Dashboard, **Administration → API tokens**: create a token with the **viewer**
   role, for example `Wall display`. (Or create a viewer account under Users, without
   two-factor sign-in.) An administrator token or account is refused.
2. Set `DISPLAY_TOKEN` (or `DISPLAY_USERNAME` and `DISPLAY_PASSWORD`) for the Dashboard
   (the bundle: `deploy/anvilonix/.env`) and restart it: `docker compose up -d`.

## Add a screen

**Administration → Wall displays**: enter a name (for example "Lab TV") and choose
**Create display link**. The link is shown once; open it on the screen or bookmark it there.

- The screen shows only the wall display: no sidebar, palette or other pages.
- It stays signed in: the display session lasts 30 days and renews while the screen is in
  use, and it survives Dashboard restarts and updates.
- **Revoke** signs that screen out on its next refresh. Create a new link to reconnect it.

## Security

- Only a SHA-256 hash of each key is stored (`display-keys.json` in the Dashboard's data
  directory). The key appears once, in the link; the browser drops it from the address bar
  after signing in.
- A display session can read only the identity and wall data (`GET /api/auth/me`,
  `GET /api/dashboard`); everything else returns 403. It never acts as an administrator.
- Wrong keys count toward the same rate limit as sign-in.
