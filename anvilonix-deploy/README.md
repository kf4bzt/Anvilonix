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

## Local development

```bash
npm install
npm run init    # create the first admin user
npm start       # http://localhost:8082
npm test
```
