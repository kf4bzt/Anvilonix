# Incus Control v0.2.0-alpha.16

## Editable automatic workload naming

- Image Center launches now suggest a unique workload name from the selected image.
- Suggestions use a predictable numbered format such as `ubuntu-24-04-01`.
- Existing instance names are checked before a suggestion is shown.
- Administrators can freely replace the suggestion with a custom name.
- A **Suggest** button generates the next available name without changing the selected image or launch settings.
- The normal backend validation remains authoritative at launch time.
