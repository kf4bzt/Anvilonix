# Incus Control v0.2.0-alpha.23 — Production Foundations

Alpha 23 begins the transition from feature alpha to a dependable operations platform.

## Theme control

Standard Dark is now the calm default. Neon Operations remains available from the top bar and the preference persists in the browser.

## Durable recommendations

Resolved and dismissed recommendation states are stored on disk per user and Incus server. They survive page reloads and application restarts.

## Operational audit foundation

Recommendation lifecycle changes produce immutable audit entries containing user, role, resource, action, outcome, server, and timestamp. Administrators can query `/api/operations/audit`.

## Runtime probes

- `/healthz` is a dependency-free liveness probe.
- `/readyz` validates configuration and the durable operational store.

## Upgrade note

Mount the application `data` directory persistently. Alpha 23 creates `data/operations.json` automatically.
