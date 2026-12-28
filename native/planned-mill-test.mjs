import assert from 'node:assert/strict';
import {preparePlannedMill} from './planned-mill.mjs';

const tool={toolType:0,diameter:1,materialPropertyId:'hardwood',feedrate:300};
const planned_mill={cutter_type:'ball_nose',name:'0.79375 ball - procurement required',diameter_mm:0.79375,
  fluteLength:15,shoulderLength:15,stickoutLength:34,handleDiameter:3.175,toolNumber:4};
const request={kind:'contour',tool_id:'catalog',parameters:{startDepth:20,endDepth:20.2},planned_mill};
const before=JSON.stringify({tool,request});
const result=preparePlannedMill(request,tool);
assert.equal(result.cornerRadius,0.396875);
assert.equal(result.tipDiameter,0);
assert.equal(result.materialPropertyId,'hardwood');
assert.match(result.toolName,/^PLANNED - /);
assert.match(result.id,/^planned-/);
assert.equal(JSON.stringify({tool,request}),before);
for(const patch of [{kind:'drill'},{planned_drill:{}},{tool_from_path_id:'old'},
  {profile:'pin_drilling'},{tool_id:undefined},{parameters:{startDepth:0,endDepth:16}},
  {parameters:{startDepth:20,endDepth:20}},
  ...[{shoulderLength:14},{stickoutLength:14},{handleDiameter:0.5},{diameter_mm:NaN},
    {extra:true}].map(p=>({planned_mill:{...planned_mill,...p}}))]){
  assert.throws(()=>preparePlannedMill({...request,...patch},tool));
}
assert.throws(()=>preparePlannedMill(request,{...tool,toolType:1}));
const flat=preparePlannedMill({...request,kind:'pocket',planned_mill:{...planned_mill,cutter_type:'flat_end',diameter_mm:0.5}}, {...tool,toolType:1});
assert.equal(flat.tipDiameter,0.5);assert.equal(flat.cornerRadius,0);
for(const kind of ['relief3d','pocket3d','surface_finish']){
  const proposed=preparePlannedMill({...request,kind},tool);
  assert.equal(proposed.diameter,planned_mill.diameter_mm);
  assert.equal(proposed.toolType,0);
}
assert.throws(()=>preparePlannedMill({...request,kind:'surface_finish',planned_mill:{...planned_mill,cutter_type:'flat_end'}},{...tool,toolType:1}),/ball-nose/);
assert.throws(()=>preparePlannedMill({...request,kind:'rotary_relief'},tool));
console.log('Planned mills: exact ball/flat geometry, immutable prototype, family and reach guards passed');
