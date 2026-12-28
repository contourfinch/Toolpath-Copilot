import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const context=vm.createContext({});
vm.runInContext(await readFile('native/scene-lifecycle.js','utf8'),context);
const writes=[];
const pointer=key=>({key,add:offset=>({key,offset,readPointer:()=>`${key}:${offset}:begin`,add:delta=>({writePointer:value=>writes.push({key,offset:offset+delta,value})})})});
const roots=[{id:'live',mesh:pointer('live')},{id:'stale',mesh:pointer('stale')}];
Object.assign(context,{readSceneCoordinateRoots:()=>roots,readPointerVector:()=>[]});
const plan={candidates:[{id:'stale',descendant_count:4,can_clear:true}]};
context.clearRetiredCoordinateChildren(plan);
assert.deepEqual(writes,[{key:'stale',offset:0x2b8,value:'stale:688:begin'},{key:'stale',offset:0x550,value:'stale:1352:begin'}]);
writes.length=0;
assert.throws(()=>context.clearRetiredCoordinateChildren({candidates:[{id:'live',can_clear:false}]}),/protected/);
assert.equal(writes.length,0);
context.readPointerVector=vector=>{if(vector.offset===0x548)throw Error('invalid vector');return[];};
assert.throws(()=>context.clearRetiredCoordinateChildren(plan),/invalid vector/);assert.equal(writes.length,0);
Object.assign(context,{readCoordinateEntries:()=>[{pointer:pointer('coordinate')}],
  readStringVectorElement:()=> 'live',readModels:()=>({models:[]}),readList:()=>[],
  readSetups:()=>({setups:[{paths:[{selectedmeshes:['accepted-source'],gcodemeshuuidmap:{0:['generated']}}]}]}),
});
context.readSceneCoordinateRoots=()=>[{id:'live',name:'Coordinate0',mesh:'live'},{id:'stale',name:'Coordinate1',mesh:'stale'},{id:'borrowed',name:'Coordinate2',mesh:'borrowed'}];
context.sceneSubtreeIds=id=>id==='borrowed'?['borrowed','accepted-source']:id==='stale'?['stale','old-artwork']:['live'];
const report=context.inspectStaleScene();
assert.equal(report.candidates.length,2);
assert.equal(report.cleanup_needed,true);
assert.equal(report.candidates[0].can_clear,true);assert.equal(report.candidates[1].can_clear,false);
context.readStatus=()=>({coordinate:'0x1'});
assert.throws(()=>context.clearRetiredSceneAfterReset(),/empty document/);
console.log('Scene cleanup: live roots excluded, project references protected, validated-vector clearing and empty-reset guard passed');
