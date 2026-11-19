# Golden images

Set up one container or VM by hand, then build more that start exactly like it: same
packages, files and settings. Design: `docs/superpowers/specs/2026-11-19-anvilonix-golden-images-design.md`.

## Create an image

Open the instance, then **Reuse this system → Create image…** (administrators).

- **Image name**: the Incus image alias, for example `web-base`. It must be free on that
  connection.
- **Prepare for copying** (on by default): each copy gets its own machine ID and SSH host
  keys, and cloud-init runs again. This happens on a temporary copy, never on the source.
- **Save as a template**: a template under Deploy that uses the image with the source's
  CPU, memory, root disk size, profiles, network and container ports.

The review shows what will be published and what the template keeps. Type the instance
name to confirm. Progress and the result appear in Recent operations.

### What happens

1. Incus Control snapshots the source. The source keeps running and is not changed.
2. With preparation: the snapshot is copied to a temporary instance on the same member
   with only its root disk attached. Network cards, port forwards (proxy devices), extra
   disks and passthrough devices are removed, so the copy cannot clash with the running
   source. Control starts it, waits for it to accept commands
   (up to 3 minutes for a VM agent), and runs a script that:
   - empties `/etc/machine-id` (systemd creates a new one on first boot, so copies don't
     collide on DHCP),
   - removes the SSH host keys and installs `anvilonix-ssh-hostkeys.service`, which runs
     `ssh-keygen -A` before SSH starts on each copy,
   - runs `cloud-init clean --logs` when cloud-init is installed.
   It then stops the copy and publishes it. Without preparation, the snapshot is published
   directly.
3. The snapshot and the temporary instance are deleted, even after a failure. Anything
   that could not be removed is named in the result.

Passwords, API keys and private keys inside the source are copied into every instance.
Remove them first, or supply them per copy with cloud-init. Preparation supports Linux
guests only.

## Deploy copies

Templates made this way are in **Deploy** under *Golden images*. They deploy only to the
connection the image was published on. CPU, memory and disk can be changed per copy.

## Published images

**Infrastructure → Local images → Published images** lists images made this way, with the
source instance, size, who published them and which templates use them. **Delete…** asks
for the image name. Instances already built from an image are not affected; templates that
use it fail to deploy until you remove them. Cached-image cleanup never deletes these,
because they have a name.

## API

- Control: `POST /api/servers/:id/instances/:name/publish-image/preview`,
  `POST /api/servers/:id/instances/:name/publish-image`,
  `GET /api/servers/:id/images/published` (administrators).
- Dashboard: the same paths under `/api/workspace`, plus
  `DELETE /api/workspace/servers/:id/images/published/:fingerprint`.
- Templates: `spec.imageSource: "local"` and `origin: {serverId, instance, fingerprint,
  publishedAt}`.
