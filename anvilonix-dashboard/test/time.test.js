import test from 'node:test';
import assert from 'node:assert/strict';
import {relative} from '../public/workspace/time.js';
import {categoryIcon,ICON_NAMES} from '../public/workspace/icons.js';
const NOW=Date.parse('2026-11-19T12:00:00Z');
test('relative times read naturally in both directions and fall back to a date',()=>{
 assert.equal(relative('2026-11-19T11:59:40Z',NOW),'just now');
 assert.equal(relative('2026-11-19T11:55:00Z',NOW),'5 min ago');
 assert.equal(relative('2026-11-19T09:00:00Z',NOW),'3 hours ago');
 assert.equal(relative('2026-11-18T11:00:00Z',NOW),'1 day ago');
 assert.equal(relative('2026-11-19T14:00:00Z',NOW),'in 2 hours');
 assert.match(relative('2026-10-01T00:00:00Z',NOW),/2026/);
 assert.equal(relative('not a date',NOW),'not a date');
});
test('every template category maps to an existing icon',()=>{
 for(const c of ['web','dev','productivity','media','iot','database','monitoring','security','network','automation','Golden images','something-new'])assert.ok(ICON_NAMES.includes(categoryIcon(c)),c);
 assert.equal(categoryIcon('Web'),'globe');assert.equal(categoryIcon(undefined),'box');
});
