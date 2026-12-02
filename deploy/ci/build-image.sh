#!/bin/sh
# Build one app's image and push it to this project's GitLab container
# registry. Called from .gitlab-ci.yml as `deploy/ci/build-image.sh <app-dir>`.
#
# What gets pushed depends on why the pipeline is running:
#   tag <app>-v<version>   -> :<version> and :latest (version must match package.json)
#   push to the default branch -> :edge and :sha-<short sha>
#   anything else (merge requests, other branches) -> built to prove it builds, not pushed
# Until the project's container registry is enabled, images are built but never pushed.
set -eu

APP="$1"
IMAGE="${CI_REGISTRY_IMAGE:-homelab}/$APP"
TAGS=""
VERSION=""

if [ -n "${CI_COMMIT_TAG:-}" ]; then
  VERSION="${CI_COMMIT_TAG#"$APP"-v}"
  if [ -f "$APP/package.json" ]; then
    PKG_VERSION=$(grep -m1 '"version"' "$APP/package.json" | sed -E 's/.*"version": *"([^"]+)".*/\1/')
    if [ "$VERSION" != "$PKG_VERSION" ]; then
      echo "Tag $CI_COMMIT_TAG says $VERSION but $APP/package.json says $PKG_VERSION" >&2
      exit 1
    fi
  fi
  # docker-compose.yml pins the version users get by default; a release must
  # ship with that pin pointing at itself.
  PINNED=$(sed -nE 's/.*\$\{IMAGE_TAG:-([^}]+)\}.*/\1/p' "$APP/docker-compose.yml" | head -1)
  if [ -n "$PINNED" ] && [ "$PINNED" != "$VERSION" ]; then
    echo "Tag $CI_COMMIT_TAG says $VERSION but $APP/docker-compose.yml pins IMAGE_TAG to $PINNED" >&2
    exit 1
  fi
  TAGS="$VERSION latest"
elif [ "${CI_PIPELINE_SOURCE:-}" != "merge_request_event" ] && [ "${CI_COMMIT_BRANCH:-}" = "${CI_DEFAULT_BRANCH:-}" ]; then
  TAGS="edge sha-$CI_COMMIT_SHORT_SHA"
fi

docker build --pull \
  --build-arg "ANVILONIX_BUILD_REVISION=$CI_COMMIT_SHA" \
  --label "org.opencontainers.image.source=$CI_PROJECT_URL" \
  --label "org.opencontainers.image.revision=$CI_COMMIT_SHA" \
  --label "org.opencontainers.image.version=${VERSION:-$CI_COMMIT_SHORT_SHA}" \
  -t "$IMAGE:ci" "$APP"

# An app may ship deploy/ci/smoke-<app>.sh; run it before any tag is pushed so a
# packaging regression cannot reach the registry.
if [ -f "deploy/ci/smoke-$APP.sh" ]; then
  echo "Smoke-testing $IMAGE:ci"
  sh "deploy/ci/smoke-$APP.sh" "$APP"
fi

if [ -z "${CI_REGISTRY_IMAGE:-}" ]; then
  echo "Built $IMAGE (not pushed: the container registry is not enabled for this project)"
  exit 0
fi
if [ -z "$TAGS" ]; then
  echo "Built $IMAGE (not pushed: not a release tag or $CI_DEFAULT_BRANCH push)"
  exit 0
fi

echo "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"
for tag in $TAGS; do
  docker tag "$IMAGE:ci" "$IMAGE:$tag"
  docker push "$IMAGE:$tag"
done
