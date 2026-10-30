#!/usr/bin/env bash
# Import a bundle made by export-incus-control-from-k3s.sh and start
# incus-control from the published image. Run on docker-host, as root:
#
#   deploy/docker/import-incus-control.sh /root/incus-control-export
#
# The existing ./data is kept as data.pre-import-<timestamp>, and .env as
# .env.pre-import-<timestamp>, so this can be undone by moving them back.
set -euo pipefail

BUNDLE="$(cd "${1:?usage: $0 <bundle-dir>}" && pwd)"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../incus-control" && pwd)"
STAMP=$(date +%Y%m%d-%H%M%S)
APP_UID=10001

for f in k3s.env config.production.json data/users.json data/servers.json data/tls/client.key; do
  [ -f "$BUNDLE/$f" ] || { echo "bundle is missing $f" >&2; exit 1; }
done
[ -f "$APP_DIR/.env" ] || { echo "$APP_DIR/.env not found; copy .env.example and fill it in first" >&2; exit 1; }

cd "$APP_DIR"
echo "Stopping the current incus-control..."
docker compose down

echo "Keeping the old state as data.pre-import-$STAMP and .env.pre-import-$STAMP"
[ -d data ] && mv data "data.pre-import-$STAMP"
cp -p .env ".env.pre-import-$STAMP"
[ -f config.production.json ] && cp -p config.production.json "config.production.json.pre-import-$STAMP"

cp -a "$BUNDLE/data" data
cp "$BUNDLE/config.production.json" config.production.json
chown -R "$APP_UID:$APP_UID" data
chmod 600 data/tls/client.key

# Take the K3s values for these keys; keep everything else in .env as it is
# (ANVILONIX_* must keep matching this host's anvilonix-backups).
while IFS='=' read -r key value; do
  [ -n "$key" ] || continue
  if grep -q "^$key=" .env; then
    tmp=$(mktemp); awk -v k="$key" -v v="$value" -F= 'BEGIN{OFS="="} $1==k {print k, v; next} {print}' .env > "$tmp"
    cat "$tmp" > .env; rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
done < "$BUNDLE/k3s.env"

echo "Pulling and starting the published image..."
docker compose pull
docker compose up -d

for _ in $(seq 1 30); do
  status=$(docker inspect -f '{{.State.Health.Status}}' incus-control 2>/dev/null || echo starting)
  [ "$status" = healthy ] && break
  sleep 2
done
echo "incus-control: $status ($(docker inspect -f '{{.Config.Image}}' incus-control))"
[ "$status" = healthy ] || { echo "not healthy; check: docker logs incus-control" >&2; exit 1; }
echo "Imported. Delete $BUNDLE once you've checked the app; it contains secrets."
