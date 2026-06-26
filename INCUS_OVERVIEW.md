# Incus for Homelabs: System Containers, VMs, and Running Infrastructure Like Production

Incus is a system container and virtual machine manager, and it occupies a different niche in your homelab than Docker or Podman do. This document explains what it is, why it earns a place next to (not instead of) your container and Kubernetes tooling, and how to operate it the way a DevOps team would operate cloud infrastructure — declaratively, version-controlled, and through CI.

## Table of Contents

- [What Incus Is](#what-incus-is)
- [Why Incus in a Homelab](#why-incus-in-a-homelab)
- [Incus for DevOps/GitOps Workflows](#incus-for-devopsgitops-workflows)

## What Incus Is

Incus is an open source system container and VM manager built on LXC, governed by the Linux Containers organization (linuxcontainers.org) under the Apache 2.0 license. It's a community-led fork of LXD, created in 2023 after Canonical brought LXD's governance fully in-house in a way the broader contributor community didn't want to work within. The fork is led by Stéphane Graber, LXD's original architect. [Zabbly](https://zabbly.com/incus/), also run by Graber, is a separate commercial entity that packages Incus for Debian and Ubuntu and sells support contracts — it's a packaging/support vendor, not the project's governance body.

### System containers vs. application containers

This is the distinction that matters most when deciding whether to reach for Incus or for Docker:

| | **Docker/Podman (application containers)** | **Incus (system containers)** |
|---|---|---|
| **Runs** | One process (or a small process tree) per container | A full lightweight OS userspace — init system, systemd, multiple services, a package manager |
| **Image model** | Built from a `Dockerfile`, layered, immutable application image | Booted from a distro rootfs image (Debian, Ubuntu, Alma, etc.), behaves like a persistent installed OS |
| **Lifecycle** | Ephemeral by design — rebuild and replace the image to change anything | Persistent by design — `apt upgrade`, edit config files, install packages in place, like a real server |
| **Networking/identity** | Usually one app behind a virtual network, no SSH | Gets its own IP, hostname, SSH daemon — administer it like any Linux box |
| **Isolation mechanism** | Namespaces + cgroups, same kernel, minimal extra isolation | Namespaces + cgroups, same kernel, but a complete OS boot sequence — feels VM-like |

A Docker container is the application. An Incus container is a *machine* that happens to share the host kernel instead of running its own. You don't typically `docker exec` into a container and start configuring `sshd`, editing `/etc/fstab`, or running `apt update` as routine administration — but that's exactly the normal day-to-day operating model for an Incus system container.

### It also does VMs, through the same tool

The other major distinction: Incus isn't only a container engine. The same daemon, the same `incus` CLI, the same REST API, and the same declarative profile/network/storage model also manage full virtual machines using QEMU. You get container-level density for workloads that don't need a separate kernel, and true VM isolation (separate kernel, hardware-level boundary) for workloads that do — both provisioned and managed identically. Docker has no VM story; you'd need a wholly separate hypervisor stack (Proxmox, libvirt/KVM, ESXi) and a different set of tools, configs, and mental models to run VMs alongside your containers.

### What this means practically

- If a workload is "run this one process, scale it, replace it" — a web API, a worker process, anything that already ships as an OCI image — that's the application-container model Docker was built for.
- If a workload expects to *be* a server — wants its own init system, multiple cooperating daemons, persistent in-place configuration, SSH access, or behaves like "a Linux box someone hands you" — that's the system-container model Incus was built for.
- If you need an actual VM (different kernel, GPU passthrough scenarios, an OS that isn't Linux, stronger isolation guarantees), Incus gives you that without leaving the tool you're already using for containers.

## Why Incus in a Homelab

### Resource efficiency vs. full VMs

A system container shares the host kernel — there's no per-instance kernel boot, no hypervisor-level virtual hardware emulation, no duplicated kernel memory footprint. You get most of the *experience* of a VM (full OS, persistent state, SSH access, its own process tree) at a fraction of the memory and CPU overhead. On homelab-grade hardware, this is the difference between comfortably running fifteen small "VM-like" instances on a single node versus running three or four real VMs before you run out of RAM.

### Treat them like real machines

Because each instance boots a real init system, you can SSH in, run `systemctl`, install packages with the distro's package manager, and walk away — it behaves like ordinary Linux administration, not like crafting a `Dockerfile`. This makes Incus a natural fit for:

- **Learning and practicing Linux administration** in disposable, snapshot-able machines you can destroy and recreate freely.
- **Services that want a full OS environment**, not a single process: a Pi-hole instance with its own cron jobs and logs, a Samba server with its own user/group management and filesystem ACLs, an Nginx or Caddy reverse proxy you manage with config files and a real service manager, a Home Assistant install, a small mail relay — anything you'd traditionally have given its own VM or its own physical box.
- **Strong-but-cheap isolation between services** that don't share an application runtime or a deployment lifecycle, where bundling everything into one Docker host (or one big VM) would make blast radius and dependency management worse, not better.

### Snapshots, rollback, and migration

Incus instances support built-in, near-instant snapshots and rollback — `incus snapshot create` / `incus snapshot restore` — making "try the upgrade, and if it breaks roll back in seconds" routine rather than something you have to engineer yourself. Instances (and their storage) can also be migrated live or offline between hosts, and storage volumes can be moved between pools, which matters once your homelab grows past a single Incus box.

### Clustering: combining hosts into one control plane

Multiple physical machines can be joined into an Incus cluster, presenting a single control plane and API across all of them. Instances can be placed on a specific member or left to the scheduler, migrated between members, and managed as one fleet rather than as N separate hosts you SSH into individually. For a homelab with more than one spare machine, this is the practical step from "a pile of boxes" toward "a small private cloud."

### One tool instead of two

Without Incus, a typical homelab ends up running Docker/Podman for application containers *and* a separate hypervisor (Proxmox, libvirt/virt-manager) for anything that needs a full OS or stronger isolation — two control planes, two sets of networking concepts, two backup strategies, two things to keep patched. Incus collapses the "I need something that behaves like a VM" half of that into the same tool, API, and CLI you'd use for system containers, while still leaving room for Docker/Podman to handle what they're actually good at.

### Be honest about the tradeoffs

Incus is not a Docker replacement, and reaching for it as one will cause friction:

**Docker/Podman still wins when:**
- You're deploying microservices or single-process applications that already ship as OCI images — that's the ecosystem those images, registries, and Compose-style tooling were built for.
- You want to consume the existing container image ecosystem (Docker Hub, GHCR, etc.) directly without rebuilding everything as a system-container image.
- You need Kubernetes compatibility — Incus containers are not OCI/Kubernetes-runtime containers, and Talos/Kubernetes nodes pull standard OCI images via containerd, not Incus images. (Incus *can* run VMs that host a Kubernetes node, or even pull and run OCI containers as an experimental feature, but that's not its core model.)
- The workload is genuinely "one process, horizontally scaled, frequently redeployed" — the immutable, ephemeral application-container lifecycle is a better match than a persistent system container you'd otherwise have to patch and maintain like a server.

**Incus wins when:**
- The service expects to *be* a small Linux server — multiple daemons, persistent config, its own user accounts, things you SSH into and administer.
- You want VM-like isolation and persistence without full VM overhead, or you explicitly need a real VM (different kernel, hardware passthrough) and don't want a second tool to get it.
- You want one unified tool, API, and operational model for a mix of containers and VMs, rather than stitching together Docker plus Proxmox/libvirt.
- You're optimizing for density and want to run many independent, full-OS, isolated environments on modest hardware.

In practice, most homelabs end up running both: Docker/Podman (or Kubernetes/Talos) for application workloads, and Incus for the "this wants to be its own little server" workloads plus any VMs. They're complementary tools solving different problems, not competitors for the same job.

## Incus for DevOps/GitOps Workflows

Everything below is the part that turns Incus from "a nicer `virsh`" into something you can operate the way a production infrastructure team operates cloud resources: declarative definitions, git as the source of truth, and CI enforcing what actually gets applied.

### Declarative config as the foundation

Incus instances, profiles, networks, and storage pools are all just structured data under the hood — the `incus` CLI and REST API both accept and emit YAML for these objects. You can dump any object's current config (`incus profile show web`, `incus network show lxdbr0`, `incus config show <instance> --expanded`), edit it as YAML, and re-apply it (`incus profile edit web < web.yaml`, or piped via stdin). This is the IaC primitive everything else builds on: every resource type in Incus has a declarative, diffable, git-friendly representation rather than only existing as imperative CLI history.

Practically, this means you should stop hand-running one-off `incus launch` / `incus config set` commands for anything you intend to keep, and instead start from a YAML or `.tf` definition checked into a repo.

### Terraform/OpenTofu: the natural GitOps path for provisioning

The official Incus provider, published as `lxc/incus` on both the [Terraform Registry](https://registry.terraform.io/providers/lxc/incus/latest) and the OpenTofu Registry, lets you define instances, profiles, networks, and storage pools as `.tf` files. It talks to the Incus daemon over the local Unix socket or over HTTPS (using a client certificate/key, by default read from `~/.config/incus`), so the same provider works against a local Incus host or a remote one over the network.

A minimal example:

```hcl
terraform {
  required_providers {
    incus = {
      source  = "lxc/incus"
      version = "~> 1.1"
    }
  }
}

provider "incus" {
  remote = "homelab" # an Incus remote you've already added via `incus remote add`
}

resource "incus_network" "internal" {
  name = "lxdbr-svc"
  type = "bridge"
  config = {
    "ipv4.address" = "10.10.20.1/24"
    "ipv4.nat"     = "true"
  }
}

resource "incus_profile" "base" {
  name = "homelab-base"

  config = {
    "limits.cpu"    = "2"
    "limits.memory" = "1GiB"
  }

  device {
    name = "eth0"
    type = "nic"
    properties = {
      network = incus_network.internal.name
    }
  }

  device {
    name = "root"
    type = "disk"
    properties = {
      path = "/"
      pool = "default"
    }
  }
}

resource "incus_instance" "pihole" {
  name     = "pihole"
  image    = "images:debian/12"
  profiles = [incus_profile.base.name]

  config = {
    "cloud-init.user-data" = file("${path.module}/cloud-init/pihole.yaml")
  }
}
```

This is the most natural GitOps loop for instance provisioning: the `.tf` files live in git, `terraform plan` shows the diff between desired and actual state, and `terraform apply` reconciles it — exactly the discipline you'd use for cloud infrastructure, pointed at your own Incus host or cluster instead of AWS or GCP.

### Ansible: configuring inside instances, not (yet) replacing Terraform

Ansible's Incus support is real but narrower than Terraform's — worth knowing before you plan around it. The official `community.general` collection ships an `incus` *connection plugin* (lets Ansible run tasks and copy files into a running instance via the Incus CLI, no SSH required) and an `incus` *inventory plugin* (dynamically pulls your Incus instances into Ansible's inventory). What it does **not** yet provide officially is a full set of resource-management modules for creating instances/profiles/networks declaratively — that more complete module set currently exists as a third-party collection (`kmpm.incus`, install via git rather than Galaxy), which is aiming for eventual inclusion in `community.general` but isn't there yet.

The practical division of labor:

- **Terraform/OpenTofu** provisions the instance — decides it should exist, what profile/network/storage it uses, and creates it.
- **Ansible** (via the `incus` connection plugin) configures what's *inside* the instance once it exists — installs packages, drops config files, manages services — the same way you'd use Ansible against any SSH-reachable host, just connecting through Incus instead.

```ini
# inventory.ini
[pihole]
pihole ansible_connection=community.general.incus
```

```yaml
# site.yaml
- hosts: pihole
  tasks:
    - name: Install unbound for upstream DNS
      ansible.builtin.apt:
        name: unbound
        state: present
    - name: Template pihole config
      ansible.builtin.template:
        src: pihole.toml.j2
        dest: /etc/pihole/pihole.toml
```

If you'd rather not introduce Ansible at all, baking configuration into a `cloud-init.user-data` key on the Terraform-managed profile/instance (as in the example above) covers a lot of the same ground for instances that don't need ongoing configuration management after first boot.

### A concrete GitOps loop

Putting it together, a homelab-grade GitOps setup for Incus looks like:

1. **Git repo** holds `.tf` definitions for profiles, networks, storage pools, and instances, plus any Ansible playbooks/cloud-init files referenced by them.
2. **Pull request** changes a definition — say, bumping a profile's memory limit or adding a new instance.
3. **CI runner** (which can itself be an Incus container — a clean, disposable, fast-to-recreate place to run `terraform plan`) checks out the PR and runs `terraform plan`, posting the diff as a PR comment for review.
4. **Merge to main** triggers the same CI runner to execute `terraform apply`, reconciling the actual Incus host/cluster state with what's in git.
5. **Instance images** are rebuilt from declarative definitions (a `distrobuilder` YAML spec or a Dockerfile-equivalent build recipe), not hand-patched in place — when you need a new base image, you change the build definition, rebuild, publish, and let Terraform pick up the new image reference, rather than SSHing into a running instance and apt-upgrading it indefinitely.

This mirrors exactly what a platform team does against a cloud provider's API — the only difference is the API endpoint is your own Incus host instead of AWS.

### Golden images via Incus's image system

Incus ships with `images:` as its default remote, pointing at `images.linuxcontainers.org` — a public Simplestreams-format image server hosting Debian, Ubuntu, Alma, Arch, and other distro images, all built from YAML definitions via `distrobuilder`, automatically tested, with a short retention window if a build regresses. That's your starting material.

For your own golden-image pattern:

1. Launch a base instance, configure it exactly as wanted (base packages, hardening, monitoring agent, whatever every instance should share).
2. `incus publish <instance> --alias homelab-base-v3` to capture it as a local image.
3. Push it to a remote you control — either a full Incus-format remote or a Simplestreams-format static server managed with the `incus-simplestreams` tool — so other hosts (or cluster members) can pull it by alias or fingerprint.
4. Reference that published image (by alias or fingerprint, not "latest") from your Terraform `incus_instance` resources, so instance definitions are reproducible: the same `.tf` file produces the same instance contents every time, because the image itself is a versioned, published artifact rather than "whatever the base distro image happened to look like today."

This is the same "build once, publish, reference by version everywhere" discipline as a container image registry — just applied to system-container/VM images instead of OCI application images.

### Clustering as your private-cloud target

Once a GitOps pipeline is reconciling state against a single Incus API endpoint, the natural next step is to stop having that endpoint be "one box." Incus clustering joins multiple physical hosts into a single control plane with one API surface — the same `lxc/incus` Terraform provider and the same `incus` CLI you already use against a single host work unchanged against a cluster; you're just targeting a bigger pool of capacity. For a homelab with more than one spare machine, this is what turns "a GitOps pipeline that manages my Incus box" into "a GitOps pipeline that manages my small private cloud," with the scheduler deciding placement across members rather than you deciding which box to SSH into.
