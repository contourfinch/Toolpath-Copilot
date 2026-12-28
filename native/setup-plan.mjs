import {validateCamPlan} from './validate-cam-plan.mjs';

export function validateSetupPlan(setups, request) {
  if (!request.setup_sequence) {
    const result = validateCamPlan(setupValidationPaths(setups.find(s => s.active)),request);
    result.validation_scope = 'active_setup';
    if (setups.some(s => !s.active && s.operation_ids.length)) {
      result.configuration_valid = false; result.task_complete = false; result.status = 'issues_found';
      result.errors.push({code:'SETUP_SCOPE_REQUIRED',message:'Other setups contain operations; provide setup_sequence to validate the complete project'});
    }
    return result;
  }
  const sequence = request.setup_sequence;
  if (new Set(sequence).size !== sequence.length || sequence.some(side => !setups.some(s => s.side === side))) throw new Error('Choose distinct enabled machining sides in intended physical order');
  if (setups.some(s => s.operation_ids.length && !sequence.includes(s.side))) throw new Error('setup_sequence omits a side containing operations');
  const ordered = sequence.map(side => setups.find(s => s.side === side));
  return {...validateCamPlan(ordered.flatMap(setupValidationPaths),request),validation_scope:'ordered_setups',
    setup_sequence:ordered.map(s => ({side:s.side,operation_ids:s.operation_ids})),
    physical_flip_review:ordered.every(s=>s.side.startsWith('rotary'))?'not_applicable_rotary_indexing':'not_performed'};
}

function setupValidationPaths(setup){
  if(!setup)return [];
  if(!setup.side.startsWith('rotary'))return setup.paths;
  return setup.paths.map(path=>rotaryValidationPath(path,setup.stock_radius_mm));
}

function rotaryValidationPath(path,radius){
  if(path.type!==11)return {...path,depth_reference:'rotary_axis'};
  const raw=path.depth,start=raw?.startDepth,end=raw?.endDepth;
  const shifted=Number.isFinite(radius)&&radius>0&&Number.isFinite(start)&&Number.isFinite(end)&&
    start<0&&start>=-radius&&end<=0&&end>start;
  return {...path,depth_reference:'stock_radial',stock_radius_mm:radius,
    ...(shifted?{depth:{...raw,startDepth:start+radius,endDepth:end+radius},native_depth:raw,
      depth_conversion:'native_axis_shifted_to_stock_radial'}:{})};
}
