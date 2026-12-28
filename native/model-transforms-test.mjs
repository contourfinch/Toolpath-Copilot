import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {modelTransformMatrix,modelMatricesMatch} from './model-transform-math.mjs';

async function main(){
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],matrix=identity.slice();matrix.splice(12,3,10,20,30);
  const center=[10,20,30];
  assert.deepEqual(modelTransformMatrix(matrix,center,{kind:'move',delta_mm:[-3,4,5]}).slice(12,15),[7,24,35]);
  const scaled=modelTransformMatrix(matrix,center,{kind:'scale',factor:0.5});
  assert.deepEqual(scaled.slice(12,15),center);assert.equal(scaled[0],0.5);
  for(const axis of ['x','y','z'])for(const degrees of [90,-90,37]){
    const rotated=modelTransformMatrix(matrix,center,{kind:'rotate',axis,degrees});
    assert(modelMatricesMatch(matrix,modelTransformMatrix(rotated,center,{kind:'rotate',axis,degrees:-degrees})));
    assert(rotated.slice(12,15).every((v,k)=>Math.abs(v-center[k])<1e-10));
  }
  assert(modelMatricesMatch(modelTransformMatrix(identity,[0,0,0],{kind:'rotate',axis:'x',degrees:90}),[1,0,0,0,0,0,1,0,0,-1,0,0,0,0,0,1]));
  for(const request of [{kind:'scale',factor:0},{kind:'scale',factor:NaN},{kind:'rotate',axis:'a',degrees:90},{kind:'move',delta_mm:[1,2,Infinity]}])assert.throws(()=>modelTransformMatrix(matrix,center,request));
  assert(!modelMatricesMatch(identity,identity.map((v,i)=>i===12?1:v)));
  let preview=false,setups=[{side:'top',active:true,paths:[]}],outlines=[];
  const state={models:[{model_id:1,meshes:[{matrix}],center_mm:center}]};
  const context=vm.createContext({modelTransformMatrix,modelMatricesMatch,rpc:{exports:{}},onMainThread:f=>f(),
    readSimulationState:()=>({active:preview}),readSetups:()=>({setups}),readCoordinateEntries:()=>[{pointer:{add:()=>0}}],readList:()=>outlines,readStringVector:()=>['outline']});
  vm.runInContext(await readFile('native/model-transforms.js','utf8'),context);
  context.readModelTransforms=()=>state;
  context.hasTransformOutlines=()=>outlines.length>0;
  const request={kind:'move',model_id:1,delta_mm:[1,0,0]};
  assert.equal(context.preflightModelTransform(request).fingerprint,JSON.stringify(state.models));
  preview=true;assert.throws(()=>context.preflightModelTransform(request),/Preview/);preview=false;
  for(const blocked of [[{side:'top',active:true,paths:[]},{side:'bottom',paths:[{}]}],[{side:'bottom',active:true,paths:[]}]]){
    setups=blocked;assert.throws(()=>context.preflightModelTransform(request),/active Top.*any setup/);
  }
  setups=[{side:'top',active:true,paths:[]}];outlines=[{add:()=>0}];
  assert.throws(()=>context.preflightModelTransform(request),/outlines/);outlines=[];
  assert.throws(()=>context.preflightModelTransform({...request,model_id:2}),/Unknown model/);
  context.checkPathMutationBackup=()=>({});
  assert.throws(()=>context.transformModel({...request,expected_fingerprint:'stale'}),/changed after preflight/);
  checkNativePivotCorrection(context,matrix);
  console.log('Model transforms: world-axis math, centered scaling, invalid inputs, all-setup CAM, Preview, outline and stale-state guards passed');
}

function checkNativePivotCorrection(context,initial){
  let actual=initial.slice(),calls=[];
  const mesh={add:offset=>({readFloat:()=>actual[(offset-0x70)/4]})};
  context.readModelTransforms=()=>({models:[{model_id:1,meshes:[{matrix:actual.slice()}],center_mm:actual.slice(12,15)}]});
  context.checkPathMutationBackup=()=>({designArea:'area'});context.ptr=value=>value;
  context.selectTransformModel=()=>({manager:0,meshes:[mesh]});
  context.readSelectedNativeCenter=()=>[0,0,0];
  context.applyNativeSelectionTransform=(_area,_manager,request)=>{calls.push(request.kind);actual=modelTransformMatrix(actual,[0,0,0],request);};
  context.native={manager:()=>0,markDirty:()=>{}};context.Memory={alloc:()=>({writeU8:()=>0})};
  const request={model_id:1,kind:'scale',factor:0.1,backup_path:'preserved.mks',expected_fingerprint:JSON.stringify(context.readModelTransforms().models)};
  const result=context.transformModel(request);
  assert.deepEqual(calls,['scale','move'],'Scale once, then correct only the verified native-pivot translation');
  assert(modelMatricesMatch(modelTransformMatrix(initial,initial.slice(12,15),request),actual));
  assert.deepEqual(Array.from(result.pivot_correction_mm),[9,18,27]);
  actual=initial.slice();calls=[];
  context.applyNativeSelectionTransform=()=>{calls.push('unexpected');actual[0]=1.777;};
  assert.throws(()=>context.transformModel(request),/differs.*Outcome requires inspection/);
  assert.deepEqual(calls,['unexpected'],'Unknown native changes must fail without a corrective mutation');
}

await main();
