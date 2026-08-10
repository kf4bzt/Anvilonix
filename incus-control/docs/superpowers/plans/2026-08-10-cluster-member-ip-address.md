# Cluster Member IP Address Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show each cluster member's IP address on the Cluster page, parsed from data the Cluster API already returns — no backend changes.

**Architecture:** `GET /api/servers/:serverId/cluster` already returns each member's `url` field (e.g. `https://192.168.1.136:8443`, via `lib/clusterView.js`'s existing `normalizeMember`), it's just never displayed. A new pure helper, `clusterMemberHost(url)`, extracts just the hostname (`new URL(url).hostname`, defensively returning `''` on empty/malformed input) and is used in one more metric tile on each cluster member card.

**Tech Stack:** Vanilla DOM JS (`public/app.js`, classic script, no build step). No backend, no new dependencies, no build step.

## Global Constraints

- No backend changes — `m.url` is already present in the API response.
- A member with no `url` (or a malformed one) shows as unavailable ("unknown") rather than throwing.
- No new dependencies, no build step.

---

### Task 1: Show the IP address on each member card

**Files:**
- Modify: `public/app.js` (`loadCluster`)
- Modify: `test/cluster-ui.test.js`

**Interfaces:**
- Produces: `function clusterMemberHost(url)` — pure, no DOM dependency, used only within `loadCluster`'s card template in this task.

- [ ] **Step 1: Add the failing static assertion**

In `test/cluster-ui.test.js`, add to the existing test:

```javascript
  assert.match(js, /IP address/);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/cluster-ui.test.js`
Expected: FAIL — no such text exists yet in `app.js`.

- [ ] **Step 3: Add `clusterMemberHost` and the new tile**

In `public/app.js`, inside `async function loadCluster()`, immediately before the `const cards = clusterMembers.map((m) => {` line (search for that exact line), add:

```javascript
  const clusterMemberHost = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
```

Then replace the card template line:

```javascript
    return `<article class="cluster-card"><header><h3>${escapeHtml(m.name)}</h3><span class="fleet-dot ${online ? 'good' : 'risk'}"></span></header><div class="fleet-metrics"><div><span>Status</span><strong>${escapeHtml(m.status)}</strong></div><div><span>Roles</span><strong>${escapeHtml(m.roles.join(', ') || '—')}</strong></div><div><span>Instances</span><strong>${Number(counts[m.name] || 0)}</strong></div><div><span>CPU threads</span><strong>${Number(m.cpuThreads)}</strong></div><div><span>Memory</span><strong>${memPct}%</strong></div><div><span>Incus version</span><strong>${escapeHtml(m.incusVersion || 'unknown')}</strong></div></div>${actions}</article>`;
```

with:

```javascript
    return `<article class="cluster-card"><header><h3>${escapeHtml(m.name)}</h3><span class="fleet-dot ${online ? 'good' : 'risk'}"></span></header><div class="fleet-metrics"><div><span>Status</span><strong>${escapeHtml(m.status)}</strong></div><div><span>Roles</span><strong>${escapeHtml(m.roles.join(', ') || '—')}</strong></div><div><span>Instances</span><strong>${Number(counts[m.name] || 0)}</strong></div><div><span>CPU threads</span><strong>${Number(m.cpuThreads)}</strong></div><div><span>Memory</span><strong>${memPct}%</strong></div><div><span>Incus version</span><strong>${escapeHtml(m.incusVersion || 'unknown')}</strong></div><div><span>IP address</span><strong>${escapeHtml(clusterMemberHost(m.url) || 'unknown')}</strong></div></div>${actions}</article>`;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/cluster-ui.test.js`
Expected: PASS.

- [ ] **Step 5: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add public/app.js test/cluster-ui.test.js
git commit -m "feat(incus-control): show IP address on each cluster member card"
```

---

### Task 2: Deploy and verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`'s image tag, push `main`, ArgoCD hard-refresh (`kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite`), poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (create via `lib/userStore.js` through `kubectl exec`; delete when done), through the real HTTP API, against the real "Incus Cluster" server:

1. `GET /api/servers/:id/cluster` — confirm the response still includes `url` per member (already did, unchanged) and that `GET /` (well, `GET /app.js`) serves the new `clusterMemberHost` logic and "IP address" label.
2. Confirm the real 3 members' known real IPs (`192.168.1.136`, `192.168.1.123`, `192.168.1.102`, from prior sessions' `url` values) would parse correctly from their `url` fields — verify by parsing one directly (e.g. via `node -e "console.log(new URL('https://192.168.1.136:8443').hostname)"`) to confirm the logic produces the expected plain IP.
3. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Cluster page now shows each member's IP address on `:vNN` — purely a frontend addition, parsed from the `url` field the Cluster API already returned (no backend changes at all, unlike the Incus-version tile a couple commits earlier which needed new plumbing). Record what the live verification in Step 3 actually found.
