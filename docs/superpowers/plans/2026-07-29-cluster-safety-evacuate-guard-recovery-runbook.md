# Cluster Safety: Evacuate Guard + Recovery Runbook — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the panel from stranding the sole cluster member, and give operators an in-app runbook to recover an Incus host whose clustered database has lost its leader.

**Architecture:** One tested server-side change (a per-member `available` flag) feeds a client-side typed-confirm guard on the last-available evacuate. A fully static recovery runbook (dialog) is reachable from the cluster header and auto-surfaced when an environment is unreachable — static so it renders from the healthy panel pod even when the target Incus API is down.

**Tech Stack:** Node/Express ESM (no build step), vanilla browser `public/app.js` (classic script) + `public/index.html` + `public/styles.css`, `node --test` with string-assertion front-end tests via `fs.readFileSync`.

## Global Constraints

- No build step. `public/app.js` is a classic browser script (not importable by `node --test`); front-end behavior is verified by string-assertions over `public/app.js` / `public/index.html` read with `fs.readFileSync(new URL('../public/<file>', import.meta.url), 'utf8')`.
- Server logic that carries real branching (the `available` mapping) gets true unit tests in `lib` via `node --test`.
- "Available" means `status === 'Online'` (case/whitespace-insensitive); every other status is unavailable.
- "Last available member" = of the members currently `available`, this member is the only one (`availableCount <= 1 && thisMemberIsAvailable`).
- The server evacuate/restore routes stay permissive — the guard is client-side UX only. No new server routes.
- Recovery runbook is static markup/text: package paths primary, snap paths noted inline. No SSH, no host execution, no app-driven `recover-from-quorum-loss`.
- Deploy target image: `192.168.1.156:5000/incus-control:v42`; manifest `k8s/incus-control/deployment.yaml`.
- Full suite green (`node --test`) and `node --check public/app.js server.js` before deploy.

---

### Task 1: Per-member `available` flag (server, unit-tested)

**Files:**
- Modify: `incus-control/lib/clusterView.js`
- Test: `incus-control/test/clusterView.test.js`

**Interfaces:**
- Consumes: nothing new.
- Produces: `normalizeMember(member, state)` return object gains `available: boolean`. Consumed by the client in Task 2 as `m.available`.

- [ ] **Step 1: Write the failing test**

Add to `incus-control/test/clusterView.test.js`:

```js
test('normalizeMember flags availability from status (Online only)', () => {
  assert.equal(normalizeMember({ server_name: 'a', status: 'Online' }).available, true);
  assert.equal(normalizeMember({ server_name: 'a', status: ' online ' }).available, true); // tolerant
  assert.equal(normalizeMember({ server_name: 'b', status: 'Evacuated' }).available, false);
  assert.equal(normalizeMember({ server_name: 'c', status: 'Offline' }).available, false);
  assert.equal(normalizeMember({ server_name: 'd' }).available, false); // Unknown default
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/clusterView.test.js`
Expected: FAIL — `available` is `undefined`.

- [ ] **Step 3: Add the flag**

In `incus-control/lib/clusterView.js`, inside the returned object of `normalizeMember`, add after the `status` field:

```js
    status: member.status || 'Unknown',
    available: String(member.status || '').trim().toLowerCase() === 'online',
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/clusterView.test.js`
Expected: PASS (existing normalizeMember test still passes too).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/clusterView.js incus-control/test/clusterView.test.js
git commit -m "feat(incus-control): tested available flag on cluster members"
```

---

### Task 2: Typed-confirm guard on evacuating the last available member (client)

**Files:**
- Modify: `incus-control/public/index.html` (add the guard `<dialog>`)
- Modify: `incus-control/public/app.js` (`memberAction` routing + helpers)
- Test: `incus-control/test/cluster-safety.test.js` (new)

**Interfaces:**
- Consumes: `m.available` from Task 1 (present on `clusterMembers` entries).
- Produces: `isLastAvailableMember(name)` and `confirmEvacuateLastMember(name)` in `app.js`; dialog ids `evac-guard-dialog`, `evac-guard-copy`, `evac-guard-input`, `evac-guard-confirm` in `index.html`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/cluster-safety.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('typed-confirm guard dialog exists and is gated on the member name', () => {
  assert.match(html, /id="evac-guard-dialog"/);
  assert.match(html, /id="evac-guard-input"/);
  assert.match(html, /id="evac-guard-confirm"[^>]*disabled/);
  assert.match(js, /function isLastAvailableMember/);
  assert.match(js, /function confirmEvacuateLastMember/);
  // guard is only taken for evacuate, and resolves true only on explicit confirm + exact name match
  assert.match(js, /action === 'evacuate' && isLastAvailableMember\(member\)/);
  assert.match(js, /returnValue === 'confirm'/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/cluster-safety.test.js`
Expected: FAIL — ids and functions absent.

- [ ] **Step 3: Add the guard dialog to index.html**

In `incus-control/public/index.html`, immediately before the existing recovery-restore dialog (search `id="recovery-restore-dialog"`) — or adjacent to the other `<dialog>` elements — add:

```html
<dialog id="evac-guard-dialog" class="confirm-dialog">
  <form method="dialog">
    <h3>⚠ Evacuate the only available cluster member</h3>
    <p id="evac-guard-copy" class="metric-note"></p>
    <label class="field"><span>Type the member name to confirm</span>
      <input id="evac-guard-input" type="text" autocomplete="off" spellcheck="false"></label>
    <div class="dialog-actions">
      <button value="cancel" class="ghost" type="submit">Cancel</button>
      <button id="evac-guard-confirm" value="confirm" class="danger" type="submit" disabled>Evacuate</button>
    </div>
  </form>
</dialog>
```

- [ ] **Step 4: Route `memberAction` through the guard**

In `incus-control/public/app.js`, replace `memberAction` (currently the plain-`confirm` version) with:

```js
async function memberAction(member, action) {
  if (action === 'evacuate' && isLastAvailableMember(member)) {
    if (!(await confirmEvacuateLastMember(member))) return;
  } else if (!confirm(`${action === 'evacuate' ? 'Evacuate' : 'Restore'} member ${member}?`)) {
    return;
  }
  try { await api('POST', `/api/servers/${currentServer}/cluster/members/${encodeURIComponent(member)}/${action}`); toast(`${member} ${action} requested.`, 'success'); await loadCluster(); }
  catch (e) { toast(e.message, 'error'); }
}

function isLastAvailableMember(member) {
  const available = clusterMembers.filter((m) => m.available);
  return available.length <= 1 && available.some((m) => m.name === member);
}

function confirmEvacuateLastMember(member) {
  const dialog = $('#evac-guard-dialog');
  const input = $('#evac-guard-input');
  const confirmBtn = $('#evac-guard-confirm');
  $('#evac-guard-copy').textContent = `This stops every instance on '${member}'. There is no other member to migrate them to, and the panel may lose contact with this environment until you restore it.`;
  input.value = '';
  confirmBtn.disabled = true;
  const onInput = () => { confirmBtn.disabled = input.value.trim() !== member; };
  input.addEventListener('input', onInput);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      input.removeEventListener('input', onInput);
      resolve(dialog.returnValue === 'confirm' && input.value.trim() === member);
    }, { once: true });
    dialog.showModal();
  });
}
```

- [ ] **Step 5: Run test + syntax check**

Run: `cd incus-control && node --test test/cluster-safety.test.js && node --check public/app.js`
Expected: PASS, no syntax errors.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/cluster-safety.test.js
git commit -m "feat(incus-control): typed-confirm guard for evacuating the last cluster member"
```

---

### Task 3: Static cluster recovery runbook + entry points (client)

**Files:**
- Modify: `incus-control/public/index.html` (recovery `<dialog>` with static runbook)
- Modify: `incus-control/public/app.js` (`openClusterRecovery`, copy handler, two entry points)
- Modify: `incus-control/public/styles.css` (minor, if needed — reuse existing dialog/pre classes)
- Test: `incus-control/test/cluster-safety.test.js` (extend)

**Interfaces:**
- Consumes: existing `loadCluster()` header and its catch branch; `toast()`.
- Produces: `openClusterRecovery()` in `app.js`; dialog id `cluster-recovery-dialog`; header trigger id `cluster-recovery-btn`; error-branch trigger id `cluster-recovery-link`.

- [ ] **Step 1: Write the failing test**

Append to `incus-control/test/cluster-safety.test.js`:

```js
test('static recovery runbook dialog carries the cowsql recovery steps', () => {
  assert.match(html, /id="cluster-recovery-dialog"/);
  assert.match(html, /recover-from-quorum-loss/);
  assert.match(html, /systemctl kill --signal=SIGKILL/);
  assert.match(html, /database\.bak/);
  assert.match(html, /cluster restore/);
  assert.match(html, /\/var\/snap\/incus\/common\/incus\/database/); // snap variant noted
});

test('recovery runbook has both entry points wired', () => {
  assert.match(html, /id="cluster-recovery-dialog"/);
  assert.match(js, /function openClusterRecovery/);
  assert.match(js, /cluster-recovery-btn/);   // always-visible header trigger
  assert.match(js, /cluster-recovery-link/);  // auto-surfaced in the unreachable branch
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/cluster-safety.test.js`
Expected: FAIL — recovery dialog + wiring absent.

- [ ] **Step 3: Add the recovery dialog to index.html**

In `incus-control/public/index.html`, adjacent to the guard dialog from Task 2, add:

```html
<dialog id="cluster-recovery-dialog" class="recovery-runbook">
  <form method="dialog"><div class="dialog-actions"><button value="close" class="ghost" type="submit">Close</button></div></form>
  <h3>Cluster recovery — restoring a stuck Incus host</h3>
  <p class="metric-note">If an environment is unreachable and the daemon logs show <code>no available cowsql leader</code>, the Incus API is down and the panel cannot fix it remotely. These are host-level steps to run over SSH. Back up before recovery, and confirm subcommands with <code>incus admin cluster --help</code> for your version.</p>

  <ol class="runbook">
    <li><strong>Diagnose</strong>
      <pre id="rb-1">sudo journalctl -u incus -n 80 --no-pager</pre>
      <button class="ghost compact" type="button" data-copy-target="rb-1">Copy</button>
      <p class="metric-note">Look for <code>no available cowsql leader</code>.</p></li>

    <li><strong>Force the daemon down</strong> (a stuck daemon ignores a graceful stop)
      <pre id="rb-2">sudo systemctl kill --signal=SIGKILL incus.service
sudo systemctl stop incus.socket
ps aux | grep -i incusd | grep -v grep
sudo pkill -9 incusd   # only if the line above still shows incusd</pre>
      <button class="ghost compact" type="button" data-copy-target="rb-2">Copy</button></li>

    <li><strong>Back up the database</strong>
      <pre id="rb-3">sudo cp -a /var/lib/incus/database /var/lib/incus/database.bak-$(date +%s)
# snap install: /var/snap/incus/common/incus/database</pre>
      <button class="ghost compact" type="button" data-copy-target="rb-3">Copy</button></li>

    <li><strong>Inspect, then recover</strong> (daemon stopped)
      <pre id="rb-4">sudo incus admin cluster list-database
sudo incus admin cluster recover-from-quorum-loss</pre>
      <button class="ghost compact" type="button" data-copy-target="rb-4">Copy</button></li>

    <li><strong>Restart and verify</strong>
      <pre id="rb-5">sudo systemctl start incus.socket incus.service
sleep 20 &amp;&amp; incus cluster list</pre>
      <button class="ghost compact" type="button" data-copy-target="rb-5">Copy</button></li>

    <li><strong>Un-evacuate</strong> (if the member shows <code>EVACUATED</code>)
      <pre id="rb-6">incus cluster restore &lt;member-name&gt;
incus start &lt;name&gt;</pre>
      <button class="ghost compact" type="button" data-copy-target="rb-6">Copy</button></li>
  </ol>
</dialog>
```

- [ ] **Step 4: Add `openClusterRecovery` + copy handler + entry points**

In `incus-control/public/app.js`:

(a) Add the opener and a delegated copy handler (place near the other cluster functions):

```js
function openClusterRecovery() { $('#cluster-recovery-dialog')?.showModal(); }

$('#cluster-recovery-dialog')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-copy-target]');
  if (!btn) return;
  const pre = document.getElementById(btn.dataset.copyTarget);
  if (pre && navigator.clipboard) navigator.clipboard.writeText(pre.textContent).then(() => toast('Copied', 'success')).catch(() => {});
});
```

(b) In `loadCluster()`, the **success** branch header (the `view.innerHTML = ...` at the clustered head): add a header button and wire it. Change the admin buttons segment to also include:

```html
<button class="ghost" id="cluster-recovery-btn" type="button">Cluster recovery</button>
```

and after the existing header wiring add:

```js
$('#cluster-recovery-btn')?.addEventListener('click', openClusterRecovery);
```

(c) In `loadCluster()`, the **catch** (unreachable) branch, append a recovery trigger to the error markup and wire it — regardless of role (recovery guidance is useful to anyone):

```js
// in the catch-branch innerHTML, after the existing content:
`<button class="ghost" id="cluster-recovery-link" type="button">See recovery steps</button>`
// and after setting innerHTML:
$('#cluster-recovery-link')?.addEventListener('click', openClusterRecovery);
```

- [ ] **Step 5: Run test + syntax check**

Run: `cd incus-control && node --test test/cluster-safety.test.js && node --check public/app.js`
Expected: PASS, no syntax errors.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css
git commit -m "feat(incus-control): static cluster-recovery runbook with two entry points"
```

---

### Task 4: Full verification + deploy `:v42`

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Full suite + syntax**

Run: `cd incus-control && node --test && node --check public/app.js server.js`
Expected: all tests pass; no syntax errors.

- [ ] **Step 2: Build + push image**

```bash
cd /home/kf4bzt/homelab
podman build -t 192.168.1.156:5000/incus-control:v42 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v42
```
Expected: `v42` present in `http://192.168.1.156:5000/v2/incus-control/tags/list`.

- [ ] **Step 3: Bump manifest**

In `k8s/incus-control/deployment.yaml`, change `:v41` → `:v42`.

- [ ] **Step 4: Merge branch to main and push**

Use superpowers:finishing-a-development-branch (Option 1: merge locally). Then push main; ArgoCD rolls it out.

- [ ] **Step 5: Update memory**

Append the cluster-safety feature (evacuate guard + recovery runbook, `:v42`) to `project_incus_control_panel.md` and the MEMORY.md hook line.

---

## Self-Review

**Spec coverage:** Prong A (available flag → Task 1; typed-confirm guard → Task 2) and Prong B (static runbook + two entry points → Task 3) both covered; deploy + memory in Task 4. ✅

**Placeholder scan:** All code steps contain complete code; runbook content is literal; no TBD/TODO. ✅

**Type consistency:** `available` produced in Task 1, consumed as `m.available` in Task 2. `isLastAvailableMember` / `confirmEvacuateLastMember` defined and referenced consistently in Task 2. `openClusterRecovery` + ids `cluster-recovery-dialog`/`-btn`/`-link` consistent across Task 3 markup, JS, and tests. ✅
