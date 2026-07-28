import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../public/index.html', import.meta.url),'utf8');
const js=fs.readFileSync(new URL('../public/app.js', import.meta.url),'utf8');
const css=fs.readFileSync(new URL('../public/styles.css', import.meta.url),'utf8');
test('Workload Center is a first-class navigation destination',()=>{ assert.match(html,/id="nav-workloads"[^>]*>[^<]*<span>▣<\/span>Workload Center/); assert.match(html,/data-cat="all">Overview/); });
test('Workload Center includes recommendations and activity',()=>{ assert.match(html,/id="workload-center-recommendations"/); assert.match(html,/id="workload-center-activity"/); assert.match(js,/function renderWorkloadCenterInsights/); assert.match(css,/workload-center-insights/); });
