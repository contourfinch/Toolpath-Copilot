import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import vm from 'node:vm';
import {stockRegressions,screenTravel,trialSession,trialSchema} from './travel-review.mjs';
import {trialComparisonSchema} from './stock-clusters.mjs';

const tool={id:'flat',toolType:1,diameter:3,stepDown:.5,stepOverMM:1,feedrate:300};
const milling=(id,outline)=>({id,type:6,tools:[tool],depth:{endDepth:10},selectedmeshes:['model',outline],bounding:2,finishing:[false]});
const paths=[milling('p','same'),milling('q','same'),milling('r','other')];
const state={setups:[{paths,side:'top',active:true}]};
const motion={totals:{complete:true},operations:paths.map(({id},i)=>({id,motion_metrics:{displayed_path_length_mm:[10,80,10][i],percent_of_total:[10,80,10][i]}}))};
const objects=[{id:'same',bounds_mm:{min:[0,0],max:[10,10]}},{id:'other',bounds_mm:{min:[5,5],max:[15,15]}}];
const lookup=()=>({diameter_mm:3,material_profiles:[{id:'base',material:'wood',stepDown:1,stepOverMM:2}]});
const review=screenTravel(state,motion,objects,'Wood',lookup);
assert.equal(review.compare_first,'q');
assert.equal(review.operations[0].requested_layers,20);
assert.equal(review.operations[0].profile_comparison.stepDown.ratio,.5);
assert.equal(review.operations[0].overlap_with_prior_roughing[0].shared_outline,true);
assert.equal(review.operations[2].overlap_with_prior_roughing[0].xy_box_coverage_pct,25);
assert.equal(screenTravel(state,motion,objects,'softwood',lookup).operations[0].profile_id,null);
assert.equal(screenTravel(state,{...motion,totals:{complete:false}},objects,'wood',lookup).compare_first,null);
assert(!trialSchema.safeParse({id:'a',stepDown:-1,material:'wood',backup_path:'a',rejected_path:'b'}).success);
assert(!trialComparisonSchema.safeParse({baseline_path:'a',candidate_path:'b'}).success);
await assert.rejects(trialSession().revert({},{backup_path:'unknown'}),/matching/);
const score={scoped_iou:.8,release:{status:'released_on_grid',tab_checks:[{root_to_tip:true}]}};
const pair={baseline:score,candidate:score,new_loss_deep_mm3:0,new_blocked_intervals:[]};
assert.deepEqual(stockRegressions(pair),[]);
assert.deepEqual(stockRegressions({...pair,new_loss_deep_mm3:.001,candidate:{scoped_iou:.9,release:{status:'unplanned_connection'}}}),
  ['new_deep_loss','lost_release','lost_tab']);
const context=vm.createContext({});
vm.runInContext(readFileSync('native/path-geometry.js','utf8'),context);
for(const sign of [-1,1]){
 const m=context.measureDisplayedSegments([0,0,sign*6,0,0,sign*2,0,0,sign*6,3,4,sign*6],undefined,false,{sign,top:4});
 assert.equal(m.displayed_path_length_mm,9);
 assert.equal(m.above_stock_mm,7);
}
execFileSync(process.env.MAKERA_PYTHON??resolve(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python'),['tests/stock-trials-test.py'],{stdio:'inherit',windowsHide:true});
console.log('Travel screening, overlap, material, stock deltas and motion tests passed');
