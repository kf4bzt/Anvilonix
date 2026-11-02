# Cloudflare Access token verifier for Anvilonix Gateway. Recovered from the
# image that ran in production (anvilonix-gateway-access:20261015-r1), which
# was layered on the dashboard image; it needs only Node and jose.
FROM node:22-alpine
WORKDIR /auth
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.mjs access.mjs profiles.mjs ./
USER 10001:10001
CMD ["node", "server.mjs"]
