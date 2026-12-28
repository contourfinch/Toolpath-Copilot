import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {modelTransformMatrix,modelMatricesMatch} from './model-transform-math.mjs';

const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],clone=value=>JSON.parse(JSON.stringify(value));
function shape(id,x,y){return {id,world_matrix_column_major:identity.slice(),bounds_mm:{min:[x,y,1],max:[x+3,y+2,1]},size_mm:[3,2,0]};}
const layer=(id,objects)=>({id,group_ids:[`group-${id}`],object_count:objects.length,objects});
const initial={coordinate:'active',side:'top',stock_mm:{length:100,width:80,height:2},models:[{id:'unchanged-model'}],other_setups:[{key:1,objects:[shape('opposite',-4,-3)]}],
  layers:[layer(1,[shape('a',1,2),shape('b',6,8)]),layer(2,[shape('c',10,14)]),layer(3,[shape('untouched',20,25)]),layer(0,[])]};
let state=clone(initial),preview=false,mode='three_axis',paths=[],moves=0,dirty=false;
const request={layer_ids:[1,2],delta_mm:[-7,4],backup_path:'preserved.mks'};
const context=vm.createContext({modelTransformMatrix,modelMatricesMatch,rpc:{exports:{}},onMainThread:run=>run(),
  readSimulationState:()=>({active:preview}),setupMachiningMode:()=>mode,readSetups:()=>({active_side:state.side,setups:[{paths:[]},{paths}]}),
  checkPathMutationBackup:()=>({designArea:'area'}),ptr:value=>value,Memory:{alloc:()=>({writeU8(){}})},native:{manager:()=>0,markDirty:()=>{dirty=true;}}});
vm.runInContext(await readFile('native/layer-transforms.js','utf8'),context);
context.readLayerPositionState=()=>clone(state);
context.readLayerMirrorControls=()=>({});
const nativeMirror=context.applyNativeLayerMirror;
context.selectTransformLayers=(_area,ids)=>{assert.deepEqual(Array.from(ids),[1,2]);return 'manager';};
function applyMockTransform(move){
  moves++;
  if(move.kind==='move')move={...move,delta_mm:move.delta_mm.slice(0,2)};

  for(const current of state.layers.filter(l=>request.layer_ids.includes(l.id)))for(const object of current.objects){
    object.world_matrix_column_major=Array.from(context.layerTransformMatrix(object.world_matrix_column_major,move));
    const old=clone(object.bounds_mm);
    for(const key of ['min','max'])object.bounds_mm[key]=old[key].map((v,k)=>move.kind==='move'?v+(move.delta_mm[k]??0):k===(move.axis==='x'?0:1)?-old[key==='min'?'max':'min'][k]:v);
  }
}
context.applyNativeSelectionTransform=(_area,_manager,move)=>applyMockTransform(state.side==='bottom'?{...move,delta_mm:[-move.delta_mm[0],move.delta_mm[1],0]}:move);
context.applyNativeLayerMirror=axis=>applyMockTransform({kind:'mirror',axis});
for(const bad of [{...request,layer_ids:[]},{...request,layer_ids:[1,1]},{...request,layer_ids:[99]},{...request,layer_ids:[0]},
  {...request,delta_mm:[NaN,0]},{...request,delta_mm:[0,Infinity]},{...request,delta_mm:[1,2,3]}])assert.throws(()=>context.preflightLayerMove(bad));
preview=true;assert.throws(()=>context.preflightLayerMove(request),/Exit Preview/);preview=false;
paths=[{id:'bottom-cam'}];assert.throws(()=>context.preflightLayerMove(request),/no CAM/);paths=[];
mode='rotary';assert.throws(()=>context.preflightLayerMove(request),/3-axis/);mode='three_axis';
state.side='bottom';assert.ok(context.preflightLayerMove(request));state.side='top';
assert.throws(()=>context.moveLayers({...request,expected_fingerprint:'stale'}),/changed after preflight/);assert.equal(moves,0);
const before=clone(state),planned=context.preflightLayerMove(request);
const result=context.moveLayers({...request,expected_fingerprint:planned.fingerprint});
assert.equal(moves,1);assert.equal(dirty,true);assert.equal(result.registration_preserved,true);
assert.deepEqual(state.layers[2],before.layers[2]);assert.deepEqual(state.other_setups,before.other_setups);
for(const layer of before.layers.filter(l=>request.layer_ids.includes(l.id)))for(const old of layer.objects){
  const moved=state.layers.find(l=>l.id===layer.id).objects.find(o=>o.id===old.id);
  assert.deepEqual(moved.bounds_mm.min,[old.bounds_mm.min[0]-7,old.bounds_mm.min[1]+4,1]);assert.deepEqual(moved.size_mm,old.size_mm);
}
for(const mutate of [s=>{s.layers[2].objects[0].bounds_mm.min[0]++;},s=>{s.other_setups[0].objects[0].bounds_mm.min[0]++;},
  s=>{s.models[0].id='changed';},s=>{s.layers[0].objects[0].size_mm[0]++;},s=>{s.layers[0].objects[0].world_matrix_column_major[0]=2;},
  s=>{s.layers[0].objects[0].bounds_mm.min[0]++;}]){
  const bad=clone(state);mutate(bad);assert.throws(()=>context.verifyLayerTransform(before,bad,{...request,kind:'move'}));
}
state=clone(initial);state.side='bottom';
const bottomPlan=context.preflightLayerMove(request);
assert.equal(context.moveLayers({...request,expected_fingerprint:bottomPlan.fingerprint}).ok,true);
assert.deepEqual(state.layers[0].objects[0].bounds_mm.min,[-6,6,1]);
console.log('2D layer moves: common translation, shape/registration checks, untouched layers/models/other setups, stale state and pre-CAM guards passed');

for(const side of ['top','bottom'])for(const axis of ['x','y']){
  state=clone(initial);state.side=side;
  const mirror={layer_ids:[1,2],kind:'mirror',axis,backup_path:'mirror-backup.mks'};
  for(const invalid of ['z','',null])assert.throws(()=>context.preflightLayerTransform({...mirror,axis:invalid}),/world coordinate/);
  preview=true;assert.throws(()=>context.preflightLayerTransform(mirror),/Exit Preview/);preview=false;
  paths=[{id:'other-side-cam'}];assert.throws(()=>context.preflightLayerTransform(mirror),/no CAM/);paths=[];
  const original=clone(state),planned=context.preflightLayerTransform(mirror);
  assert.throws(()=>context.transformLayers({...mirror,expected_fingerprint:'stale'}),/changed after preflight/);
  const result=context.transformLayers({...mirror,expected_fingerprint:planned.fingerprint});
  assert.equal(result.reflection_applied,true);assert.equal(result.axis,axis);
  assert.deepEqual(state.layers[2],original.layers[2]);assert.deepEqual(state.other_setups,original.other_setups);
  const point=state.layers[0].objects[0].bounds_mm;
  assert.deepEqual(point,axis==='x'?{min:[-4,2,1],max:[-1,4,1]}:{min:[1,-4,1],max:[4,-2,1]});
  const twice=context.preflightLayerTransform(mirror);
  context.transformLayers({...mirror,expected_fingerprint:twice.fingerprint});
  assert.deepEqual(state,original,'Two identical reflections restore all geometry');
  const corrupt=clone(state);corrupt.layers[0].objects[0].world_matrix_column_major[0]=0;
  assert.throws(()=>context.verifyLayerTransform(original,corrupt,mirror));
}
const buttons={checkBox_copy:true,radioButton_horizontal:true,radioButton_vertical:false,radioButton_image:true,radioButton_rough:false};
const originalButtons=clone(buttons),controls=Object.keys(buttons).map(name=>({name,object:name}));
context.readLayerMirrorControls=()=>({dialog:'mirror-dialog',controls});context.widgets={};
context.exported=name=>name.startsWith('?isChecked')?object=>buttons[object]:(object,value)=>{
  assert([0,1].includes(value));
  if(value&&object.startsWith('radioButton_')){
    const group=/horizontal|vertical/.test(object)?['radioButton_horizontal','radioButton_vertical']:['radioButton_image','radioButton_rough'];
    for(const peer of group)buttons[peer]=false;
  }
  buttons[object]=!!value;
};
for(const fail of [false,true]){
  context.invokeLifecycleSlot=(dialog,name)=>{
    assert.equal(dialog,'mirror-dialog');assert.equal(name,'on_btnMirrorOK_clicked');
    assert.equal(buttons.checkBox_copy,false);assert.equal(buttons.radioButton_rough,true);assert.equal(buttons.radioButton_vertical,true);
    if(fail)throw Error('Native slot failed');
  };
  if(fail)assert.throws(()=>nativeMirror('y'),/Native slot failed/);else nativeMirror('y');
  assert.deepEqual(buttons,originalButtons,'Native Mirror dialog options restored on success and failure');
}
console.log('Native XY layer reflection: both axes/setups, preserved other geometry, involution, stale state and pre-CAM guards passed');
