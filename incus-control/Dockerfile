# Incus Control — thin Node image; talks to Incus over the network via mTLS.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# git: shelled out to by lib/gitopsFetch.js to clone a GitOps source repo per
# reconcile tick — real git rather than a pure-JS reimplementation, for
# correct auth/protocol handling. ca-certificates is listed explicitly: the slim
# base image has no CA bundle and --no-install-recommends skips git's, so without
# it every https:// clone fails certificate verification.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY . .
# COPY keeps the build context's file modes; a checkout made under a restrictive
# umask (e.g. root's 077 on the deploy host) would leave the app unreadable by
# the non-root user below. Normalize to world-readable, still root-owned.
RUN find /app -path /app/node_modules -prune -o -exec chmod a+rX {} +
ENV CONFIG_PATH=/app/config.json
EXPOSE 8080

# Explicit, fixed UID/GID (not the base image's built-in `node` user) so the
# k8s manifest's securityContext.runAsUser/fsGroup can reference a known,
# self-defined value rather than an assumption about the base image.
RUN groupadd --gid 10001 appuser \
    && useradd --uid 10001 --gid appuser --no-create-home --shell /usr/sbin/nologin appuser
# Immutable, public release metadata; local builds report an unknown commit.
COPY build-info.cjs ./build-info.cjs
ARG ANVILONIX_BUILD_REVISION=unknown
RUN node build-info.cjs "$ANVILONIX_BUILD_REVISION"

USER appuser

CMD ["node", "server.js"]
