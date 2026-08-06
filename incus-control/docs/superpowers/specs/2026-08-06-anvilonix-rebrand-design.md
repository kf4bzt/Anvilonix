# Anvilonix rebrand — design spec

## Purpose

Rename the product from "Incus Control" to "Anvilonix" and re-skin its primary accent color from cyan to orange, matching a reference mockup the user provided (dark neon dashboard, orange brand accent, cyan/green/purple as secondary stat colors). Pure re-skin — no layout, structure, or functional changes.

## Scope

**In scope:**
- Replace all user-facing / assistant-facing occurrences of the product name "Incus Control" with "Anvilonix"
- Replace the sidebar brand-mark initials ("IC") with a small anvil glyph
- Introduce an orange brand accent used for brand moments (logo, wordmark, login header, primary action buttons)
- Update the one automated test that asserts the old product name

**Out of scope:**
- Any new landing/marketing page
- Renaming the app's folder (`incus-control/`), npm package name, k8s manifest names/namespaces, or Forgejo repo name — these are infrastructure identifiers, not user-facing branding
- Renaming "Incus" itself (the underlying virtualization technology name) — Anvilonix is a panel *for* Incus, same relationship the reference mockup shows ("ANVILONIX" wordmark next to an "INCUS v6.0" badge)
- Any change to cyan/green/purple/amber secondary accent colors, nav highlighting, focus rings, borders, table hover states, or status pills — these stay exactly as they are today
- Any change to the dashboard's layout, components, or interaction behavior

## Rename — files and strings

| File | Current string | New string |
|---|---|---|
| `public/index.html` | `<title>Incus Control</title>` | `<title>Anvilonix</title>` |
| `public/index.html` | `<h1>Incus Control</h1>` (login header) | `<h1>Anvilonix</h1>` |
| `public/index.html` | `<div class="brand-mark">IC</div>` | anvil glyph (see below) |
| `public/index.html` | `<strong>Incus Control</strong>` (sidebar brand text) | `<strong>Anvilonix</strong>` |
| `public/index.html` (x2) | `"Incus Control is evaluating ..."` (workload + center recommendation copy) | `"Anvilonix is evaluating ..."` |
| `public/app.js` | `'Incus Control is evaluating the available information.'` | `'Anvilonix is evaluating the available information.'` |
| `lib/assistant.js` (x2) | `"...output from Incus Control, a web-based management platform..."` | `"...output from Anvilonix, a web-based management platform..."` |
| `routes/assistant.js` | Jarvis persona: `"the assistant built into Incus Control, a web-based management platform..."` | `"the assistant built into Anvilonix, a web-based management platform..."` |
| `routes/alerts.js` | `'This is a test from Incus Control.'` | `'This is a test from Anvilonix.'` |
| `routes/assistantConfig.js` | `'This is a connectivity test from Incus Control.'` | `'This is a connectivity test from Anvilonix.'` |
| `test/static.test.js` | `assert.match(res.text, /Incus Control/)` | `assert.match(res.text, /Anvilonix/)` |

No other files reference "Incus Control" as a product name (confirmed via repo-wide grep, excluding `node_modules`). "Incus" alone (the technology, e.g. "Incus containers and virtual machines", "Incus REST API") is left untouched throughout.

## Brand mark glyph

`.brand-mark` currently renders two-letter initials inside a bordered/glowing square (`public/index.html` line 25, styled by `.brand-mark` in `styles.css`). Replace the `IC` text node with a small inline anvil glyph — a compact inline SVG path (simple anvil silhouette, single `currentColor` fill) sized to fill the same square, so it inherits the existing border/glow/color treatment with no CSS structural changes beyond what's needed for the orange accent (below).

## Color changes

Add two new CSS custom properties to the `:root` block in `styles.css` (alongside the existing `--neon-cyan`, `--neon-purple`, etc.):

```css
--brand-orange: #ff7a3d;
--neon-orange: 255,122,61;
```

Apply orange only at brand moments, leaving every other existing rule (nav, borders, focus rings, table hovers, status pills, secondary accents) untouched:

- `.brand-mark`: border/background/glow switch from `rgba(var(--neon-cyan),*)` to `rgba(var(--neon-orange),*)`, glyph color from `var(--primary2)` to `var(--brand-orange)`
- Login `<h1>` (`#login-screen h1` or equivalent selector — confirmed at implementation time): add an orange text-shadow/glow consistent with the mockup's glowing wordmark
- `.primary` and `.primary:hover` (the main CTA button style used for Create/Save/Approve actions across the app): switch from cyan-tinted background/border/shadow to orange-tinted, matching the mockup's orange buttons

The existing "standard" (calm) theme (`body[data-theme="standard"]`) already overrides `--primary`/`--primary2` to a blue tone independent of the neon variables — no change needed there; the orange brand accent only affects the neon theme's brand-specific rules above, not the calm theme, since the calm theme doesn't currently use brand-mark/login glow effects at neon intensity either.

## Testing

- Update `test/static.test.js`'s existing assertion (name change only, same test).
- No new test coverage needed — this is a text/CSS-only change with no new logic or behavior to unit test. Existing test suite must remain green.

## Verification

- Full test suite passes after the rename.
- Visual check via `kubectl port-forward` (or equivalent local run): title bar reads "Anvilonix", sidebar brand shows the anvil glyph with an orange glow, login header glows orange, primary buttons (e.g. "Create Instance") render with orange styling, while nav highlighting/borders/focus rings/status pills remain cyan/green/purple/amber as before.
