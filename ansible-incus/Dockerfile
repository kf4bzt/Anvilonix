# Neon Ansible Control Panel — runs the app WITH ansible tooling in one image.
FROM node:22-bookworm-slim

# Ansible + ansible-lint + ansible-vault (ansible-core ships vault; lint is separate).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ansible ansible-lint openssh-client \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .

ENV CONFIG_PATH=/app/config.json
EXPOSE 8080
CMD ["node", "server.js"]
