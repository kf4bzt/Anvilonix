#!/usr/bin/env bash
# Import a bundle made by export-anvilonix-monitoring-from-k3s.sh and start
# anvilonix-monitoring from the published image. Run on docker-host, as root:
#
#   deploy/docker/import-anvilonix-monitoring.sh /root/anvilonix-monitoring-export
#
# An existing .env is kept as .env.pre-import-<timestamp>. K3s keeps serving
# until switch-anvilonix-monitoring-to-docker-host.sh runs; the app keeps no
# data, so the two copies running side by side for a while is harmless.
set -euo pipefail

BUNDLE="$(cd "${1:?usage: $0 <bundle-dir>}" && pwd)"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../anvilonix-monitoring" && pwd)"
STAMP=$(date +%Y%m%d-%H%M%S)

[ -f "$BUNDLE/k3s.env" ] || { echo "bundle is missing k3s.env" >&2; exit 1; }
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

echo "Pulling and starting the published image..."
docker compose pull
docker compose up -d

for _ in $(seq 1 30); do
  status=$(docker inspect -f '{{.State.Health.Status}}' anvilonix-monitoring 2>/dev/null || echo starting)
  [ "$status" = healthy ] && break
  sleep 2
done
echo "anvilonix-monitoring: $status ($(docker inspect -f '{{.Config.Image}}' anvilonix-monitoring))"
[ "$status" = healthy ] || { echo "not healthy; check: docker logs anvilonix-monitoring" >&2; exit 1; }
echo "Imported. Delete $BUNDLE once you've checked the app; it contains secrets."
