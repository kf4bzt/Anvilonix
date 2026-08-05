# Incus Control — Jarvis `list_images` / `search_remote_images` / `list_cluster_members` Read Tools — Design

## Context

Jarvis's read tools currently cover only instances and snapshots (`list_instances`, `get_instance`, `list_snapshots`). This spec expands read visibility to images (local + remote catalog) and cluster membership — all execute immediately, no approval flow, matching the existing read-tool contract.

## Scope decisions (from brainstorming)

- **Three new read tools**: `list_images` (local cached/uploaded images), `search_remote_images` (the searchable remote catalog, keyword-required), `list_cluster_members` (per-server cluster membership).
- **No separate server-status read tool** — reachability/confidence/storage-pressure per server is already in every fleet snapshot baked into Jarvis's system prompt (`lib/assistantSnapshot.js`'s `buildSnapshot`); a dedicated tool would be redundant.
- **`search_remote_images` REQUIRES a non-empty `query`** — the remote catalog (images.linuxcontainers.org) typically has 100+ entries after arch-filtering; dumping the whole thing into a tool result would blow past `MAX_CONVERSATION_LENGTH` and defeat concise answers. The directive is invalid without a query, so Jarvis can never accidentally request everything. Matching is substring, case-insensitive, against `alias`/`os`/`release`.
- **Raw byte fields are reformatted before reaching Jarvis**, reusing the existing `lib/formatUsage.js`'s `formatBytes` — same lesson already applied to instance memory/CPU: `list_images`' `size` field, `list_cluster_members`' `memoryTotal`/`memoryUsed` fields.
- **`list_cluster_members` on a non-clustered server returns `{enabled:false}`, not an error** — matching the direct UI route's own behavior (`routes/cluster.js`); a single-server setup isn't a failure case.

## Architecture

**Directive shapes** (three new recognized shapes):
```json
{"type": "read", "tool": "list_images", "server": "tardis-lab"}
{"type": "read", "tool": "search_remote_images", "server": "tardis-lab", "query": "ubuntu"}
{"type": "read", "tool": "list_cluster_members", "server": "tardis-lab"}
```

**`lib/assistantDirective.js`'s `validate()`** gains three new branches:
- `list_images`: requires non-empty `server` — same shape as `list_instances`.
- `search_remote_images`: requires non-empty `server` AND non-empty `query` — a new required-string-field pattern, but structurally the same validation style as everything else.
- `list_cluster_members`: requires non-empty `server` — same shape as `list_images`.

**`routes/assistant.js`'s `executeReadTool`** gains three new branches (each inside the existing try/catch, so failures fall through the same `{error: e.expose ? e.message : 'unable to reach that server'}` path already used by every other read tool — no new error handling):
- `list_images`: `client.listImages()` → map through `normalizeLocalImage` → map `size` through `formatBytes`, replacing the raw byte field (same "reformat before it reaches Jarvis" pattern `describeInstanceForJarvis` already established for instance memory/CPU).
- `search_remote_images`: resolve `imageServer`/`arch` the same way `routes/images.js`'s `GET .../images/remote` already does (`client.serverInfo()` → `incusArchToSimplestreams`), call the existing `fetchRemoteImages({imageServer, arch})`, then filter the returned array by case-insensitive substring match of `directive.query` against `alias`, `os`, or `release`.
- `list_cluster_members`: `client.getCluster()` → if not enabled, return `{enabled: false}`; else `listClusterMembers()` + per-member `getClusterMemberState()` + `normalizeMember`, then map `memoryTotal`/`memoryUsed` through `formatBytes`.

**System prompt** (`JARVIS_ACTION_INSTRUCTIONS`) gains three new directive descriptions, same style as the existing seven — `search_remote_images`'s description explicitly states the query is required and should be a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"), never omitted or invented as a placeholder.

## UI

No new UI work — read tools have no UI-visible surface beyond the chat reply text.

## Error handling

- Unknown server → same tool-error-and-continue pattern already used for every other directive.
- Missing/empty `query` on `search_remote_images` → invalid directive (rejected by `validate()`, degrades to "no directive" like any other malformed block — Jarvis's own reply text, if any, is still shown).
- Remote catalog fetch failure (network/HTTP error) → surfaces through the existing `e.expose` catch, same as every other read tool.
- Non-clustered server → `{enabled: false}`, not an error (see scope decision above).

## Testing

- `lib/assistantDirective.js`: unit tests for all three new shapes — valid, missing `server` (all three), missing `query` (search_remote_images only).
- `routes/assistant.js` chat-route tests: one directive per tool returns the expected tool result folded into a coherent reply — `list_images` confirms `size` is human-readable, not raw bytes; `search_remote_images` confirms only matching entries are returned (fake catalog with both matching and non-matching entries) and confirms the query is case-insensitive; `list_cluster_members` confirms both the `{enabled:false}` non-clustered case and the enabled case with `memoryTotal`/`memoryUsed` human-readable.
