# Infrastructure Topology presentation

The production component is the `#topology-view` section in
[`public/index.html`](../public/index.html), driven by
[`public/ui/topology.js`](../public/ui/topology.js) and
[`public/ui/topology.css`](../public/ui/topology.css). It uses native SVG and the
application CSS tokens; no Tailwind runtime or new graph dependency is required.
The application provides real refresh, pan, zoom, fit, selection, inferred-path
filtering, alert filtering, node spacing, impact preview, service declarations,
and an optional Jarvis analysis action. Jarvis is disabled when the assistant is
unavailable. The selected-resource inspector shows loaded operational confidence
(or `—/100` when unevaluated), dependency evidence, and direct/prerequisite alerts.

## Color and evidence legend

| Element | Token / color | Treatment |
| --- | --- | --- |
| Canvas | `canvas` / `#060913` | 24px dot grid, `#23335C` at 40% opacity |
| Node card / inspector | `surface` / `#0E1528` | 1px `border-subtle` outline |
| Inputs / unconfirmed badge | `elevated` / `#17223F` | Slate text and sapphire outline |
| Selected node | `cyan-electric` / `#00F0FF` | Cyan outline and soft cyan glow |
| Observed evidence | `cyan-electric` / `#00F0FF` | Solid, 80% opacity |
| Declared evidence | `cobalt-luminous` / `#3B82F6` | Dashed `6 4`, 80% opacity |
| Inferred evidence | `jarvis-violet` / `#A855F7` | Dotted `2 4`, 80% opacity |
| Potential impact | `status-warning` / `#FFAB00` | Amber pulse, stationary without motion preference |
| Confirmed alert count | `status-danger` / `#FF1744` | White count and soft crimson glow |
| Unconfirmed count | `elevated` / `#17223F` | `#94A3B8` count, `border-subtle` ring, no glow |

Arrows always point **prerequisite → consumer**. Observed evidence describes
relationships supplied by the current infrastructure snapshot; it is not a claim
that packets or application availability were measured. Declared dependencies
come from saved service declarations. Inferred paths currently come from
heuristics, not an AI verdict, and inclusion in impact analysis is opt-in.
Amber means potential downstream reachability, not a proven outage. Badge
severity and freshness remain available in titles and inspector details.

## Tailwind-compatible theme extension

For a Tailwind consumer that accepts a `theme.extend` configuration, use this
mapping. The production component uses the CSS variables in the right-hand side,
so a subsequent palette change also updates adapted components.

```js
const topologyTheme = {
  colors: {
    canvas: 'var(--bg)',
    surface: 'var(--panel)',
    elevated: 'var(--panel2)',
    'border-subtle': 'var(--edge)',
    'cyan-electric': 'var(--primary)',
    'cobalt-luminous': 'var(--infrastructure)',
    'jarvis-violet': 'var(--intelligence)',
    'jarvis-magenta': 'var(--intelligence2)',
    'status-success': 'var(--success)',
    'status-warning': 'var(--warning)',
    'status-danger': 'var(--danger)',
  },
  boxShadow: {
    'glow-cyan': '0 0 12px rgba(0, 240, 255, 0.25)',
    'glow-violet': '0 0 12px rgba(168, 85, 247, 0.25)',
    'glow-danger': '0 0 12px rgba(255, 23, 68, 0.25)',
  },
};
// Merge topologyTheme into theme.extend in the consuming build configuration.
```

## Complete Tailwind markup example

This is illustrative markup for a consuming Tailwind application after configuring
the tokens above and loading the application's root CSS variables. Incus host and
GitLab runner are sample data, not discovered production resources. Bind each
`data-topology-action` control to the consuming graph renderer. The working native
SVG implementation linked above already supplies these behaviors.

```html
<section class="overflow-hidden rounded-2xl border border-border-subtle bg-surface text-slate-100"
         aria-labelledby="example-topology-title">
  <header class="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle p-4">
    <h2 id="example-topology-title" class="text-lg font-semibold">Infrastructure Topology</h2>
    <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Map controls">
      <button type="button" data-topology-action="refresh" class="rounded border border-border-subtle px-3 py-2 hover:bg-elevated">Refresh</button>
      <button type="button" data-topology-action="zoom-out" aria-label="Zoom out" class="rounded border border-border-subtle px-3 py-2">−</button>
      <output aria-label="Map zoom" class="tabular-nums">100%</output>
      <button type="button" data-topology-action="zoom-in" aria-label="Zoom in" class="rounded border border-border-subtle px-3 py-2">+</button>
      <button type="button" data-topology-action="fit" class="rounded border border-border-subtle px-3 py-2 hover:bg-elevated">Fit all</button>
      <button type="button" data-topology-action="focus" class="rounded border border-cyan-electric px-3 py-2 text-cyan-electric">Focus selected</button>
      <button type="button" data-topology-action="impact" aria-pressed="false" class="rounded border border-status-warning px-3 py-2 text-status-warning">Show potential impact</button>
      <button type="button" data-topology-action="analyze" class="rounded border border-jarvis-violet bg-gradient-to-r from-jarvis-violet to-jarvis-magenta px-3 py-2 text-canvas shadow-glow-violet">Ask Jarvis to analyze</button>
    </div>
  </header>

  <div class="flex flex-wrap items-center gap-4 border-b border-border-subtle p-4">
    <label class="flex items-center gap-2">
      Resource
      <select data-topology-action="select" class="rounded border border-border-subtle bg-elevated p-2">
        <option value="host:example">Incus host</option>
        <option value="service:runner">GitLab runner</option>
      </select>
    </label>
    <label class="flex items-center gap-2"><input type="checkbox" data-topology-action="include-inferred" /> Include inferred paths</label>
    <label class="flex items-center gap-2"><input type="checkbox" checked data-topology-action="show-alerts" /> Show alert signals</label>
    <label class="flex items-center gap-2">Node spacing <input type="range" min="1" max="2.5" step="0.1" value="1.2" data-topology-action="spacing" /></label>
  </div>

  <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px]">
    <div class="relative min-h-[420px] bg-canvas" tabindex="0" aria-label="Topology map"
         style="background-image:radial-gradient(circle,rgba(35,51,92,.4) 1px,transparent 1px);background-size:24px 24px">
      <svg viewBox="0 0 720 420" class="h-full w-full" role="img" aria-labelledby="example-graph-title">
        <title id="example-graph-title">Example Incus host prerequisite and GitLab runner consumer</title>
        <defs>
          <marker id="example-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0 0 L8 4 L0 8 Z" fill="context-stroke" />
          </marker>
        </defs>
        <path d="M284 210 H428" fill="none" class="stroke-cyan-electric" stroke-width="2" opacity=".8" marker-end="url(#example-arrow)">
          <title>Observed dependency: prerequisite → consumer</title>
        </path>
        <g transform="translate(60 162)" role="button" tabindex="0" aria-label="Select Incus host" aria-pressed="true">
          <rect width="224" height="96" rx="12" class="fill-surface stroke-cyan-electric drop-shadow-[0_0_6px_rgba(0,240,255,0.25)]" stroke-width="2" />
          <text x="16" y="34" class="fill-slate-100" font-size="16">Incus host</text>
          <text x="16" y="62" class="fill-slate-400" font-size="12">Prerequisite · example resource</text>
        </g>
        <g transform="translate(436 162)" role="button" tabindex="0" aria-label="Select GitLab runner, 2 alert signals" aria-pressed="false">
          <rect width="224" height="96" rx="12" class="fill-surface stroke-border-subtle" />
          <text x="16" y="34" class="fill-slate-100" font-size="16">GitLab runner</text>
          <text x="16" y="62" class="fill-slate-400" font-size="12">Consumer · example resource</text>
          <circle cx="214" cy="4" r="12" class="fill-status-danger drop-shadow-[0_0_6px_rgba(255,23,68,0.25)]" />
          <text x="214" y="8" text-anchor="middle" fill="white" font-size="11" font-weight="700">2</text>
        </g>
      </svg>
    </div>

    <aside class="max-h-[480px] overflow-y-auto border-t border-border-subtle bg-surface p-4 lg:border-l lg:border-t-0" aria-label="Node detail inspector">
      <h3 class="font-semibold">Incus host</h3>
      <p class="mt-1 text-sm text-slate-400">Example selected prerequisite</p>
      <div class="mt-4 rounded-lg border border-cobalt-luminous p-3">
        <p class="text-sm">Operational confidence</p>
        <strong class="text-2xl text-cobalt-luminous">—/100</strong>
        <p class="text-xs text-slate-400">Not evaluated for this resource</p>
      </div>
      <h4 class="mt-4 font-semibold">Active alert context</h4>
      <article class="mt-2 rounded border border-border-subtle border-l-status-danger p-3">
        <strong class="text-status-danger">Example alert signal</strong>
        <p class="text-sm text-slate-400">Display the evaluator's message and observation timestamp here.</p>
      </article>
      <h4 class="mt-4 font-semibold">Potentially affected</h4>
      <p class="text-sm">GitLab runner · observed path</p>
      <p class="mt-2 text-xs text-slate-400">Dependency reachability is not proof of an outage.</p>
    </aside>
  </div>

  <footer class="flex flex-wrap gap-4 border-t border-border-subtle p-4 text-xs text-slate-400" aria-label="Topology color legend">
    <span>Prerequisite → consumer</span>
    <span class="inline-flex items-center gap-2"><svg width="30" height="12" aria-hidden="true"><line x1="0" y1="6" x2="30" y2="6" class="stroke-cyan-electric" stroke-width="2" opacity=".8" /></svg>Observed</span>
    <span class="inline-flex items-center gap-2"><svg width="30" height="12" aria-hidden="true"><line x1="0" y1="6" x2="30" y2="6" class="stroke-cobalt-luminous" stroke-width="2" stroke-dasharray="6 4" opacity=".8" /></svg>Declared</span>
    <span class="inline-flex items-center gap-2"><svg width="30" height="12" aria-hidden="true"><line x1="0" y1="6" x2="30" y2="6" class="stroke-jarvis-violet" stroke-width="2" stroke-dasharray="2 4" opacity=".8" /></svg>Inferred</span>
    <span class="text-status-warning">Amber pulse: potential impact</span>
    <span class="inline-flex items-center gap-2"><b class="rounded-full bg-status-danger px-2 text-white shadow-glow-danger">2</b>Direct alert signals</span>
    <span class="inline-flex items-center gap-2"><b class="rounded-full border border-border-subtle bg-elevated px-2 text-slate-400">?</b>Freshness or coverage unconfirmed</span>
  </footer>
</section>
```

## Renderer configuration

[`public/topologyPresentation.js`](../public/topologyPresentation.js) exports the
actual `topologyEdgeStyles` object used by the SVG renderer:

```js
export const topologyEdgeStyles = {
  observed: { stroke: 'var(--primary)', strokeDasharray: 'none', opacity: 0.8 },
  declared: { stroke: 'var(--infrastructure)', strokeDasharray: '6 4', opacity: 0.8 },
  inferred: { stroke: 'var(--intelligence)', strokeDasharray: '2 4', opacity: 0.8 },
};
```

SVG/D3 consumers can assign these values to `stroke`, `stroke-dasharray`, and
`opacity`. React Flow consumers can use the entries as edge `style` objects.
A canvas renderer such as Cytoscape needs resolved color values; translate
`stroke` to its line color, split `strokeDasharray` into numeric dash lengths,
and set the corresponding solid/dashed line mode. Resolve the palette from the
map element, not from `document.documentElement`, so theme inheritance is respected.
Impact mode overrides the evidence color with amber but preserves dash patterns.
Reduced-motion preferences remove the pulse without removing the amber highlight.
