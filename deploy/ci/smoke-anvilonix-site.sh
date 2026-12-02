#!/bin/sh
# Boot the image `build-image.sh` just built and smoke-test it from inside:
# the image has node but no curl, so the checks live in smoke-anvilonix-site.mjs.
# build-image.sh runs this before pushing any tag.
# Usage: deploy/ci/smoke-anvilonix-site.sh <app-dir>
set -eu

APP="${1:?usage: smoke-anvilonix-site.sh <app-dir>}"
# Mirrors the image tag build-image.sh builds and tests.
IMAGE="${CI_REGISTRY_IMAGE:-homelab}/$APP:ci"
VERSION=$(sed -nE 's/.*"version": *"([^"]+)".*/\1/p' "$APP/package.json" | head -1)
REVISION="${CI_COMMIT_SHA:-}"

CID=""
cleanup() {
  if [ -n "$CID" ]; then docker rm -f "$CID" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT INT TERM

CID=$(docker run -d "$IMAGE")
docker cp deploy/ci/smoke-anvilonix-site.mjs "$CID:/tmp/smoke.mjs"
docker exec "$CID" node /tmp/smoke.mjs "$VERSION" "$REVISION"
