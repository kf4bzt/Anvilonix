import test from 'node:test';
import assert from 'node:assert/strict';
import {score,rank} from '../public/workspace/command-palette.js';

const cmds=[
 {group:'Pages',label:'Infrastructure',suggested:true},
 {group:'Pages',label:'Monitoring',suggested:true},
 {group:'Instances',label:'web',keywords:'member-a 10.0.0.5 container'},
 {group:'Actions',label:'Restart web'},
 {group:'Actions',label:'Stop web'},
 {group:'Actions',label:'Restart db'},
 {group:'Templates',label:'Deploy Nextcloud',keywords:'nextcloud storage'},
];

test('every word must match in order; word starts and whole words rank higher',()=>{
 assert.equal(score('xyz','Restart web'),0);
 assert.ok(score('rest web','Restart web')>0);
 assert.equal(score('web rest','Restart web')>0,true,'words match independently');
 assert.ok(score('res','Restart web')>score('art','Restart web'),'a word start beats the middle');
 assert.ok(score('web','web')>score('web','Restart web'),'a label starting with the word wins');
});

test('ranking groups results, best group first, and an empty query shows suggestions',()=>{
 assert.deepEqual(rank(cmds,'').map(c=>c.label),['Infrastructure','Monitoring']);
 const r=rank(cmds,'restart web');
 assert.equal(r[0].label,'Restart web');assert.ok(!r.some(c=>c.label==='Stop web'));
 const g=rank(cmds,'web').map(c=>c.group);
 assert.deepEqual(g,[...g].sort((a,b)=>g.indexOf(a)-g.indexOf(b)),'each group is one block');
 assert.equal(rank(cmds,'10.0.0.5')[0].label,'web','keywords such as the address match');
 assert.equal(rank(cmds,'nextcl')[0].label,'Deploy Nextcloud');
 assert.equal(rank(cmds,'zzz').length,0);
 assert.equal(score('restart','Deploy PostgreSQL Database'),0,'scattered letters do not match');
});
