# Caddy with the Cloudflare DNS module, for ACME DNS challenges. Rebuilt from
# the binary that ran in production (cloudflare-20261015-r1): Caddy v2.11.7
# with github.com/caddy-dns/cloudflare v0.2.4.
FROM caddy:2.11.7-builder-alpine@sha256:95a5e7e2692b5eb9545aadc5b90a39f6f509bee59c9508a493f83ee902eaef63 AS builder
RUN xcaddy build v2.11.7 --with github.com/caddy-dns/cloudflare@v0.2.4

FROM caddy:2.11.7-alpine@sha256:d8542f48d34a9cf4e4c11a478865229840e87e4c96ea3f439101f31a5d35f75f
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
# The gateway listens above port 1024 and does not need file capabilities.
RUN setcap -r /usr/bin/caddy
