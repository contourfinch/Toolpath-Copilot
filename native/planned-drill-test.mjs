import assert from 'node:assert/strict';
import {plannedDrillSchema,preparePlannedDrill} from './planned-drill.mjs';
import {validateCamPlan} from './validate-cam-plan.mjs';

function main(){
  const tool={id:'catalog',toolType:5,toolName:'0.7 drill',diameter:0.7,tipDiameter:0.7,fluteLength:10,
    materialPropertyId:'hardwood',feedrate:300,angle:0};
  const spec={name:'0.6696875 drill - procurement required',diameter_mm:0.6696875,
    fluteLength:6,shoulderLength:6,stickoutLength:25,handleDiameter:3.175,pointAngle:118,toolNumber:4};
  const request={kind:'drill',tool_id:'catalog',tool_property_id:'hardwood',
    parameters:{startDepth:20,endDepth:22.106},planned_drill:spec};
  const before=JSON.stringify({tool,request});
  const planned=preparePlannedDrill(request,tool);
  assert.equal(planned.diameter,0.6696875);
  assert.equal(planned.tipDiameter,planned.diameter,'Full tip-size follows the declared diameter');
  const larger=preparePlannedDrill({...request,planned_drill:{...spec,diameter_mm:1.190625}},tool);
  assert.equal(larger.tipDiameter,1.190625);
  assert.equal(preparePlannedDrill(request,{...tool,tipDiameter:0}).tipDiameter,0,'Zero tips stay zero');
  assert.equal(planned.materialPropertyId,'hardwood');
  assert.equal(planned.angle,118);
  assert.equal(planned.fluteLength,6);
  assert.match(planned.id,/^planned-/);
  assert.match(planned.toolName,/^PLANNED - /);
  assert.equal(JSON.stringify({tool,request}),before,'Catalog prototype and request stay unchanged');
  const legacy={...request,kind:'drill3d',planned_drill:{...spec}};
  delete legacy.planned_drill.diameter_mm;
  assert.equal(preparePlannedDrill(legacy,tool).diameter,0.7,'Existing through drill requests preserve catalog diameter');
  testRejections(request,tool,spec);
  const path={id:'blind',type:2,emPathState:1,depth:request.parameters,tools:[planned],
    gcodemeshuuidmap:{0:['mesh']},generated_geometry:{generated_geometry_present:true}};
  const result=validateCamPlan([path],{recommended_sequence:['blind'],expected_feature_ids:['bore'],
    feature_coverage:[{feature_id:'bore',status:'unresolved',operation_ids:['blind'],reason:'Procure and verify specified cutter'}]});
  assert(result.warnings.some(w=>w.code==='PROCUREMENT_REQUIRED'));
  assert.equal(result.task_complete,false,'Calculated hypothetical tooling does not resolve procurement');
  console.log('Planned drills: vector/through compatibility, exact declared diameter, reach, immutable prototype and procurement warnings passed');
}

function testRejections(request,tool,spec){
  for(const overrides of [{kind:'pocket'},{profile:'pin_drilling'},{tool_from_path_id:'old'},
      {tool_id:undefined},{parameters:{startDepth:0,endDepth:8}},
      {settings:{offset:6}},{parameters:{startDepth:20,endDepth:20}}]){
    assert.throws(()=>preparePlannedDrill({...request,...overrides},tool));
  }
  assert.throws(()=>preparePlannedDrill(request,{...tool,toolType:1}));
  assert.throws(()=>preparePlannedDrill(request,{...tool,diameter:0}));
  for(const bad of [{shoulderLength:5},{stickoutLength:5},{diameter_mm:-1},{diameter_mm:NaN},
      {pointAngle:180},{extra:'unknown'}]){
    const planned_drill={...spec,...bad};
    if(['shoulderLength','stickoutLength'].some(k=>k in bad)){
      assert.throws(()=>preparePlannedDrill({...request,planned_drill},tool));
    }else assert.equal(plannedDrillSchema.safeParse(planned_drill).success,false);
  }
}

main();
