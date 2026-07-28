# Incus Control Deployment Guide

This release keeps the tested application behavior intact and adds a repeatable deployment workflow.

## Recommended first deployment: Docker Compose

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

Suggested controls:

- HTTPS only
- Strong administrator password
- Restricted source networks or VPN access
- Firewall access to Incus TCP/8443 limited to this application host
- Regular backups of `data/`
- Unique production `SESSION_SECRET`

## systemd alternative

The supplied `systemd/incus-control.service` expects the project at `/opt/incus-control`, Node at `/usr/bin/node`, and configuration at `/opt/incus-control/config.json`.

Install production dependencies and initialize once:

```bash
cd /opt/incus-control
npm ci --omit=dev
npm run init
sudo cp systemd/incus-control.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now incus-control
sudo systemctl status incus-control
```

For systemd production use, protect `config.json`, `data/users.json`, and `data/tls/client.key` with restrictive filesystem permissions.
