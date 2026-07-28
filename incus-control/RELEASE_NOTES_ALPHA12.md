# Incus Control v0.2.0-alpha.12 — Workspace Refactor

Alpha 12 replaces the Images, Networks, Storage, Profiles, and Host Health popup-first experience with full operational workspaces.

## New operational centers

- Image Center
- Network Center
- Storage Center
- Profile Center
- Host Health Center

Each center uses the same predictable structure: Overview, Health, Resources, Activity, Actions, and a contextual recommendation.

## Interaction model

The centers remain in the primary workspace instead of obscuring the dashboard with a large dialog. Focused dialogs are retained only for compact creation and editing tasks, confirmations, consoles, and other actions where temporary focus is useful.

## Compatibility

No backend API response contracts were changed in this release.
