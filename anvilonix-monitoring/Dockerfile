FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node package.json *.js ./
COPY --chown=node:node public ./public
# Immutable, public release metadata; local builds report an unknown commit.
COPY build-info.cjs ./build-info.cjs
ARG ANVILONIX_BUILD_REVISION=unknown
RUN node build-info.cjs "$ANVILONIX_BUILD_REVISION"

USER node
ENV HOST=0.0.0.0 PORT=8090
EXPOSE 8090
CMD ["node", "server.js"]
