# Incus Control v0.2.0-alpha.7

## Recovery Center

Alpha 7 turns the instance snapshot workspace into a recovery-focused operating experience.

### Added

- Recovery health score based on snapshot recency, count, scheduling, and retention configuration.
- Recovery status summary with last recovery point, automatic protection state, and recovery-point count.
- Purpose-driven recovery-point creation.
- Meaningful automatic names for software installs, package upgrades, configuration changes, networking, maintenance, experiments, and baselines.
- Milestone recovery points for important known-good states.
- Chronological recovery timeline with human-readable labels.
- Restore preview dialog that explains impact before execution.
- Protected workflows for restart, stop, and delete, with “Create recovery & continue” as the recommended path.
- Automatic protection policy wording around the native Incus snapshot scheduler.
- Project design principles and North Star documentation.

### Compatibility

Recovery points remain native Incus snapshots. Incus Control does not move or duplicate snapshot data.
