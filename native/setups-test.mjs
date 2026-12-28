import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {validateSetupPlan} from './setup-plan.mjs';

const context=vm.createContext({});
vm.runInContext(await readFile('native/setups.js','utf8'),context);
const plain=value=>JSON.parse(JSON.stringify(value));
const bottomProject={machining_mode:'three_axis',stock_shape:'rectangular',scheme_code:0,origin_mode:2};
for(const scheme_code of [0,30])assert.doesNotThrow(()=>context.assertBottomSetupProject({...bottomProject,scheme_code}));
for(const changed of [{scheme_code:20},{scheme_code:40},{machining_mode:'rotary'},{stock_shape:'cylindrical'},{origin_mode:0}])
  assert.throws(()=>context.assertBottomSetupProject({...bottomProject,...changed}),/Bottom setup requires/);
const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,-10.5,1];
const object={world_matrix_column_major:matrix,faces:[{world_bounds_mm:{min:[4,-3,-10.5],max:[20,13,-2.5]}}]};
const bottom=context.modelInSetupFrame(object,1);
assert.deepEqual(plain(bottom.world_matrix_column_major),[-1,0,0,0,0,1,0,0,0,0,-1,0,0,0,10.5,1]);
assert.deepEqual(plain(bottom.faces[0].world_bounds_mm),{min:[-20,-3,2.5],max:[-4,13,10.5]});
assert.deepEqual(plain(context.modelInSetupFrame(bottom,1).world_matrix_column_major),matrix);
assert.deepEqual(plain(context.modelInSetupFrame(object,0).faces),plain({...object,faces:object.faces.map(f=>({...f,native_world_bounds_mm:f.world_bounds_mm}))}.faces));
assert.equal(context.setupFrameMatrix(2),null);
assert.deepEqual(object.world_matrix_column_major,matrix);
const path=id=>({id,type:1,emPathState:1,depth:{startDepth:0,endDepth:3},tools:[{id:'mill',toolNumber:1,fluteLength:12}],gcodemeshuuidmap:{0:['mesh']},generated_geometry:{generated_geometry_present:true}});
const setups=[{side:'top',active:true,paths:[path('a')],operation_ids:['a']},{side:'bottom',active:false,paths:[path('b')],operation_ids:['b']}];
assert.equal(validateSetupPlan(setups,{recommended_sequence:['a']}).configuration_valid,false);
assert.throws(()=>validateSetupPlan(setups,{recommended_sequence:['a'],setup_sequence:['top']}),/omits/);
assert.throws(()=>validateSetupPlan(setups,{recommended_sequence:['a','b'],setup_sequence:['top','top']}),/distinct/);
const result=validateSetupPlan(setups,{recommended_sequence:['a','b'],setup_sequence:['top','bottom']});
assert.equal(result.configuration_valid,true);assert.deepEqual(result.actual_sequence,['a','b']);
assert.equal(validateSetupPlan(setups,{recommended_sequence:['a','b'],setup_sequence:['bottom','top']}).configuration_valid,false);
assert.equal(validateSetupPlan([setups[0]],{recommended_sequence:['a']}).configuration_valid,true);
const buttons={btnTop:{hidden:false},btnBottom:{hidden:true}},events=[];
let coordinateKeys=[0,1];
Object.assign(context,{readStatus:()=>({controller:'control'}),ptr:v=>v,widgets:{},
  readCoordinateEntries:()=>coordinateKeys.map(key=>({key})),
  findNamedQtObjects:(_root,name)=>[buttons[name]],
  exported:name=>name.includes('setVisible')?((button,visible)=>{assert([0,1].includes(visible));button.hidden=!visible;events.push(visible);}):button=>button.hidden});
const selector=plain(context.refreshSetupSelector());
assert.deepEqual(selector,[{side:'top',enabled:true,button_hidden:false},{side:'bottom',enabled:true,button_hidden:false}]);
coordinateKeys=[0];context.refreshSetupSelector();assert.equal(buttons.btnBottom.hidden,true);
assert.equal(buttons.btnTop.hidden,false);
assert.deepEqual(events,[1,1,1,0]);
context.findNamedQtObjects=()=>[];
assert.throws(()=>context.refreshSetupSelector(),/Expected one/);
console.log('Setups: rigid frame/bounds transform, unchanged source and complete ordered validation passed');
Object.assign(context,{readStatus:()=>({project:{stock_mm:{}}}),native:{manager:()=>0,coordinate:()=>0},readCoordinateEntries:()=>[]});
assert.equal(context.readSetups(null).setups.length,0,'Frida encodes omitted RPC arguments as null');
