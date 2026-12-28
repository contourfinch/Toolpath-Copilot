import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const s=await readFile('native/bridge.js','utf8'),a=s.indexOf('function validateReliefBoundary('),b=s.indexOf('\nfunction ',a+1),ctx=vm.createContext({});vm.runInContext(s.slice(a,b),ctx);
const r={kind:'relief3d',object_ids:['model'],boundary_object_ids:['rect'],settings:{bounding:2}};
assert.equal(ctx.validateReliefBoundary(r,[{id:'rect',flags:2}])[0],'rect');
for(const change of [{kind:'pocket3d'},{settings:{bounding:0}},{boundary_object_ids:['rect','rect']},{boundary_object_ids:['model']}])assert.throws(()=>ctx.validateReliefBoundary({...r,...change},[{id:'rect',flags:2}]),/boundaries/);
assert.throws(()=>ctx.validateReliefBoundary({...r,boundary_object_ids:undefined},[]),/requires/);
console.log('Relief boundary validation passed');
