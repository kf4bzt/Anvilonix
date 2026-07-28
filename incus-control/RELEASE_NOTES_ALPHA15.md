# Incus Control v0.2.0-alpha.15

## Image Center direct launch

- Adds **Launch container** and **Launch VM** actions directly to matching catalog rows.
- Supports remote catalog and local images.
- Preselects the workload type and image in the existing creation workflow.
- Adds image-source context and an inline launch review.
- Adds optional **Start after creation**, enabled by default.
- Reuses the existing RBAC-protected instance creation API.
- Keeps viewers read-only by hiding launch actions through the existing `op-only` policy.
