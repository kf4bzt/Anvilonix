import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../public/index.html', import.meta.url),'utf8');
const js=fs.readFileSync(new URL('../public/app.js', import.meta.url),'utf8');
const css=fs.readFileSync(new URL('../public/styles.css', import.meta.url),'utf8');
test('recommendations open affected workloads through a dedicated workflow',()=>{ assert.match(js,/function openRecommendation\(rec\)/); assert.match(js,/openInstanceDrawer\(instance\)/); assert.doesNotMatch(js,/if \(instance\) openDrawer\(instance\)/); });
test('recommendations route to contextual workload tabs',()=>{ assert.match(js,/category === 'recovery'.*tab: 'snapshots'/s); assert.match(js,/\['resources', 'host'\].*tab: 'metrics'/s); assert.match(js,/category === 'maintenance'.*tab: 'logs'/s); });
test('drawer includes recommendation review lifecycle controls',()=>{ assert.match(html,/id="drawer-recommendation-review"/); assert.match(html,/id="drawer-recommendation-resolve"/); assert.match(html,/id="drawer-recommendation-dismiss"/); assert.match(css,/recommendation-focus/); });
