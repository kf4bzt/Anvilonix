# Incus Control v0.2.0-alpha.9

## Recovery Intelligence

This milestone turns the Recovery Center from a snapshot inventory into a clearer operational safety view.

### Added

- Recovery shield and score in the main instance table
- One-click jump from an instance shield to its Recovery workspace
- Fleet-wide Recovery Confidence score
- Recovery Advisor recommendations for missing, stale, unscheduled, excessive, or unclear recovery coverage
- Persistent recovery metadata stored by Incus Control
- Meaningful labels, purpose, milestone status, and administrator notes attached to native Incus snapshots
- Recovery notes displayed directly in the timeline
- Background recovery-health evaluation after a server is selected

### Storage

Native snapshots remain in Incus storage. Incus Control stores only the descriptive recovery metadata in `data/recovery-metadata.json`.
