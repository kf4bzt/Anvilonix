# Incus Control Deployment Guide

This release keeps the tested application behavior intact and adds a repeatable deployment workflow.

## Production: docker-host

Since 2026-10-30 production runs on `docker-host` (`192.168.1.223:8080`) from this directory's
`docker-compose.yml`, using the published image
`registry.timsseclab.com/kf4bzt/homelab/incus-control`. NPM forwards
`incus-lab.timsseclab.com` there. Settings and secrets are in `.env` and the mTLS material in
`data/tls/` on that host; none of it is committed. The poller in
[`deploy/docker`](../../deploy/docker/README.md) redeploys it when `main` changes this
directory. (It ran on K3s via ArgoCD before; that copy is scaled to 0.)

### Releasing a change

1. Set the new version in `package.json` and in the `${IMAGE_TAG:-…}` default in
   `docker-compose.yml`; they must match.
2. Commit, push `main`, and push the tag `incus-control-v<version>`. CI runs the tests, then
   builds and pushes `incus-control:<version>`; the build fails if the tag, `package.json` and
   the compose pin disagree.
3. The poller pulls and restarts the container within a few minutes of the image existing (it
   retries until then). Verify: `docker ps` shows it `(healthy)`, then sign in and confirm
   `/api/me` reports the new version.

### Rolling back

Revert the version commit and push; the poller goes back to the previous image, which stays in
the registry. Or set `IMAGE_TAG=<old version>` in `.env` and run `docker compose up -d`.

### Configuration specific to production

- Set `TRUST_PROXY=1` in `.env`, because traffic arrives through Nginx Proxy Manager. The login rate
  limiter keys on the client IP; without this it would see only the proxy's address.

## Install with Docker Compose

The steps below are for a new host. `docker-compose.yml` pulls the published image, so the
`docker compose build` steps are only needed to build from source; for that, add
`-f docker-compose.yml -f docker-compose.build.yml` to each `docker compose` command.

### 1. Prepare the host

Install Docker Engine and the Docker Compose plugin. Copy the project to the deployment host, then enter the project directory.

### 2. Create production files

```bash
cp .env.example .env
cp config.production.example.json config.production.json
mkdir -p data/tls
```

Generate a session secret and place it in `.env`:

```bash
openssl rand -hex 32
```

Never commit `.env`, `config.production.json`, `data/users.json`, or private keys.

### 3. Add the Incus client certificate

Place the certificate and private key at:

```text
data/tls/client.crt
data/tls/client.key
```

Trust the client certificate on each Incus server:

```bash
incus config trust add-certificate client.crt
```

Ensure the Incus API is reachable:

```bash
incus config set core.https_address :8443
```

Restrict TCP/8443 at the firewall to the control-panel host whenever possible.

### 4. Initialize the administrator

Build the image first:

```bash
docker compose build
```

Create the initial administrator interactively:

```bash
docker compose run --rm incus-control npm run init
```

The generated user database is stored under `./data` and persists across container replacement.

### 5. Start the application

```bash
docker compose up -d
```

Check status and logs:

```bash
docker compose ps
docker compose logs --tail=100 incus-control
```

Open `http://DEPLOYMENT-HOST:8080`.

## Smoke test

Complete these checks before considering the deployment successful:

1. `curl http://127.0.0.1:8080/healthz` returns an OK response.
2. Sign in with the administrator account.
3. Add one Incus server using its HTTPS address and SHA-256 certificate fingerprint.
4. Confirm host CPU, memory, storage, networks, profiles, and images load.
5. Start and stop a non-critical test instance.
6. Open its console and logs.
7. Create and delete a test snapshot.
8. Verify search, status filtering, refresh feedback, and mobile navigation.

## Backup

Stop writes briefly, then archive the persistent data and configuration:

```bash
docker compose stop incus-control
tar -czf incus-control-backup-$(date +%F-%H%M).tar.gz data config.production.json .env
docker compose start incus-control
```

Store backups somewhere other than the application host. The archive contains credentials and must be protected.

## Upgrade

```bash
cp -a incus-control incus-control.backup
# Replace application files with the new release, preserving .env, config.production.json, and data/
docker compose build --no-cache
docker compose up -d
docker compose ps
```

Run the smoke test after every upgrade.

## Rollback

```bash
docker compose down
# Restore the previous project files while preserving or restoring the matching data backup
docker compose build
docker compose up -d
```

## Reverse proxy and TLS

Do not expose plain HTTP directly to the internet. Put the application behind an HTTPS reverse proxy such as Caddy, Nginx, or Traefik. Forward WebSocket upgrade headers because console and live-log features use WebSockets.

When a proxy sits in front, set `TRUST_PROXY` (`1` for one proxy hop, or the proxy's CIDR) so the login rate limiter sees real client addresses; leave it unset when browsers connect directly.

### Nginx Proxy Manager console connections

Run **Connection Doctor** from the sidebar or **Diagnose connection** in the console
to test the browser’s actual WebSocket path separately from Incus and the guest.
See [Connection Doctor](../docs/CONNECTION_DOCTOR.md) for scope and result meanings.

For the `incus-lab.timsseclab.com` proxy host, enable **Websockets Support** in
**Proxy Hosts → Edit → Details**, then save. The console (`/console`) and live
log follow (`/logs-follow`) both require WebSocket upgrades to reach the app.

If console ticket creation succeeds but Shell and Serial console both disconnect,
check the browser Network panel for the `/console?ticket=…` request. A successful
upgrade returns **101 Switching Protocols**. A **404** can mean the proxy forwarded
an ordinary HTTP request instead of preserving the upgrade headers; the app does
not have an ordinary HTTP page at `/console`. Check Websockets Support and any
Advanced/custom-location directives that override `Upgrade`, `Connection`, or the
upstream HTTP version before changing the VM's guest-agent configuration. Do not
copy ticket query strings into logs or troubleshooting reports.

Suggested controls:

- HTTPS only
- Strong administrator password
- Restricted source networks or VPN access
- Firewall access to Incus TCP/8443 limited to this application host
- Regular backups of `data/`
- Unique production `SESSION_SECRET`

## systemd alternative

See **Install on bare metal** in the [README](../README.md#install-on-bare-metal). The unit,
`systemd/incus-control.service`, runs as the `incus-control` user with the code in
`/opt/incus-control`, settings in `/etc/incus-control` and data in `/var/lib/incus-control`
(`DATA_DIR`).
