# Incus Control v0.2.0-alpha.9.1

This hotfix restores backward compatibility for the snapshots API. Snapshots without Recovery Center metadata retain the original normalized response shape. The `metadata` property is included only when descriptive recovery metadata actually exists.
