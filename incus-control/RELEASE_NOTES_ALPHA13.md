# Incus Control v0.2.0-alpha.13

## Image Center catalog refinement

The Image Center now keeps container images and virtual machine images in separate operational catalogs. Each catalog can be switched independently between the trusted remote catalog and images already stored locally.

## Fixes

- Fixed the Local Images button, which previously relied on an inline handler that could not access module-scoped JavaScript functions.
- Added clearer workload-specific counts and empty states.

## Compatibility

No backend API contracts changed.
