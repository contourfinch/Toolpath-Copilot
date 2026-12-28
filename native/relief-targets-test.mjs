import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function main(){
  const models=[{id:1,group_ids:['model-group']}],objects=[{id:'step-mesh',model_id:1,faces:[{id:1}]},{id:'nested-mesh',model_id:1,faces:[{id:2}]},{id:'empty',model_id:1,faces:[]}];
  const context=vm.createContext({readModels:()=>({models}),readModelObjects:()=>({objects}),readObjects:()=>({objects:[{id:'boundary',flags:2}]})});
  vm.runInContext(await readFile('native/relief-targets.js','utf8'),context);
  assert.deepEqual(Array.from(context.resolveReliefTargets(['model-group'],models,objects)),['step-mesh','nested-mesh']);
  assert.deepEqual(Array.from(context.resolveReliefTargets(['step-mesh'],models,objects)),['step-mesh']);
  assert.deepEqual(Array.from(context.resolveReliefTargets(['model-group','step-mesh'],models,objects)),['step-mesh','nested-mesh']);
  assert.throws(()=>context.resolveReliefTargets(['boundary'],models,objects),/actual imported/);
  assert.throws(()=>context.resolveReliefTargets(['model-group'],models,[]),/actual imported/);
  const stl=[{model_id:1,id:'model-group',group:true,stl_mesh:{vertex_count:24}}];
  assert.deepEqual(Array.from(context.resolveReliefTargets(['model-group'],models,stl,true)),['model-group']);
  assert.throws(()=>context.resolveReliefTargets(['model-group'],models,stl,false),/actual imported/);
  assert.deepEqual(Array.from(context.normalizeSavedReliefTargets({selectedmeshes:['model-group','boundary']})),['step-mesh','nested-mesh','boundary']);
  assert.throws(()=>context.normalizeSavedReliefTargets({selectedmeshes:['step-mesh','missing']}),/Unknown Relief/);
  console.log('Relief targets: group aliases resolve to actual meshes, multiple bodies retained, legacy selections normalized and boundaries separated');
}

await main();
