import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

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

test('static recovery runbook dialog carries the cowsql recovery steps', () => {
  assert.match(html, /id="cluster-recovery-dialog"/);
  assert.match(html, /recover-from-quorum-loss/);
  assert.match(html, /systemctl kill --signal=SIGKILL/);
  assert.match(html, /database\.bak/);
  assert.match(html, /cluster restore/);
  assert.match(html, /\/var\/snap\/incus\/common\/incus\/database/); // snap variant noted
});

test('recovery runbook has both entry points wired', () => {
  assert.match(js, /function openClusterRecovery/);
  assert.match(js, /cluster-recovery-btn/);   // always-visible header trigger
  assert.match(js, /cluster-recovery-link/);  // auto-surfaced in the unreachable branch
});
