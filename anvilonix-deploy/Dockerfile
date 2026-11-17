# Rebuilt from the build history of the image that ran in production
# (hardening-20261022-r1); the original Dockerfile was not kept.
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production CONFIG_PATH=/app/config.json
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && groupadd --gid 10001 appuser \
    && useradd --uid 10001 --gid appuser --no-create-home --shell /usr/sbin/nologin appuser \
    && mkdir /app/data \
    && chown 10001:10001 /app/data
COPY server.js sso-client.js ./
COPY lib ./lib
COPY auth ./auth
COPY routes ./routes
COPY public ./public
COPY bin ./bin
EXPOSE 8082
# Immutable, public release metadata; local builds report an unknown commit.
COPY build-info.cjs ./build-info.cjs
ARG ANVILONIX_BUILD_REVISION=unknown
RUN node build-info.cjs "$ANVILONIX_BUILD_REVISION"

USER 10001:10001
CMD ["node", "server.js"]
