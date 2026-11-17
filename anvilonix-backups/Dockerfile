# Anvilonix Backups — thin Node image; talks to Incus over the network via mTLS.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV CONFIG_PATH=/app/config.json
EXPOSE 8080

# Explicit, fixed UID/GID (not the base image's built-in `node` user), same
# reasoning as incus-control's Dockerfile: the k8s manifest's
# securityContext.runAsUser/fsGroup references a known, self-defined value.
RUN groupadd --gid 10001 appuser \
    && useradd --uid 10001 --gid appuser --no-create-home --shell /usr/sbin/nologin appuser
# Immutable, public release metadata; local builds report an unknown commit.
COPY build-info.cjs ./build-info.cjs
ARG ANVILONIX_BUILD_REVISION=unknown
RUN node build-info.cjs "$ANVILONIX_BUILD_REVISION"

USER appuser

CMD ["node", "server.js"]
