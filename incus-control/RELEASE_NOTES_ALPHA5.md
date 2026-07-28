# Incus Control v0.2.0-alpha.5

## Instance `/var/log` browser

The Logs workspace can now discover and read common plain-text log files directly from an instance's `/var/log` directory.

- Sources are grouped into **Incus** and **Instance /var/log**.
- Common files such as `syslog`, `messages`, `auth.log`, `daemon.log`, `kern.log`, and application `.log` files are shown when present.
- Compressed and known binary logs are intentionally excluded.
- Selected files use the existing search, refresh, and download controls.
- Live follow remains available only for the Incus console source.

For virtual machines, the Incus agent must be installed and running for file access to work. Containers are accessed directly through the Incus file API.
