# Incus Control — Jarvis Full-Page View — Design

## Context

Jarvis Chat (shipped `:v67`, extended with read/write action tools in `:v68`-`:v72`) currently lives only in a fixed-width (~380px) slide-out panel triggered by a topbar launcher icon. The user wants a way to work with Jarvis in more screen space — longer conversations, wider tables from `list_instances`, more visible action-card detail — without giving up the quick-access slide-out for one-off questions asked while working elsewhere in the app.

## Scope decisions (from brainstorming)

- **New top-level nav item**, sibling to "Operations Center" in the side nav — not a tab inside the Operations Center (which already has an unrelated "Jarvis AI" config tab; conflating the two would be confusing).
- **Both entry points stay and share the same conversation.** The topbar 🧠 icon (slide-out) remains for quick access from anywhere; the new nav item opens a full-page view of the SAME ongoing conversation. Switching between them never loses history (still cleared on reload, unchanged).
- **No new chat implementation.** The existing `#jarvis-panel` element (messages list, input, action cards — all the logic already shipped) is relocated in the DOM between its slide-out position and the new full-page container, rather than building a second parallel UI. This is a deliberate architectural choice: duplicating the chat markup is exactly the class of mistake that caused a real `id="jarvis-form"` collision bug earlier in this project, and reusing one canonical element eliminates that risk entirely by construction — there is only ever one `jarvisMessages` array and one `renderJarvisMessages()`, regardless of which container currently holds the panel.
- **Purely a layout change**, not new functionality — wider column, taller visible history. No new panes, no new data, no new tools.

## Architecture

**Markup:** a new `<section id="jarvis-view" class="jarvis-view hidden">` added as a sibling of the existing `#fleet-view`/`#cluster-view` sections inside `<main>` — matching the established pattern every other top-level view already uses (`showFleet()`, `showCluster()`, etc., toggling `.hidden` and setting `main`'s mode class).

**Relocation, not duplication:** `#jarvis-panel` (currently a fixed-position sibling near the dialogs, per the Jarvis Chat plan) is the SAME element in both presentations. A new `showJarvisView()` function:
1. Runs the same view-switching housekeeping every other `showX()` function already does (hide other top-level views, set the main mode class, `setActiveNav('nav-jarvis')`).
2. `document.querySelector('#jarvis-view').appendChild(jarvisPanelEl)` — moves the panel node into the new full-page container.
3. Adds a class (e.g. `.embedded`) to `#jarvis-panel` that overrides its slide-out CSS (`position: fixed` → `position: static`, fixed width → `width: 100%`, taller message list).
4. Ensures the panel is visually "open" in this context (it's the whole view, not a toggleable overlay — the `.open` transform class becomes irrelevant once `.embedded` overrides positioning, but is left alone rather than special-cased, to avoid two sources of truth for "is it open").

Navigating away from the Jarvis view (clicking any other nav item) reverses step 2-3: moves `#jarvis-panel` back to its original DOM location (captured once at boot, e.g. via a stored reference to its original parent node) and removes `.embedded`, restoring normal slide-out behavior.

**Topbar launcher visibility:** `#jarvis-launcher` (the 🧠 icon) is hidden whenever `#jarvis-view` is the active view (added to the same visibility check already gating it on `assistantEnabled`), since a toggle for something already fully on-screen is redundant. It reappears on navigating away.

**No backend changes.** This is entirely a `public/index.html`/`public/app.js`/`public/styles.css` change — no new routes, no new data, nothing server-side.

## UI

- Nav button `#nav-jarvis` (side nav, sibling to `#nav-operations`), same styling convention as other nav items, gated visible only when `assistantEnabled` (matching the launcher icon's existing gate — no point offering a nav destination for a disabled feature).
- `#jarvis-view` fills the main content area like Fleet/Cluster views do — no header eyebrow/description needed beyond what the relocated panel's own header (`#jarvis-panel-head`, already showing "Jarvis" + close button) provides; the close button is hidden/repurposed in this context (there's nothing to "close" — navigating elsewhere is how you leave), or simply left as an alternate way to jump to the Dashboard.
- CSS: `.jarvis-panel.embedded` widens the layout (e.g. `max-width: 900px`, centered, taller `#jarvis-messages`) — reusing the same custom properties (`--panel`, `--edge`, `--shadow`) already established for the panel's existing styling, no new visual language introduced.

## Error handling

None new — this is a pure presentational/navigation change on top of an already-shipped, already-tested chat feature. No new failure modes are introduced (the panel's own existing error handling for failed sends/approvals is unaffected by where in the DOM it currently sits).

## Testing

String-assertion UI tests (matching this codebase's established style, since there's no DOM test harness) confirming: `#jarvis-view`/`#nav-jarvis` exist in the markup; `showJarvisView()` exists and performs the DOM relocation (`appendChild`) and sets the `.embedded` class; navigating away restores the panel to its original parent and removes `.embedded`; the launcher icon's visibility check now also accounts for the active-view state.
