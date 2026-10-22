# Custom and community service templates — 2026-10-22

Deploy → Service library → **Import template** accepts the portable template JSON already used by the Deploy app (`schemaVersion` 1), pasted or from a file. Custom templates appear beside the built-ins with a Custom badge and deploy through the same reviewed flow. **Export** downloads any template as portable JSON; **Remove** deletes a custom one after exact-id confirmation. Built-ins cannot be changed or removed.

Import is a review, not a one-click add. The review shows the image, type, resources, profiles, ports, inputs and the full cloud-init text, then requires the exact template id. It is bound to the administrator session and expires after five minutes. Cloud-init runs as root inside the new instance, so import only templates you have read. The deploy review shows the rendered specification again before anything is created.

Validation reuses `validateTemplate`/`buildDeploySpec`: unknown fields are rejected rather than ignored, and the template is test-rendered with sample inputs before it can be reviewed. IDs may not collide with built-ins or existing custom templates; to import a variant, change its id. At most 100 custom templates are kept. The template review route accepts up to 256 KB so large cloud-init fits; every other route keeps the 16 KB limit.

Storage: `custom-templates.json` in the workspace data directory, atomically replaced, alongside the other stores. Legacy Deploy's `data/custom-templates.json` is not read or migrated: export from Deploy and import here, one at a time. Removing a template never touches instances already deployed from it. Templates that omit CPU, memory or disk show 1 vCPU, 1GiB and 10GiB as form defaults, which the deploy review then sends explicitly.

See `lib/native.js`, `public/workspace/native-ui.js` and `test/custom-templates.test.js`.
