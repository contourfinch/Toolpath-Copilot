import assert from 'node:assert/strict';
import {validateSetupPlan} from './setup-plan.mjs';

main();

function main(){
  const path={id:'hole',type:10,emPathState:1,depth:{startDepth:-10,endDepth:-5},offset:0,
    tools:[{id:'drill',toolNumber:1,fluteLength:12}],gcodemeshuuidmap:{0:['hole-output']},generated_geometry:{generated_geometry_present:true}};
  const plan={recommended_sequence:['hole'],expected_feature_ids:['bore'],feature_coverage:[{feature_id:'bore',status:'covered',operation_ids:['hole']}]};
  const setup={side:'rotary_270',active:true,operation_ids:['hole'],paths:[path]},before=JSON.stringify(setup);
  assert.equal(validateSetupPlan([setup],plan).task_complete,true,'Active indexed setup supplies its signed axis depth reference');
  const ordered=validateSetupPlan([setup],{...plan,setup_sequence:['rotary_270']});
  assert.equal(ordered.configuration_valid,true);assert.equal(ordered.task_complete,true);
  assert.equal(ordered.physical_flip_review,'not_applicable_rotary_indexing');
  assert.equal(JSON.stringify(setup),before,'Frame annotations do not mutate native path snapshots');
  assert.equal(validateSetupPlan([{...setup,side:'top'}],plan).configuration_valid,false,'Ordinary setups retain stock-relative depth checks');
  assert.equal(validateSetupPlan([{...setup,paths:[{...path,type:11}]}],plan).configuration_valid,false,'Continuous rotary carving does not receive indexed signed-depth relaxation');
  const rough={...path,type:11,depth:{startDepth:-18,endDepth:-10},tools:[{id:'ball',toolType:0,toolNumber:1,fluteLength:32}]};
  const reloaded={...setup,side:'rotary',stock_radius_mm:18,paths:[rough]},snapshot=JSON.stringify(reloaded);
  const normalized=validateSetupPlan([reloaded],plan);
  assert.equal(normalized.configuration_valid,true,'Recognized reloaded axis-shifted depths map back to radial0..8');
  assert(normalized.warnings.some(w=>w.code==='NATIVE_RADIAL_DEPTH_NORMALIZED'));
  assert.equal(JSON.stringify(reloaded),snapshot,'Depth conversion is read-only and preserves raw records');
  for(const depth of [{startDepth:-20,endDepth:-10},{startDepth:-18,endDepth:2},{startDepth:0,endDepth:19}])
    assert.equal(validateSetupPlan([{...reloaded,paths:[{...rough,depth}]}],plan).configuration_valid,false,'Malformed, ambiguous and beyond-radius depths remain invalid');
  assert.equal(validateSetupPlan([{...reloaded,stock_radius_mm:null}],plan).configuration_valid,false,'Unknown radius cannot legitimize negative radial depths');
  console.log('Setup validation: signed indexed annotation, unchanged source, radial/ordinary guards and indexing-not-flipping metadata passed');
}
