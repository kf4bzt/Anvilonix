# Golden images: build new instances from a prepared one

**Status:** approved and built 2026-11-19. User guide: `anvilonix-dashboard/docs/golden-images.md`.

## Problem

An administrator sets up a container or VM by hand (packages, configuration files,
services) and wants to build more instances that start exactly like it. Control's old
"template from an existing instance" copied only settings (base image, CPU, memory,
profiles, network, ports), so every copy started again from the plain base image. That
feature is not ported. This design replaces it.

## Outcome

1. **Create image from instance** (Dashboard, instance actions, administrators): turns
   the instance's current disk into a local Incus image with a name (alias) and a
   description. The source keeps running.
2. **Save as a template** (optional, same dialog): a Dashboard template that uses that
   image with the source's CPU, memory, profiles, network and container ports, so Deploy
   builds copies of it.
3. **Published images** under Local images: lists images created this way, with their
   source instance and date, and deletes one after typing its name.

## How Control publishes (one long request, `POST /api/servers/:id/instances/:name/publish-image`)

1. Re-read the instance; its UUID must match the review, and the alias must be free.
2. Snapshot the source (`anvilonix-publish-<time>`). Nothing else touches the source.
3. **Prepare for copying (default on):**
   - Copy that snapshot into a temporary instance (`anvilonix-publish-<id>`), on the same
     cluster member, with every device except the root disk (and Incus's `agent:` and
     `cloud-init:` drives) replaced by `type: none`. NICs would clash on the network, proxy
     devices would bind host ports the source holds (found in the first live run), and
     other disks or passthrough devices may be in use. The image needs only the root disk.
   - Start it, wait for exec (up to 3 minutes for a VM agent), and run one shell script:
     - empty `/etc/machine-id`, and remove `/var/lib/dbus/machine-id` if it is a separate
       file. systemd creates a new ID on each copy's first boot, so DHCP leases and
       journald do not collide.
     - remove `/etc/ssh/ssh_host_*`. If systemd and `ssh-keygen` exist, install a one-shot
       unit that runs `ssh-keygen -A` before the SSH service, so copies without cloud-init
       still start SSH with their own keys.
     - `cloud-init clean --logs`, when cloud-init is installed, so it runs again on copies.
   - Stop it and publish it as the image.
   - Without preparation, publish the snapshot directly.
4. Image properties record `description`, `anvilonix.source`, `anvilonix.source-uuid`,
   `anvilonix.published-by` and `anvilonix.prepared`.
5. Always clean up: delete the temporary instance and the snapshot, even after a failure.
   A cleanup failure is reported with the leftover's name.

The script's report lines (what it changed) are returned and shown in the job result.
Secrets inside the source (passwords, API keys, private keys) are copied as-is; the dialog
says so. Windows guests are refused when preparation is on.

## Review and confirmation (Dashboard)

- `POST .../publish-image/preview` (Control): instance name, UUID, type, status, member,
  root disk size, whether the alias is free, and the settings a template would use.
- The Dashboard holds the review for 5 minutes, bound to the session and connection, and
  requires the instance name typed to confirm. The job is a durable operation like other
  native changes (one per instance at a time).

## Templates from images

- Template `spec.imageSource: "local"` means `spec.image` is an image alias on the
  connection itself, not on images.linuxcontainers.org. Control's create builds
  `source: {type: image, alias}` with no remote server.
- Template `origin: {serverId, instance, fingerprint, publishedAt}` records provenance.
  A template with a local image deploys only to its origin connection.
- CPU is kept only when it is a whole number; memory only when it is a size such as
  `2GiB`. Other limits are left for the person deploying.

## Not in scope

- Renaming published images: templates refer to them by name.
- Copying images between connections, or publishing on a schedule.
- Generalising Windows guests.

## Testing

- Control: preview and publish against a fake Incus client, covering the UUID and alias
  checks, NIC override, the prepare script's exit, cleanup on every failure path, and
  publishing from the snapshot without preparation.
- Dashboard: review/confirm/job routes, template creation, the local-image deploy
  restriction, the image list and delete, and a browser test of the dialog at 1440 and
  390 px.
