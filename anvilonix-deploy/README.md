# Anvilonix Deploy

Deploys applications onto Incus instances from templates (built-in and custom),
through [Incus Control](../incus-control). A small Node/Express app (see
[server.js](server.js)) with its own logins and optional workspace sign-in
through Anvilonix Dashboard.

The source here was recovered on 2026-11-02 from the image that last ran in
production (`hardening-20261022-r1`, version 0.5.0); it had never been committed.
The Dockerfile was rebuilt from that image's build history.

## Install with Docker

Needs Docker Engine with the Compose plugin.

```bash
docker network create anvilonix-net  # once per host; shared by the Anvilonix apps
cp .env.example .env                 # then set SESSION_SECRET and the Incus Control account
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/anvilonix-deploy`, at
the version pinned in `docker-compose.yml`. To run another version, set `IMAGE_TAG` in
`.env`; to upgrade, `docker compose pull && docker compose up -d`. It listens on port 8085
(`PUBLISH_PORT`; the container uses 8082).

Data lives in `./data` next to the compose file (users, deployment records, custom
templates, connection settings), owned by uid 10001. Back it up.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

## Install on bare metal

Runs from systemd as an unprivileged user, with the code read-only in `/opt/anvilonix-deploy`,
settings in `/etc/anvilonix-deploy` and data in `/var/lib/anvilonix-deploy`. Needs Node.js 20
or newer at `/usr/bin/node` (the distribution package is fine), npm, `git`, `openssl`, and a
reachable Incus Control with an account for Deploy to use. Run as root:

```bash
# 1. Code and dependencies (a release tag; bare metal needs 0.5.1 or later).
git clone --depth 1 --branch anvilonix-deploy-v0.5.1 \
  https://gitlab.timsseclab.com/kf4bzt/homelab.git /root/homelab-src
cp -a /root/homelab-src/anvilonix-deploy /opt/anvilonix-deploy && rm -rf /root/homelab-src
(cd /opt/anvilonix-deploy && npm ci --omit=dev)
chown -R root:root /opt/anvilonix-deploy && chmod -R a+rX,go-w /opt/anvilonix-deploy

# 2. Service user and settings. Set INCUS_CONTROL_URL to your Incus Control.
useradd --system --user-group --no-create-home --home-dir /nonexistent \
  --shell /usr/sbin/nologin anvilonix-deploy
install -d -m 0750 -o root -g anvilonix-deploy /etc/anvilonix-deploy
printf '%s\n' '{ "host": "0.0.0.0", "port": 8085 }' > /etc/anvilonix-deploy/config.json
chown root:anvilonix-deploy /etc/anvilonix-deploy/config.json
chmod 0640 /etc/anvilonix-deploy/config.json
install -m 0600 /dev/null /etc/anvilonix-deploy/anvilonix-deploy.env
printf '%s=%s\n' SESSION_SECRET "$(openssl rand -hex 32)" \
  INCUS_CONTROL_URL http://127.0.0.1:8080 > /etc/anvilonix-deploy/anvilonix-deploy.env
# Add INCUS_CONTROL_USERNAME and INCUS_CONTROL_PASSWORD (or INCUS_CONTROL_TOKEN) for the
# account Deploy uses, or enter the connection in the app's settings. Proxy and workspace
# sign-in settings are in .env.example.

# 3. Data directory and the first administrator (asks for a username and password).
install -d -m 0700 -o anvilonix-deploy -g anvilonix-deploy /var/lib/anvilonix-deploy
(umask 077; cd /opt/anvilonix-deploy
 USERS_PATH=/var/lib/anvilonix-deploy/users.json runuser -u anvilonix-deploy -- node bin/init.js)

# 4. Start it.
install -m 0644 /opt/anvilonix-deploy/systemd/anvilonix-deploy.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now anvilonix-deploy
sleep 3; curl -fsS http://127.0.0.1:8085/healthz
```

The service can write only `/var/lib/anvilonix-deploy`; logs go to the journal
(`journalctl -u anvilonix-deploy`).

**Upgrade:** `systemctl stop anvilonix-deploy`, replace `/opt/anvilonix-deploy` with the new
release (step 1), then `systemctl start anvilonix-deploy`.

**Back up** `/var/lib/anvilonix-deploy` (users, deployment records, custom templates,
connection settings) and `/etc/anvilonix-deploy`.

**Moving from Docker:** stop the container; copy the contents of `data/` into
`/var/lib/anvilonix-deploy` and `chown -R anvilonix-deploy:anvilonix-deploy` them; put the
`.env` app settings in `anvilonix-deploy.env`, with `INCUS_CONTROL_URL` pointing at an
address this host can reach (not the `incus-control` container name).

## Local development

```bash
npm install
npm run init    # create the first admin user
npm start       # http://localhost:8082
npm test
```

## Signing in to Incus Control with an API token

Deploy can use an Incus Control API token (`anx_…`, operator role) instead of a username
and password: create it in the Anvilonix Dashboard under Administration → API tokens, then
either set `INCUS_CONTROL_TOKEN` (the bundle: `DEPLOY_CONTROL_TOKEN`) or paste it into the
Incus Control Connection page. A token keeps working when someone changes a password or
turns on two-factor sign-in; revoking it in the Dashboard stops Deploy immediately, and
Deploy then says the token was rejected. Settings saved in the page win over environment
variables.
