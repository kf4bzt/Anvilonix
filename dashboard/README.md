# Dashboard (dashboard.timsseclab.com)

Static informational site about the Incus homelab project. Built with nginx:alpine.

## Install with Docker

Needs Docker Engine with the Compose plugin.

```bash
docker network create anvilonix-net  # once per host; shared by the Anvilonix apps
cp .env.example .env                 # optional; defaults work
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/dashboard`, at the version pinned in
`docker-compose.yml`. To run another version, set `IMAGE_TAG` in `.env`; to upgrade,
`docker compose pull && docker compose up -d`. It listens on port 8086 (`PUBLISH_PORT`).

It keeps no data.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.
