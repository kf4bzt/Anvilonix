# API tokens

API tokens let services and scripts use Incus Control without a person's username and
password, so they keep working when someone changes a password or turns on two-factor
sign-in. Use them for Deploy, the wall display and automation.

## Create one

**Administration → API tokens**: give it a name (for example `Deploy`), a role and an
optional expiry, then **Create token**. The token (`anx_…`) is shown once; copy it into
the service right away.

| Role | For |
|---|---|
| viewer | Read-only: the wall display, monitoring scripts |
| operator | Create and manage instances: Deploy |
| admin | Anything an administrator can do, except manage accounts and tokens (you confirm this when creating one) |

The list shows each token's role, who created it, when it was last used (updated at most
every 10 minutes) and when it expires. **Revoke** stops it immediately.

## Use one

- **Deploy:** in the bundle set `DEPLOY_CONTROL_TOKEN` and restart Deploy, or paste the
  token into Deploy's Incus Control Connection page (*API token*). A token saved in that
  page wins over `.env`.
- **Wall display:** set `DISPLAY_TOKEN` (a viewer token) for the Dashboard.
- **Scripts:** send `Authorization: Bearer anx_…` to Incus Control's API, for example
  `curl -H "Authorization: Bearer $TOKEN" http://incus-control:8080/api/servers`.

## Limits and security

- Needs Incus Control 0.2.0-alpha.69 or later.
- A token can never manage users, tokens, passwords or two-factor sign-in, whatever its role.
- Requests made with a token never receive a session cookie.
- Only a SHA-256 hash is stored (`api-tokens.json` in Control's data folder), plus the
  first characters (`anx_<id>`) to recognise it. Actions are audited as `token:<name>`.
- At most 50 tokens; names are unique.
