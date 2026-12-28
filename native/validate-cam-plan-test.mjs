import assert from 'node:assert/strict';
import {validateCamPlan} from './validate-cam-plan.mjs';

function main(){
  const operation=id=>({id,type:7,emPathState:1,depth:{startDepth:0,endDepth:8},tools:[{id:'real',fluteLength:20,toolNumber:1}],gcodemeshuuidmap:{0:[id+'-mesh']},generated_geometry:{generated_geometry_present:true}});
  const rough=operation('rough'),finish=operation('finish'),paths=[rough,finish];
  const plan={recommended_sequence:['rough','finish'],rejected_ids:['old'],dependencies:[{operation_id:'finish',roughing_operation_ids:['rough']}]};
  const snapshot=JSON.stringify(paths);
  const review={requires_review:true,actual_max_depth_mm:32.33,effective_end_depth_mm:20,issues:['Exceeds depth']};
  const deep=validateCamPlan([{...rough,motion_review:review},finish],plan);
  assert(!deep.configuration_valid&&deep.errors.some(e=>e.code==='GENERATED_MOTION_REVIEW'));
  for(const status of ['short','at_bottom','unverified','exceeds_request','through']){
    const candidate={...rough,generated_geometry:{...rough.generated_geometry,breakthrough:{status}}};
    const checked=validateCamPlan([candidate,finish],plan);
    assert.equal(checked.configuration_valid,status==='through');
    if(status!=='through')assert(checked.errors.some(e=>e.code==='BREAKTHROUGH_DEPTH'&&e.operation_id==='rough'));
  }
  const collision=validateCamPlan([rough,{...finish,tools:[{...finish.tools[0],diameter:3.175}]}],plan);
  assert(collision.errors.some(e=>e.code==='TOOL_NUMBER_COLLISION'));
  assert(validateCamPlan([{...rough,tools:[{...rough.tools[0],toolNumber:0}]},finish],plan).errors.some(e=>e.code==='INVALID_TOOL_NUMBER'));
  assert.equal(validateCamPlan(paths,plan).status,'configuration_checks_passed');
  const contour={...rough,type:8,depth:{startDepth:0,endDepth:28.5},endOffset:-20.5};
  assert.equal(validateCamPlan([contour,finish],plan).configuration_valid,true,'Model contour reach uses its effective offset depth');
  assert.equal(validateCamPlan([{...contour,endOffset:0},finish],plan).configuration_valid,false);
  const codes=result=>new Set(result.errors.map(e=>e.code));
  assert(codes(validateCamPlan(paths.toReversed(),plan)).has('ROUGHING_AFTER_FINISH'));
  assert(codes(validateCamPlan([...paths,operation('old')],plan)).has('REJECTED_OPERATION_PRESENT'));
  assert(codes(validateCamPlan(paths,{...plan,recommended_sequence:['rough']})).has('UNPLANNED_OPERATION_PRESENT'));
  assert(codes(validateCamPlan([rough],plan)).has('PLANNED_OPERATION_MISSING'));
  assert(codes(validateCamPlan([{...rough,emPathState:0},finish],plan)).has('UNCALCULATED_OPERATION'));
  assert(codes(validateCamPlan([{...rough,gcodemeshuuidmap:{}},finish],plan)).has('OUTPUT_REFERENCES_MISSING'));
  assert(codes(validateCamPlan([{...rough,generated_geometry:{generated_geometry_present:false,missing_generated_ids:['gone']}},finish],plan)).has('OUTPUT_GEOMETRY_MISSING'));
  const short={...rough,tools:[{fluteLength:3}]};
  assert(codes(validateCamPlan([short,finish],plan)).has('TOOL_REACH_INSUFFICIENT'));
  const unknown={...rough,tools:[{fluteLength:0,toolNumber:1}]};
  assert(validateCamPlan([unknown,finish],plan).warnings.some(w=>w.code==='TOOL_REACH_UNKNOWN'));
  const drill={...rough,type:10,depth:{startDepth:9,endDepth:21},offset:2.1,tools:[{fluteLength:14}]};
  assert(codes(validateCamPlan([drill,finish],plan)).has('TOOL_REACH_INSUFFICIENT'));
  assert.equal(JSON.stringify(paths),snapshot);
  assert.equal(validateCamPlan(paths,plan).geometry_review,'not_performed');
  assert.equal(validateCamPlan(paths,plan).task_complete,null);
  const covered={...plan,expected_feature_ids:['dome','bowl'],feature_coverage:[{feature_id:'dome',status:'covered',operation_ids:['finish']}]};
  const subset=validateCamPlan(paths,covered);
  assert.equal(subset.configuration_valid,true);
  assert.equal(subset.task_complete,false);
  assert(codes(subset).has('FEATURE_COVERAGE_MISSING'));
  covered.feature_coverage.push({feature_id:'bowl',status:'covered',operation_ids:['rough']});
  assert.equal(validateCamPlan(paths,covered).task_complete,true);
  covered.feature_coverage[1].operation_ids=['deleted'];
  assert(codes(validateCamPlan(paths,covered)).has('FEATURE_OPERATION_MISSING'));
  covered.feature_coverage[1].status='deferred';
  assert(codes(validateCamPlan(paths,covered)).has('FEATURE_UNRESOLVED'));
  testIndexedDepthIntervals(operation);
  console.log('CAM plan validation: membership/order/rejected IDs, dependencies, output references, reach/unknowns and read-only behavior passed');
}

function testIndexedDepthIntervals(operation){
  const base={...operation('hole'),type:10,depth_reference:'rotary_axis',depth:{startDepth:-10,endDepth:-5},offset:0,
    tools:[{id:'drill',toolNumber:2,fluteLength:12,toolName:'ASSUMED POINT 118 degree drill'}]};
  const plan={recommended_sequence:['hole'],expected_feature_ids:['bore'],feature_coverage:[{feature_id:'bore',status:'covered',operation_ids:['hole']}]};
  const validate=path=>validateCamPlan([path],plan),codes=path=>new Set(validate(path).errors.map(error=>error.code));
  const blind=validate(base);
  assert.equal(blind.configuration_valid,true,'Signed axis depths can both be negative');
  assert.equal(blind.task_complete,true);
  assert(blind.warnings.some(warning=>warning.code==='DRILL_POINT_ASSUMED'));
  const partial={...base,depth:{startDepth:-10,endDepth:10},offset:-10.2};
  assert.equal(validate(partial).configuration_valid,true,'Clipped through pass uses effective engagement, not whole cylinder depth');
  assert(codes({...partial,offset:-20}).has('INVALID_EFFECTIVE_DEPTH_INTERVAL'));
  assert(codes({...partial,offset:NaN}).has('INVALID_DRILL_OFFSET'));
  assert(codes({...base,depth:{startDepth:-10,endDepth:4}}).has('TOOL_REACH_INSUFFICIENT'));
  assert(codes({...base,depth:{startDepth:0,endDepth:0}}).has('INVALID_DEPTH_INTERVAL'));
  assert(codes({...base,depth:{startDepth:NaN,endDepth:-5}}).has('INVALID_DEPTH_INTERVAL'));
  const pocket={...base,type:7,depth:{startDepth:-10,endDepth:10},axial_allowance:[10.2]};
  assert.equal(validate(pocket).configuration_valid,true,'Positive floor allowance clips axis-referenced pocket depth');
  assert(codes({...pocket,axial_allowance:[20]}).has('INVALID_EFFECTIVE_DEPTH_INTERVAL'));
  assert(codes({...pocket,axial_allowance:[NaN]}).has('INVALID_AXIAL_ALLOWANCE'));
  assert(codes({...pocket,axial_allowance:[]}).has('INVALID_AXIAL_ALLOWANCE'));
  assert(codes({...pocket,axial_allowance:[10.2,0]}).has('TOOL_REACH_INSUFFICIENT'),'Worst floor allowance sets multi-face reach');
  assert(codes({...base,depth_reference:undefined}).has('INVALID_DEPTH_INTERVAL'),'Ordinary negative start remains rejected');
  assert(codes({...partial,depth_reference:undefined,depth:{startDepth:0,endDepth:10}}).has('INVALID_DRILL_OFFSET'),'Ordinary negative drill offset remains rejected');
  assert(codes({...base,type:11,depth_reference:'stock_radial'}).has('INVALID_DEPTH_INTERVAL'),'Continuous carving retains stock-radial nonnegative depths');
}

main();
