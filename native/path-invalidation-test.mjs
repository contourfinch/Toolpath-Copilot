import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile('native/bridge.js','utf8');
const start=source.indexOf('function invalidateDetachedCalculations('),end=source.indexOf('\nfunction ',start+1);
const writes=[];
const context=vm.createContext({native:{setPathState:(id,state)=>writes.push({id,state})},locatePath:id=>id,activeSetupKey:()=>0,
 Memory:{alloc:()=>({writeS32:v=>v})},readToolpathGeometries:entries=>entries.map(({path})=>({generated_geometry_present:path.present}))});
vm.runInContext(source.slice(start,end),context);
const paths=[{id:'kept3d',type:6,emPathState:1,present:true},{id:'gone3d',type:7,emPathState:1,present:false},
 {id:'gone2d',type:0,emPathState:1,present:false},{id:'fresh',type:0,emPathState:0,present:false},{id:'edited',type:7,emPathState:1,present:false}];
assert.deepEqual(Array.from(context.invalidateDetachedCalculations(paths,'edited')),['gone3d','gone2d']);
assert.deepEqual(writes,[{id:'gone3d',state:0},{id:'gone2d',state:0}]);
console.log('Output invalidation: only genuinely detached outputs invalidated; owned 2D/3D geometry preserved');
