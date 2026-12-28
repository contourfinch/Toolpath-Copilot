import {assessTaskCoverage} from './task-coverage.mjs';
import {cutterIdentity,validToolNumber} from './tool-numbers.mjs';

export function validateCamPlan(paths,plan){
  const errors=[],warnings=[];let checksPassed=0;
  const error=(code,message,extra={})=>errors.push({code,message,...extra});
  const warning=(code,message,extra={})=>warnings.push({code,message,...extra});
  const check=(ok,code,message,extra={})=>{if(ok)checksPassed++;else error(code,message,extra);};
  const actual=paths.map(p=>p.id),expected=plan.recommended_sequence;
  check(new Set(expected).size===expected.length,'DUPLICATE_PLANNED_OPERATION','Recommended sequence contains duplicate IDs');
  for(const id of expected)check(actual.includes(id),'PLANNED_OPERATION_MISSING','Planned operation does not exist in Studio',{operation_id:id});
  for(const id of actual)check(expected.includes(id),'UNPLANNED_OPERATION_PRESENT','Studio contains an operation outside the recommended sequence',{operation_id:id});
  check(actual.length===expected.length&&actual.every((id,i)=>id===expected[i]),'ORDER_MISMATCH','Stored Studio order differs from recommended_sequence');
  for(const id of plan.rejected_ids??[])check(!actual.includes(id),'REJECTED_OPERATION_PRESENT','Rejected operation remains in Studio',{operation_id:id});
  for(const dependency of plan.dependencies??[]){
    const target=actual.indexOf(dependency.operation_id);
    check(target>=0,'DEPENDENT_OPERATION_MISSING','Dependency references a missing operation',{operation_id:dependency.operation_id});
    for(const id of dependency.roughing_operation_ids){
      const source=actual.indexOf(id),extra={operation_id:dependency.operation_id,related_operation_id:id};
      check(source>=0,'ROUGHING_OPERATION_MISSING','Declared roughing prerequisite does not exist',extra);
      if(source>=0&&target>=0)check(source<target,'ROUGHING_AFTER_FINISH','Declared roughing must precede its dependent operation',extra);
    }
  }
  const toolOwners=new Map();
  for(const path of paths){
    const extra={operation_id:path.id};
    check(path.emPathState===1,'UNCALCULATED_OPERATION','Operation is uncalculated or invalidated',extra);
    if(path.emPathState===1)check(Object.values(path.gcodemeshuuidmap??{}).some(ids=>Array.isArray(ids)&&ids.some(id=>typeof id==='string'&&id.length>0)),'OUTPUT_REFERENCES_MISSING','Calculated operation has no generated-output references',extra);
    if(path.emPathState===1)check(path.generated_geometry?.generated_geometry_present===true,'OUTPUT_GEOMETRY_MISSING','Calculated operation lacks verified owned nonempty output',{...extra,missing_generated_ids:path.generated_geometry?.missing_generated_ids??[]});
    const screen=path.motion_review;
    if(screen?.requires_review){
      const exceeds=screen.actual_max_depth_mm!=null&&Number.isFinite(screen.effective_end_depth_mm)&&
        screen.actual_max_depth_mm>screen.effective_end_depth_mm+0.001;
      (exceeds?error:warning)('GENERATED_MOTION_REVIEW',screen.issues.join('. '),{...extra,motion_review:screen});
    }
    const breakthrough=path.generated_geometry?.breakthrough;
    if(breakthrough)check(breakthrough.status==='through','BREAKTHROUGH_DEPTH',
      'Generated motion does not establish breakthrough within the requested depth',{...extra,breakthrough});
    const {start,end,offset,engagement,axisReferenced,allowanceValid}=cuttingInterval(path);
    check(Number.isFinite(start)&&Number.isFinite(end)&&(axisReferenced||start>=0)&&end>start,'INVALID_DEPTH_INTERVAL','Operation depth interval is not finite and ordered in its declared frame',extra);
    if(path.depth_reference==='stock_radial'&&Number.isFinite(path.stock_radius_mm))
      check(end<=path.stock_radius_mm,'ROTARY_DEPTH_EXCEEDS_RADIUS','Rotary radial depth exceeds cylindrical stock radius',extra);
    if(path.depth_conversion==='native_axis_shifted_to_stock_radial')warning('NATIVE_RADIAL_DEPTH_NORMALIZED',
      'Read-only interpretation of reloaded native axis-shifted depths; operation record and calculated output unchanged',
      {...extra,native_depth:path.native_depth,stock_radius_mm:path.stock_radius_mm});
    check(Number.isFinite(offset)&&(axisReferenced||offset>=0),'INVALID_DRILL_OFFSET','Drill extra depth must be finite and nonnegative except for indexed axis-referenced clipping',extra);
    if(axisReferenced&&path.type===7)check(allowanceValid,'INVALID_AXIAL_ALLOWANCE','Indexed pocket axial allowances must be a nonempty finite array',extra);
    check(Number.isFinite(engagement)&&engagement>0,'INVALID_EFFECTIVE_DEPTH_INTERVAL','Effective cutting interval after offset and floor allowance must be finite and positive',extra);
    check(Array.isArray(path.tools)&&path.tools.length>0,'TOOL_MISSING','Operation has no tool',extra);
    for(const tool of path.tools??[]){
      const number=tool.toolNumber,key=cutterIdentity(tool);
      check(validToolNumber(number),'INVALID_TOOL_NUMBER','Tool number must be an integer from 1 to 999',extra);
      if(validToolNumber(number)){
        check(!toolOwners.has(number)||toolOwners.get(number)===key,'TOOL_NUMBER_COLLISION','Different cutters share one tool number',{...extra,tool_number:number});
        toolOwners.set(number,key);
      }
      if(tool.id?.startsWith('planned-')||tool.toolName?.startsWith('PLANNED'))warning('PROCUREMENT_REQUIRED','Operation uses hypothetical tooling',extra);
      if(tool.toolName?.startsWith('ASSUMED POINT'))warning('DRILL_POINT_ASSUMED','Simulation drill-point geometry is a declared assumption, not verified physical tooling',extra);
      if(![0,1,2,6,7,8,10,11].includes(path.type))continue;
      const flute=tool.fluteLength;
      if(!Number.isFinite(flute)||flute<=0){warning('TOOL_REACH_UNKNOWN','Usable catalog flute length is unknown',extra);continue;}
      if(!Number.isFinite(end))continue;
      check(flute+1e-5>=engagement,'TOOL_REACH_INSUFFICIENT','Flute length is shorter than the declared cutting interval',{...extra,required_mm:engagement,available_mm:flute});
      if(axisReferenced||start>0){
        if(axisReferenced||flute+1e-5<end+offset)warning('CLEARED_ENTRY_REQUIRED','Tool reach relies on a previously cleared entry; residual stock is not checked',extra);
        if(!(plan.dependencies??[]).some(d=>d.operation_id===path.id&&d.roughing_operation_ids.length))warning('ENTRY_PREREQUISITE_UNDECLARED','Nonzero start depth has no declared clearing prerequisite',extra);
      }
    }
  }
  const configurationValid=errors.length===0;
  const completion=assessTaskCoverage(plan.expected_feature_ids,plan.feature_coverage,actual,plan.blockers??[]);
  errors.push(...completion.errors);
  return {status:errors.length?'issues_found':warnings.length?'configuration_checks_passed_with_warnings':'configuration_checks_passed',configuration_valid:configurationValid,
    task_complete:completion.evaluated?completion.complete&&configurationValid:null,task_completion:completion,
    checks_passed:checksPassed,operations_checked:paths.length,actual_sequence:actual,errors,warnings,geometry_review:'not_performed',
    limitations:['Checks declared prerequisites, not actual roughing coverage.','Owned nonempty output is checked; swept stock removal is not verified.','Reach uses declared cutting intervals; shank/holder clearance and drill-point geometry are not certified.']};
}

function cuttingInterval(path){
  const start=path.depth?.startDepth??0,axisReferenced=path.depth_reference==='rotary_axis';
  const end=path.type===8 ? path.depth?.endDepth+(path.endOffset??0) : path.depth?.endDepth;
  const offset=path.type===10?(path.offset??0):0;
  const allowances=axisReferenced&&path.type===7?(path.axial_allowance??[0]):[0];
  const allowanceValid=Array.isArray(allowances)&&allowances.length>0&&allowances.every(Number.isFinite);
  const allowance=allowanceValid?Math.min(...allowances):NaN;
  return {start,end,offset,engagement:end+offset-allowance-start,axisReferenced,allowanceValid};
}
