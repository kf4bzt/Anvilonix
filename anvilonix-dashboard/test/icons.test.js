import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {icon,ICON_NAMES} from '../public/workspace/icons.js';
import {shortFingerprint,fingerprintChip} from '../public/workspace/fingerprint.js';

test('every icon is inline SVG that inherits colour and is hidden from screen readers unless labelled',()=>{
 for(const name of ICON_NAMES){const svg=icon(name);assert.match(svg,/^<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"/);assert.match(svg,/aria-hidden="true"/);assert.doesNotMatch(svg,/<script|href=|on\w+=/);}
 assert.match(icon('copy','Copy "x"'),/role="img" aria-label="Copy x"/);
 assert.throws(()=>icon('nope'),/Unknown icon/);
});

test('the page shell and every icon name used in the workspace exist',()=>{
 const dir=new URL('../public/workspace/',import.meta.url),shell=readFileSync(new URL('index.html',dir),'utf8');
 const used=[...shell.matchAll(/data-icon="([a-z]+)"/g)].map(m=>m[1]);
 for(const f of ['workspace.js','native-ui.js','first-run-ui.js','monitoring-ui.js','protection-ui.js']){
  const src=readFileSync(new URL(f,dir),'utf8');
  used.push(...[...src.matchAll(/icon\('([a-z]+)'/g)].map(m=>m[1]));
  for(const m of src.matchAll(/metric\('[^']*',.*?,'([a-z!▦▣◉✓▤◇▥◆]+)'\)/g))used.push(m[1]);
 }
 assert.ok(used.length>20);
 for(const n of used)assert.ok(ICON_NAMES.includes(n),`missing icon ${n}`);
 assert.doesNotMatch(shell,/preview-banner|workspace-select|sidebar-note|[◈▦⌘⑂▣⌁⇄⌂⚙⚿⌕↻↪⌄]/);
});

test('fingerprints are shortened for display and copied in full',()=>{
 assert.equal(shortFingerprint('A'.repeat(64)),'aa:aa:aa:aa:aa:aa:aa:aa…');
 assert.equal(shortFingerprint('AB:CD:'+'ef:'.repeat(30)+'01'),'ab:cd:ef:ef:ef:ef:ef:ef…');
 assert.equal(shortFingerprint('short'),'short');
 assert.equal(shortFingerprint('x'.repeat(30)),'x'.repeat(24)+'…');
 const chip=fingerprintChip('a'.repeat(64),'SHA-256 fingerprint');
 assert.match(chip,new RegExp(`data-copy="${'a'.repeat(64)}"`));assert.match(chip,/title="a{64}"/);assert.match(chip,/aria-label="Copy SHA-256 fingerprint"/);
 assert.match(fingerprintChip('<x>"'),/&lt;x&gt;&quot;/);
 assert.match(fingerprintChip(''),/Not reported/);
});
