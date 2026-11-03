# Lab deployment — 2026-10-08

> **Historical.** This records the first deployment, on K3s. Since 2026-11-02 the
> dashboard runs on `docker-host` (`192.168.1.223:8083`) from its Docker Compose
> file, and NPM forwards `dashboard.timsseclab.com` there. The K3s Service
> (`192.168.1.180`) and Traefik ingress were removed on 2026-11-03. See
> [`deploy/docker/README.md`](../../deploy/docker/README.md) and the
> [migration plan](../../docs/superpowers/plans/2026-10-30-docker-and-bare-metal-migration.md).

Dashboard is live at **https://dashboard.timsseclab.com** in namespace `anvilonix-dashboard`, service `192.168.1.180:8083`. Sign in with your existing Incus Control administrator account.

The four data integrations have been verified against the live K3S services. Workspace sign-in was verified in the browser for Control, Deploy, Monitoring, and Backups. Control/Backups use the existing `kf4bzt` account. Deploy has a newly approved matching administrator; its generated fallback credentials are stored in `anvilonix-deploy/.env.dashboard-user` (0600, ignored). Existing logins remain available.

Dashboard's session and service integration credentials are in `anvilonix-dashboard/anvilonix-dashboard-config`. Each destination app has its own `anvilonix-workspace-sso` Secret. No values are stored in these manifests. SSO browser origin is `https://dashboard.timsseclab.com`. Launch/callback origins use the existing HTTPS hosts incus-lab, deploy, monitor, and incus-backups under timsseclab.com. Dashboard uses Secure cookies and trusts one forwarding hop through NPM.

Argo CD Applications for Control, Backups, and Monitoring use approved Kustomize image and Secret-reference overrides so GitOps keeps the new pinned images. Exact patches are saved alongside this document. Deployment manifests were updated locally; no GitLab push was performed. Future Application recreation from Git must include these overrides, or the updated image/Secret references must be committed and pushed first.

Dashboard uses a single active replica with Recreate updates because sessions and one-use codes are in memory. A restart requires signing in again. App sessions survive Dashboard logout until app logout/expiry. Dashboard is administrator-only in this first release.

## Public hostname configured

NPM at `http://192.168.1.17:81/` now routes `dashboard.timsseclab.com` to `http://192.168.1.180:8083`, using its existing `timsseclab.com, *.timsseclab.com` wildcard certificate, Force SSL, HTTP/2, and Block Common Exploits. The proxy host is Online and the public HTTPS login page was verified in the browser. No new certificate was issued.

Dashboard has COOKIE_SECURE=true and TRUST_PROXY=true (one hop). All four SSO Secrets now use SSO_DASHBOARD_URL=https://dashboard.timsseclab.com and their corresponding HTTPS SSO_PUBLIC_URL. Server-to-server URLs remain internal K3S services. Use the HTTPS hostname to sign in; the LAN address is the proxy upstream and no longer supports browser sign-in with Secure cookies.

## Validation

- Dashboard: 11 tests passing.
- Incus Control: 1,342 tests passing.
- Deploy: 37 tests passing.
- Backups: 228 tests passing.
- Monitoring: 4 tests passing.
- All three existing Argo-managed apps synced/healthy after their approved overrides.
- Browser: live Dashboard data, Control login, and shared launches to all four apps.
- No instances or backup data were created or deleted while testing Dashboard.
