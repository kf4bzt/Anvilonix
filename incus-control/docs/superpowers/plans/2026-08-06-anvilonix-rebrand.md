# Anvilonix Rebrand Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename the product "Incus Control" to "Anvilonix" everywhere it appears as user/assistant-facing text, and re-skin the primary brand accent from cyan to orange at brand moments (logo, login header, primary buttons) while leaving all other UI colors untouched.

**Architecture:** Pure text-and-CSS change, no new logic, no new files. Task 1 does a straight find-and-replace of the product name across 8 files plus the one test assertion that pins it. Task 2 adds two new CSS custom properties and repoints three existing selectors (`.brand-mark`, `#login h1`, `.primary`/`.primary:hover`) at them, plus swaps the brand-mark's `IC` text for an inline SVG anvil glyph.

**Tech Stack:** Plain HTML/CSS/JS (no build step), Node's built-in test runner (`node --test`).

## Global Constraints

- "Incus" as the underlying technology name (e.g. "Incus containers and virtual machines", "Incus REST API") is NEVER renamed — only the product name "Incus Control" becomes "Anvilonix".
- No layout, component structure, or behavior changes — visual/text only.
- Cyan/green/purple/amber secondary accent colors, nav highlighting, focus rings, borders, table hover states, and status pills are NOT touched.
- The "standard" (calm) theme (`body[data-theme="standard"]`) is not touched by the orange accent — it already overrides `--primary`/`--primary2` independently.

---

### Task 1: Rename "Incus Control" to "Anvilonix"

**Files:**
- Modify: `public/index.html:6` (`<title>`)
- Modify: `public/index.html:12` (login `<h1>`)
- Modify: `public/index.html:26` (sidebar brand text)
- Modify: `public/index.html:188` (workload recommendation copy)
- Modify: `public/index.html:337` (center recommendation copy)
- Modify: `public/app.js:3196` (center recommendation copy, JS-set version of the same string)
- Modify: `lib/assistant.js:13` (log-explain persona sentence)
- Modify: `lib/assistant.js:15` (default system prompt sentence)
- Modify: `routes/assistant.js:27` (`JARVIS_PERSONA` sentence)
- Modify: `routes/alerts.js:50` (test-alert message string)
- Modify: `routes/assistantConfig.js:55` (connectivity-test message string)
- Test: `test/static.test.js:10`

**Interfaces:** None — plain string replacement, no signatures change.

- [ ] **Step 1: Update the failing test assertion first**

In `test/static.test.js`, change:
```js
  assert.match(res.text, /Incus Control/);
```
to:
```js
  assert.match(res.text, /Anvilonix/);
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd /home/kf4bzt/homelab/incus-control && node --test test/static.test.js`
Expected: FAIL — the served `index.html` still contains "Incus Control", not "Anvilonix".

- [ ] **Step 3: Rename in `public/index.html`**

Line 6:
```html
  <title>Anvilonix</title>
```

Line 12:
```html
    <h1>Anvilonix</h1>
```

Line 26:
```html
        <div><strong>Anvilonix</strong><span>Homelab console</span></div>
```

Line 188 — replace `Incus Control is evaluating this workload type.` with `Anvilonix is evaluating this workload type.` (rest of the line unchanged).

Line 337 — replace `Incus Control is evaluating the available information.` with `Anvilonix is evaluating the available information.` (rest of the line unchanged).

- [ ] **Step 4: Rename in `public/app.js`**

Line 3196, change:
```js
$('#center-recommendation-text').textContent = 'Incus Control is evaluating the available information.';
```
to:
```js
$('#center-recommendation-text').textContent = 'Anvilonix is evaluating the available information.';
```
(leave the preceding `$('#center-recommendation-title')...` assignment on the same line untouched)

- [ ] **Step 5: Rename in `lib/assistant.js`**

Line 13, change `output from Incus Control, a web-based management platform` to `output from Anvilonix, a web-based management platform` (rest of the sentence unchanged).

Line 15, change `output from Incus Control, a web-based management platform` to `output from Anvilonix, a web-based management platform` (rest of the sentence unchanged).

- [ ] **Step 6: Rename in `routes/assistant.js`**

Line 27 (`JARVIS_PERSONA`), change `built into Incus Control, a web-based management platform` to `built into Anvilonix, a web-based management platform` (rest of the sentence unchanged).

- [ ] **Step 7: Rename in `routes/alerts.js`**

Line 50, change `'This is a test from Incus Control.'` to `'This is a test from Anvilonix.'`.

- [ ] **Step 8: Rename in `routes/assistantConfig.js`**

Line 55, change `'This is a connectivity test from Incus Control.'` to `'This is a connectivity test from Anvilonix.'`.

- [ ] **Step 9: Run the test to verify it passes**

Run: `cd /home/kf4bzt/homelab/incus-control && node --test test/static.test.js`
Expected: PASS

- [ ] **Step 10: Run the full test suite to check for unrelated breakage**

Run: `cd /home/kf4bzt/homelab/incus-control && npm test`
Expected: all tests PASS (no other test references "Incus Control" — confirmed via repo-wide grep before writing this plan)

- [ ] **Step 11: Commit**

```bash
cd /home/kf4bzt/homelab/incus-control
git add public/index.html public/app.js lib/assistant.js routes/assistant.js routes/alerts.js routes/assistantConfig.js test/static.test.js
git commit -m "rename: Incus Control -> Anvilonix"
```

---

### Task 2: Orange brand accent + anvil brand-mark glyph

**Files:**
- Modify: `public/styles.css:341-361` (`:root` variable block)
- Modify: `public/styles.css:370` (`.brand-mark` neon rule)
- Modify: `public/styles.css:387-388` (`.primary` / `.primary:hover` neon rules)
- Modify: `public/index.html:25` (brand-mark markup)
- Add: new `#login h1` rule in `public/styles.css`

**Interfaces:** None — CSS/markup only, no JS touches these.

- [ ] **Step 1: Add orange CSS variables**

In `public/styles.css`, inside the `:root{...}` block starting at line 340, add two new lines after the existing `--neon-amber:255,189,63;` line (340-361 range):

```css
  --brand-orange:#ff7a3d;
  --neon-orange:255,122,61;
```

- [ ] **Step 2: Repoint `.brand-mark` at orange**

Change line 370 from:
```css
.brand-mark{background:rgba(var(--neon-cyan),.08);border:1px solid rgba(var(--neon-cyan),.8);color:var(--primary2);box-shadow:0 0 10px rgba(var(--neon-cyan),.45),inset 0 0 14px rgba(var(--neon-cyan),.12)}
```
to:
```css
.brand-mark{background:rgba(var(--neon-orange),.08);border:1px solid rgba(var(--neon-orange),.8);color:var(--brand-orange);box-shadow:0 0 10px rgba(var(--neon-orange),.45),inset 0 0 14px rgba(var(--neon-orange),.12)}
.brand-mark svg{width:20px;height:20px;fill:currentColor}
```

- [ ] **Step 3: Repoint `.primary` / `.primary:hover` at orange**

Change lines 387-388 from:
```css
.primary{background:rgba(var(--neon-cyan),.1);border-color:var(--primary);color:var(--primary2);box-shadow:0 0 9px rgba(var(--neon-cyan),.28),inset 0 0 10px rgba(var(--neon-cyan),.08)}
.primary:hover{background:rgba(var(--neon-cyan),.18);box-shadow:0 0 14px rgba(var(--neon-cyan),.38),inset 0 0 12px rgba(var(--neon-cyan),.1)}
```
to:
```css
.primary{background:rgba(var(--neon-orange),.14);border-color:var(--brand-orange);color:#fff;box-shadow:0 0 9px rgba(var(--neon-orange),.32),inset 0 0 10px rgba(var(--neon-orange),.1)}
.primary:hover{background:rgba(var(--neon-orange),.24);box-shadow:0 0 14px rgba(var(--neon-orange),.42),inset 0 0 12px rgba(var(--neon-orange),.14)}
```

- [ ] **Step 4: Add an orange glow to the login header**

Add a new rule immediately after the `.primary:hover{...}` rule from Step 3 (still within the "Alpha 22" neon block, i.e. before the "Alpha 23" comment at the old line 404):

```css
#login h1{color:var(--brand-orange);text-shadow:0 0 18px rgba(var(--neon-orange),.5)}
```

- [ ] **Step 5: Replace the brand-mark's `IC` text with an anvil glyph**

In `public/index.html` line 25, change:
```html
        <div class="brand-mark">IC</div>
```
to:
```html
        <div class="brand-mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 17h13v2H2zM4 9h9l3 3h5v2h-6l-3-3H6v3H4zM9 4h4v3H9z"/></svg></div>
```

- [ ] **Step 6: Run the full test suite**

Run: `cd /home/kf4bzt/homelab/incus-control && npm test`
Expected: all tests PASS (no test asserts on `.brand-mark` inner markup or on specific `styles.css` color values — confirmed via `grep -rn "brand-mark\|neon-cyan" test/` returning no matches before writing this plan)

- [ ] **Step 7: Manual visual verification**

Run: `cd /home/kf4bzt/homelab/incus-control && npm start` (or the project's existing local-run command) and open the app in a browser, or `kubectl port-forward` to the deployed instance if running locally isn't practical.
Confirm: browser tab title reads "Anvilonix"; login screen shows "Anvilonix" glowing orange; sidebar brand mark shows an anvil glyph with an orange glow instead of "IC"/cyan; a primary button (e.g. "Create Instance") renders with orange styling; nav highlighting, borders, focus rings, and status pills are still cyan/green/purple/amber, unchanged.

- [ ] **Step 8: Commit**

```bash
cd /home/kf4bzt/homelab/incus-control
git add public/styles.css public/index.html
git commit -m "feat: orange brand accent and anvil brand-mark glyph"
```
