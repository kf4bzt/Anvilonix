# Incus Control Product Vision

## Mission

Build the most approachable, capable, and intelligent web control plane for Incus.

Incus Control combines:

- **Portainer-like simplicity** for common day-to-day operations.
- **Proxmox-like depth** for infrastructure administration.
- **Jarvis-like intelligence** for explanation, troubleshooting, and safe automation.

## Product principles

1. **Useful before impressive** — every release must improve real administration workflows.
2. **Safe by default** — destructive and AI-assisted actions require clear previews, permissions, and confirmation.
3. **Progressive depth** — beginners see simple workflows; experts can reach detailed controls.
4. **Operational clarity** — status, health, warnings, and activity should be visible at a glance.
5. **No chatbot bolted on** — intelligence belongs inside logs, errors, creation flows, and maintenance workflows.
6. **Deploy anywhere** — preserve a small, self-hosted footprint and straightforward container deployment.

## Target experience

A user signs in and immediately understands:

- which Incus servers are online;
- what is running, stopped, unhealthy, or unusual;
- how CPU, memory, storage, and network usage are changing;
- whether snapshots and backups are healthy;
- what actions need attention.

From there, the user can manage instances, images, networks, storage, profiles, users, and automation from a consistent interface.

## AI safety model

AI capabilities will be introduced in stages:

1. Read-only explanations and summaries.
2. Suggested commands and configuration changes.
3. Action previews with explicit user approval.
4. Policy-controlled automation with audit history and rollback guidance.

The assistant must never silently perform destructive infrastructure changes.
