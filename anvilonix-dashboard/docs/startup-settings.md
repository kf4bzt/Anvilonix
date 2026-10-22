# Instance startup settings

Infrastructure → instance → Startup settings supports instance-local auto-start, startup priority and post-start delay for running and stopped containers/VMs. Saving issues no power action and changes no profile configuration. Auto-start controls future Incus daemon/host startup, not unexpected guest exit or application health.

Blank values remove instance-local overrides and inherit profiles. When no profile supplies auto-start, Incus restores last state. Explicit last-state can override a profile that otherwise always starts an instance. Explicit false prevents automatic startup and true requests automatic startup; it does not start an instance immediately.

Unset priority is deliberately distinct from explicit zero: Incus can start instances without a priority ahead of explicitly prioritised instances, with parallelism. Among explicit priorities, higher values start first. This does not establish cross-host ordering, service dependencies or application readiness. Delay is in seconds AFTER starting this instance, before the next instance starts; it is not a pre-start delay. The editor accepts priorities -1000 through 1000 and delays 0 through 3600 seconds; blank preserves inheritance.

The form previews changed local overrides and the resulting effective values/source. Five-minute review tickets bind instance identity, user session, connection and intent. Control rechecks instance/profile ETags, UUID, placement and power state and uses a conditional configuration write, preserving unrelated keys/devices/profiles. Post-apply checks confirm the selected settings and configuration preservation. External administrators can still race with checks; uncertain outcomes require inspection and are never automatically retried or rolled back. Durable request IDs prevent duplicate Dashboard jobs.

Validation changes only a disposable stopped instance; host reboot ordering is not tested by restarting production hosts. Reference: https://linuxcontainers.org/incus/docs/main/reference/instance_options/#boot-related-options
