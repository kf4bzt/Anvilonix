import test from 'node:test';
import assert from 'node:assert/strict';
import { imageChoices, createImagePicker } from '../public/createImagePicker.js';
const catalog = [
 {os:'Rockylinux',release:'9',alias:'rockylinux/9',vm:true,container:true},
 {os:'Rockylinux',release:'9',variant:'cloud',alias:'rockylinux/9/cloud',vm:true,container:true},
 {os:'Debian',release:'12',alias:'debian/12',container:true},
 {os:'Ubuntu',release:'24.04',alias:'ubuntu/24.04',vm:true},
];
test('filters workload availability and distinguishes variants',()=>{
 const vm=imageChoices(catalog,'virtual-machine');assert.equal(vm.length,3);
 assert.equal(vm.find(i=>i.alias==='rockylinux/9/cloud').version,'9 (cloud)');
 assert.equal(vm.find(i=>i.alias==='rockylinux/9').osLabel,'Rocky Linux');
 assert.ok(!imageChoices(catalog,'container').some(i=>i.os==='Ubuntu'));
});
function harness(load){
 const elements=new Map();
 const element=()=>({value:'',checked:false,disabled:false,children:[],listeners:{},classList:{s:new Set(),toggle(k,on){on?this.s.add(k):this.s.delete(k);},add(k){this.s.add(k);},remove(k){this.s.delete(k);},contains(k){return this.s.has(k);}},replaceChildren(){this.children=[];this.value='';},append(e){this.children.push(e);},addEventListener(n,f){this.listeners[n]=f;}});
 const document={querySelector(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);},createElement:element};
 const state={server:'a',type:'virtual-machine',oci:false,local:false,alias:'rockylinux/9'};let selected;
 const picker=createImagePicker({document,load,context:()=>({...state}),onSelect:v=>{selected=v;}});
 return {picker,state,get:id=>document.querySelector('#c-image'+id),selected:()=>selected};
}
test('OS change clears version and requires a corresponding selection',async()=>{
 const h=harness(async()=>catalog);await h.picker.refresh();assert.equal(h.selected(),'rockylinux/9');assert.equal(h.picker.valid(),true);
 h.get('-os').value='Ubuntu';h.get('-os').listeners.change();assert.equal(h.picker.valid(),false);
 assert.deepEqual(h.get('-version').children.map(i=>i.value),['','ubuntu/24.04']);
 h.get('-version').value='ubuntu/24.04';h.get('-version').listeners.change();assert.equal(h.selected(),'ubuntu/24.04');assert.equal(h.picker.valid(),true);
});
test('stale response cannot overwrite a changed workload',async()=>{
 let resolve;let count=0;const h=harness(()=>++count===1?new Promise(r=>resolve=r):Promise.resolve(catalog));
 const old=h.picker.refresh();h.state.type='container';await h.picker.refresh();resolve(catalog);await old;
 assert.ok(!h.get('-os').children.some(i=>i.value==='Ubuntu'));
});
test('failure blocks creation; OCI and local images do not fetch the catalog',async()=>{
 let count=0;const h=harness(async()=>{count++;throw Error('offline');});await h.picker.refresh();assert.equal(h.picker.valid(),false);assert.match(h.get('-status').textContent,/offline/);
 assert.equal(h.get('-retry').classList.contains('hidden'),false);
 h.state.oci=true;await h.picker.refresh();assert.equal(count,1);assert.equal(h.picker.valid(),true);assert.equal(h.get('').required,true);
 h.state.oci=false;h.state.local=true;await h.picker.refresh();assert.equal(count,1);assert.equal(h.get('').required,false);
});
