FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node package.json *.js ./
COPY --chown=node:node public ./public
# Immutable, public release metadata; local builds report an unknown commit.
COPY build-info.cjs ./build-info.cjs
ARG ANVILONIX_BUILD_REVISION=unknown
RUN node build-info.cjs "$ANVILONIX_BUILD_REVISION"

# Fixed UID/GID like the other Anvilonix images. History (history.json) lives in /app/data;
# mount a volume there to keep it across upgrades (a new named volume takes this ownership).
RUN addgroup -g 10001 -S appuser && adduser -u 10001 -S -G appuser -H appuser && mkdir -p /app/data && chown 10001:10001 /app/data
USER 10001:10001
ENV HOST=0.0.0.0 PORT=8090
EXPOSE 8090
CMD ["node", "server.js"]
