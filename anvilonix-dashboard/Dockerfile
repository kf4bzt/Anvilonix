FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY app.js server.js ./
COPY lib ./lib
COPY public ./public
RUN groupadd -g 10001 appuser && useradd -u 10001 -g appuser --no-create-home appuser && chmod -R a+rX /app && mkdir /data && chown 10001:10001 /data
# Immutable, public release metadata; local builds report an unknown commit.
COPY build-info.cjs ./build-info.cjs
ARG ANVILONIX_BUILD_REVISION=unknown
RUN node build-info.cjs "$ANVILONIX_BUILD_REVISION"

USER 10001:10001
EXPOSE 8083
CMD ["node", "server.js"]
