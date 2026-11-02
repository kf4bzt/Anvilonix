#!/usr/bin/env bash
# Import a bundle made by export-anvilonix-dashboard-from-k3s.sh and start
# anvilonix-dashboard from the published image. Run on docker-host, as root:
#
#   deploy/docker/import-anvilonix-dashboard.sh /root/anvilonix-dashboard-export
#
# Anything already in the workspace-data volume is saved to
# /root/anvilonix-dashboard-data.pre-import-<timestamp>.tar, and .env is kept
# as .env.pre-import-<timestamp>, so this can be undone.
set -euo pipefail

BUNDLE="$(cd "${1:?usage: $0 <bundle-dir>}" && pwd)"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../anvilonix-dashboard" && pwd)"
STAMP=$(date +%Y%m%d-%H%M%S)
APP_UID=10001

for f in k3s.env data/deployments.json data/operations.json; do
  [ -f "$BUNDLE/$f" ] || { echo "bundle is missing $f" >&2; exit 1; }
done
docker network inspect anvilonix-net >/dev/null

cd "$APP_DIR"
umask 077
if [ -f .env ]; then
  cp -p .env ".env.pre-import-$STAMP"
  echo "Kept the old .env as .env.pre-import-$STAMP"
else
  cp .env.example .env
fi

# Take the K3s values for these keys; keep everything else in .env as it is.
# ENVIRON, not awk -v, so backslashes in the values are kept as they are.
while IFS= read -r line; do
  key=${line%%=*}
  [ -n "$key" ] || continue
  if grep -q "^$key=" .env; then
    tmp=$(mktemp)
    K="$key" L="$line" awk -F= '$1 == ENVIRON["K"] {print ENVIRON["L"]; next} {print}' .env > "$tmp"
    cat "$tmp" > .env; rm -f "$tmp"
  else
    printf '%s\n' "$line" >> .env
  fi
done < "$BUNDLE/k3s.env"
chmod 600 .env

echo "Pulling the published image..."
docker compose pull
docker compose down

# The named volume (<project>_workspace-data); create creates it if needed.
docker compose create >/dev/null
volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' anvilonix-dashboard)
[ -n "$volume" ] || { echo "could not find the /data volume" >&2; exit 1; }
image=$(docker inspect -f '{{.Config.Image}}' anvilonix-dashboard)

# Load the data with the app's own image, as root only for the copy.
docker run --rm --user 0 --entrypoint sh \
  -v "$volume:/data" -v "$BUNDLE/data:/src:ro" -v /root:/backup \
  "$image" -c "
    set -e
    if [ -n \"\$(ls -A /data)\" ]; then
      tar -C /data -cf /backup/anvilonix-dashboard-data.pre-import-$STAMP.tar .
      echo 'Kept the old data as /root/anvilonix-dashboard-data.pre-import-$STAMP.tar'
      find /data -mindepth 1 -delete
    fi
    cp -a /src/. /data/
    chown -R $APP_UID:$APP_UID /data
    chmod 700 /data"

echo "Starting..."
docker compose up -d

status=down
for _ in $(seq 1 30); do
  if curl -fsS -m 3 http://127.0.0.1:"$(grep -oP '^PUBLISH_PORT=\K[0-9]+' .env || echo 8083)"/healthz >/dev/null 2>&1; then status=up; break; fi
  sleep 2
done
echo "anvilonix-dashboard: $status ($image)"
[ "$status" = up ] || { echo "not answering on /healthz; check: docker logs anvilonix-dashboard" >&2; exit 1; }
echo "Imported. Delete $BUNDLE once you've checked the app; it contains secrets."
