# Cloud-init creation wizard — 2026-10-13

Create instance now includes the existing Control account templates for Ubuntu/Debian and Rocky/AlmaLinux/Fedora, plus SSH key, packages, user, command and hostname snippet helpers. The account generator is reused unchanged from Control; it requires a selected remote /cloud image, a non-root username and a console password or public key. It refuses to replace nonempty user-data. The password input clears after successful generation; generated YAML still contains the console password, stays editable and is sent to Incus when the user creates the instance. SSH password authentication remains disabled. Key-only accounts have locked passwords and passwordless sudo.

Helpers add #cloud-config to empty user-data, preserve existing content and reject duplicate common top-level keys using conservative line detection. This is not a general YAML parser/merger. Placeholder keys/names require manual editing. The user snippet uses the sudo group; use the matching family account template for wheel-based distributions.

Advanced fields support vendor-data (#cloud-config) and network-config. All three documents share an 8 KiB UTF-8 limit and remain visible in the creation specification before exact-name confirmation. Control already supports these fields and supplies VM cloud-init config media when needed. First-boot cloud-init behavior requires a cloud-init-enabled image; the builder does not add cloud-init to default images or rerun provisioning after creation.

Builder inputs have no form names and are not forwarded separately; only generated/edited YAML reaches the create API. Operation history stores no cloud-init documents. Incus instance configuration retains them, so do not share password-bearing YAML or save it as a reusable template. No account is created on Dashboard or Control by using a guest-account helper.

Validation: all 87 Dashboard tests passed, covering quoting, distribution groups, SSH/password behavior, overwrite protection, cloud-image selection, duplicate sections, password-input clearing, all-document forwarding for containers/VMs and combined size enforcement. Existing native-create regression verifies cloud-init exclusion from operation history. Live preview and browser checks are recorded separately; no guest creation is needed to inspect the builder.

Image: 192.168.1.174:5000/anvilonix-dashboard:cloud-init-20261013-r2@sha256:85c84768d55db3a84f29964c4111740c8420fba5fb1394c79b387ffc434409c9

Live authenticated previews passed for containers and VMs with all three documents; operation history unchanged, 16 instances and 11 archives preserved. New helper module served successfully. Helper buttons wrap within the narrow workspace drawer. Browser sign-in is required after rollout; live visual verification remains pending.
