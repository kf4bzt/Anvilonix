# GitOps in the Dashboard

**GitOps** in the sidebar keeps instances, profiles, networks and storage pools
declared as YAML files in a Git repository. Incus Control compares each
connection with its files and lists the differences as **drift**. Nothing
changes on a connection until you approve it, apart from the one opt-in
auto-apply described below.

## How it works

- **The engine stays in Incus Control:** repository settings, the encrypted access token, the scheduled reconciler, drift items, and the commit-and-push file editor.
- **The Dashboard is the interface.** It uses your own Control session for every call and needs an administrator role, like the rest of the workspace.
- **Files** live under `servers/<connection name>/` in the repository, or under the path you set. Each kind has its own folder: `instances/`, `profiles/`, `networks/` and `storage-pools/`.

## Tabs

- **Repository:**
  - Set the repository URL, branch, optional path, sync interval and access token. The token is write-only: Control stores it encrypted and the page only shows whether one is stored.
  - **Enable GitOps for this connection** turns on scheduled syncs and is required for **Sync now**. Tick it and click **Save settings**; until then Sync now stays disabled, with a note saying why.
  - **Sync now** fetches the repository at once. A failed fetch shows Control's error and the time of the last attempt.
  - **Auto-apply** covers only CPU, memory and cloud-init changes to instances the repository already declares. If auto-apply fails, the item stays in Drift for you to approve.
- **Drift:**
  - Each difference shows what Control plans, the changed fields (current against declared) and how to undo it.
  - **Approve** runs it through Control. The Dashboard first checks that the item still matches what you reviewed. If a newer sync changed the plan for that resource, you are asked to review it again.
  - **Deleting an instance** (its file was removed and GitOps created it) needs its name typed back.
  - **Decline** removes the item until a later sync finds the difference again.
  - Items Control cannot act on, such as parse errors or changed networks, are shown for information only.
- **Files:**
  - Lists the declared files and lets you edit them, start new ones from a template, revert a file's last change, or remove one (its name typed back).
  - Saving commits and pushes through Control. A `name:` line is added if missing.
  - The connection changes only after the next sync proposes the difference and you approve it.
  - A push the repository refuses is reported with Control's reason, for example a token without write access.
- **Audit:** this connection's GitOps activity: file edits, reverts and removals, approved drift and auto-applied changes.

Text you are typing, whether settings, a file or a confirmation, is kept when the workspace refreshes in the background.

## Requirements

- An HTTPS, HTTP or SSH repository URL that Control can reach. To store a token, Control needs `BACKUP_SECRET` configured.
- To save files, the token needs write access to the branch.
