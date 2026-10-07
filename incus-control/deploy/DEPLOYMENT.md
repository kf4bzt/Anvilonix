# Incus Control Deployment Guide

This release keeps the tested application behavior intact and adds a repeatable deployment workflow.

## Production: K3s via ArgoCD

Production runs on the K3s cluster. ArgoCD (`argocd/applications.yaml`) auto-syncs
[`k8s/incus-control`](../../k8s/incus-control) from `main` with `prune` and `selfHeal`, so the
manifests in git are the source of truth — don't edit live objects.

The image is built and pushed by hand to the cluster's private registry; ArgoCD only syncs
manifests, it does not build images.

### Deploying a change

1. From a checkout on `docker-host` (its Docker daemon trusts the registry), build and push a new
   tag, e.g. `v184`:

   ```bash
   cd incus-control
   docker build -t 192.168.1.174:5000/incus-control:v184 .
   docker push 192.168.1.174:5000/incus-control:v184
   ```

2. In `k8s/incus-control/deployment.yaml`, set the new tag on **both** the `fix-data-perms`
   initContainer and the `app` container, and set `APP_VERSION` to match.
3. Commit and push to `main`. ArgoCD syncs; the Deployment uses `Recreate` (the data volume is
   ReadWriteOnce), so expect a brief outage while the pod restarts.
4. Verify: `kubectl -n incus-control rollout status deploy/incus-control`, then sign in and confirm `/api/me` reports the new version.

### Rolling back

Revert the tag/`APP_VERSION` commit and push. Old tags stay in the registry, so the previous image
is still there — keep every deployed `vN` rather than pruning.

### Configuration specific to K3s

- `SESSION_SECRET`, `BACKUP_SECRET`, the Anvilonix tokens, `MONITORING_TOKEN` and the Incus client
  certificate are Kubernetes Secrets, created by hand and never committed.
- `TRUST_PROXY=1` is set because traffic arrives through Nginx Proxy Manager. The login rate
  limiter keys on the client IP; without this it would see only the proxy's address.
- Registry data lives on a Longhorn volume — see the K3s runbook
  (`docs/superpowers/plans/2026-09-29-k3s-cluster-rebuild-runbook.md`) before touching nodes.

## Alternative: Docker Compose

Use this for a standalone host or local testing; it is not the production path.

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
