FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production PORT=8080

# Zero runtime dependencies: just the server and the static page.
COPY server.js package.json ./
COPY public ./public

RUN groupadd --gid 10001 appuser \
    && useradd --uid 10001 --gid appuser --no-create-home --shell /usr/sbin/nologin appuser

EXPOSE 8080
# Immutable, public release metadata; local builds report an unknown commit.
COPY build-info.cjs ./build-info.cjs
ARG ANVILONIX_BUILD_REVISION=unknown
RUN node build-info.cjs "$ANVILONIX_BUILD_REVISION"

USER 10001:10001
CMD ["node", "server.js"]
