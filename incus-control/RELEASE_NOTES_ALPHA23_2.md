# Incus Control v0.2.0-alpha.23.2

## Storage Center create-action fix

The Storage Center's **Create Pool** and **Refresh workspace** controls now use JavaScript module-safe event listeners.

Previously, the controls were rendered with inline `onclick` attributes. Because the frontend is loaded as an ES module, module-scoped functions are not exposed on `window`, so selecting **Create Pool** appeared to do nothing.

The corrected workflow opens the existing focused resource editor with the default storage-pool template and routes saves through the existing storage-pool API.
