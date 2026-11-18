# Anvilonix Hosts — Node API plus ansible-core and the SSH client in one image.
FROM node:22-bookworm-slim

# ca-certificates is explicit for the same reason as incus-control's image: the slim base
# has no CA bundle and --no-install-recommends would skip it.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ansible-core openssh-client ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 8086

# Fixed UID/GID like the other Anvilonix images; ./data must be owned by 10001. Unlike the
# other images the user has a home directory: Ansible's local temp files go under it.
RUN groupadd --gid 10001 appuser \
    && useradd --uid 10001 --gid appuser --create-home --shell /usr/sbin/nologin appuser \
    && mkdir -p /app/data && chown appuser:appuser /app/data
USER appuser

CMD ["node", "server.js"]
