# Incus Control — thin Node image; talks to Incus over the network via mTLS.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV CONFIG_PATH=/app/config.json
EXPOSE 8080
CMD ["node", "server.js"]
