// Appended to the pinned bridge; source wall fits are candidates, not topology proof.
function readIndexedHoleCandidates() {
  const status = readStatus(), key = activeSetupKey();
  assertRotaryIndexedProject(status);
  const keys = readCoordinateEntries().map(entry => entry.key);
  if (![0,1,2,3].every(value => keys.includes(value)) || keys.some(value => rotaryIndexedAngle(value) === null))
    throw new Error('Enable the four native cardinal indexed setups before planning holes');
  const objects = readModelObjects().objects, frame = setupFrameMatrix(key, 'rotary');
  const candidates = groupCoaxialCylinderFaces(objects).map(group => {
    const mesh = objects.find(object => object.id === group.mesh_id);
    return indexedHoleCandidate(group, mesh, key, frame);
  });
  return {setup_key:key, angle_deg:rotaryIndexedAngle(key), coordinate_space:'active_indexed_axis_origin', candidates,
    source_geometry_needed:true, note:'Coaxial fitted walls may be split by intersections or curved mouths. Reconcile all wall IDs, termination, point and connectivity against source CAD; these bounds do not prove cleared entry stock.'};
}

function indexedHoleCandidate(group, mesh, key, frame) {
  const transform = inventoryUniformTransform(mesh.world_matrix_column_major);
  const point = value => setupFramePoint(inventoryWorldPoint(mesh, value), frame);
  const origin = point(group.axis_point_source_mm);
  const axisPoint = point(group.axis_point_source_mm.map((value,i) => value + group.axis_source[i]));
  const delta = axisPoint.map((value,i) => value - origin[i]), length = Math.hypot(...delta);
  const axis = length > 0 ? delta.map(value => value / length) : [0,0,0];
  const selected = mesh.faces.filter(face => group.face_ids.includes(face.id));
  const bounds = selected.map(face => boundsInSetupFrame(face.world_bounds_mm, key, 'rotary'));
  const worldBounds = {min:[0,1,2].map(i => Math.min(...bounds.map(bound => bound.min[i]))),
    max:[0,1,2].map(i => Math.max(...bounds.map(bound => bound.max[i])))};
  const vertical = transform.supported && Math.abs(axis[2]) > 0.9999;
  return {...group, wall_face_ids:group.face_ids, axis_indexed:axis, axis_point_indexed_mm:origin,
    diameter_mm:transform.supported ? group.diameter_source_mm * transform.scale : null,
    transform_supported:transform.supported, axis_aligned_with_setup_z:vertical,
    indexed_bounds_mm:worldBounds, entry_z_mm:worldBounds.max[2], selected_min_z_mm:worldBounds.min[2],
    termination:'unknown', through_model:null, source_geometry_needed:true,
    bounds_note:'Selected native tessellation wall bounds; use the highest entry over the entire footprint and verify actual prior stock clearance.'};
}

function planIndexedHole(request) {
  if(readSimulationState().active)throw new Error('Exit Preview before planning an indexed hole import');
  const candidate = selectIndexedHoleCandidate(request.mesh_id, request.wall_face_ids);
  const status=readStatus(),prepared = prepareIndexedHoleRequest(request, candidate, status);
  const length=status.project.stock_mm?.length;
  if(!Number.isFinite(length)||length<=0)throw new Error('Expected verified rotary stock length for the native drawing origin');
  return {...prepared.report, circle:{center:candidate.axis_point_indexed_mm.slice(0,2),radius:candidate.diameter_mm / 2},
    dxf_offset_xy_mm:[length/2,0],drawing_frame:'Native rotary drawing X starts at the left stock end; add length/2 to source-axis X before import',
    native_kind:prepared.request.kind, native_parameters:prepared.request.parameters, mutation_applied:false};
}

function createIndexedHole(request) {
  if (readSimulationState().active) throw new Error('Exit Preview before creating an indexed hole');
  if(request.expected_setup_key!==undefined&&request.expected_setup_key!==activeSetupKey())throw new Error('Indexed setup changed after circle planning; inspect the imported boundary before retrying');
  const before = readStatus(), candidate = selectIndexedHoleCandidate(request.mesh_id, request.wall_face_ids);
  const prepared = prepareIndexedHoleRequest(request, candidate, before);
  if (request.method === 'pocket_mill') prepared.report.boundary = validateIndexedHoleCircle(request.boundary_object_ids, candidate);
  if (!before.refreshMethods.includes('sltUpdatePathList()')) throw new Error('Supported Qt path-list refresh slot is unavailable');
  const selection = makeStringVector(prepared.request.object_ids);
  const result = insertConfiguredPath(prepared.request, prepared.tool, before, selection);
  return {...result, indexed_hole:prepared.report};
}

function validateIndexedHoleCircle(ids, candidate) {
  if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== 'string' || !ids[0])
    throw new Error('Pocket milling requires one privately imported analytic circle boundary');
  const object = readObjects().objects.find(item => item.id === ids[0]);
  if (!object || !(object.flags & 0x22)) throw new Error('Indexed circle boundary must belong to the active coordinate');
  const bounds = boundsInSetupFrame(object.bounds_mm, activeSetupKey(), 'rotary');
  const centre = candidate.axis_point_indexed_mm, radius = candidate.diameter_mm / 2;
  if (!bounds || ![0,1].every(i => Number.isFinite(bounds.min[i]) && Number.isFinite(bounds.max[i]) &&
      Math.abs(bounds.min[i] - (centre[i] - radius)) <= 0.02 && Math.abs(bounds.max[i] - (centre[i] + radius)) <= 0.02))
    throw new Error('Imported circle XY bounds do not match the indexed hole centre and radius');
  return {object_ids:ids.slice(), indexed_bounds_mm:bounds, circle:{center:centre.slice(0,2),radius},
    evidence:'Private host-authored analytic DXF circle; active native bounds verified. Bounds alone do not classify arbitrary imported curves.'};
}

function selectIndexedHoleCandidate(meshId, faceIds) {
  if (typeof meshId !== 'string' || !Array.isArray(faceIds) || !faceIds.length ||
      new Set(faceIds).size !== faceIds.length || !faceIds.every(id => Number.isInteger(id) && id > 0))
    throw new Error('Choose a model mesh and all distinct positive wall_face_ids from one indexed candidate');
  const groups = readIndexedHoleCandidates().candidates.filter(candidate => candidate.mesh_id === meshId && faceIds.some(id => candidate.wall_face_ids.includes(id)));
  if (groups.length !== 1 || groups[0].wall_face_ids.length !== faceIds.length || !faceIds.every(id => groups[0].wall_face_ids.includes(id)))
    throw new Error('Select every wall face of exactly one coaxial hole candidate, including intersecting wall fragments');
  if (!groups[0].transform_supported || !groups[0].axis_aligned_with_setup_z)
    throw new Error('Selected hole needs a uniform model transform and a cardinal indexed setup aligned to machining Z');
  return groups[0];
}

function prepareIndexedHoleRequest(request, candidate, status) {
  if (!['drill','plunge_mill','pocket_mill'].includes(request.method)) throw new Error('Choose drill, plunge_mill or pocket_mill');
  if (typeof request.name !== 'string' || !request.name.trim() || /[\x00-\x1f]/.test(request.name)) throw new Error('Choose a nonempty operation name without control characters');
  if (!request.tool || typeof request.tool.id !== 'string' || !request.tool.id || request.tool.id.startsWith('planned-') || request.tool.toolName?.startsWith('PLANNED - ')) throw new Error('Choose a real catalog tool and material profile');
  const tool = {...request.tool}, assumptions = [], entry = request.entry_z_mm, minimum = candidate.selected_min_z_mm;
  if(!Number.isFinite(entry)||entry<candidate.entry_z_mm-0.01||entry>status.project.stock_diameter_mm/2+3)
    throw new Error('Declare the highest actual material entry Z, at or above the selected wall bounds; a blind cap is not an open entry');
  const target = request.target_end_z_mm ?? minimum;
  const termination = request.termination ?? 'unknown';
  if (!['unknown','blind','through'].includes(termination)) throw new Error('Termination declaration must be unknown, blind or through');
  validateIndexedTarget(target, minimum, entry, termination, request.target_end_z_mm !== undefined);
  let tip = 0, name = request.name;
  if (request.method === 'drill') {
    if (tool.toolType !== 5 || !Number.isFinite(tool.diameter) || tool.diameter <= 0 || Math.abs(tool.diameter - candidate.diameter_mm) > 0.01) throw new Error('Indexed drilling requires a diameter-matched catalog drill');
    const point = indexedHolePointAngle(request.point_angle_deg, tool.angle);
    tip = tool.diameter / 2 / Math.tan(point.angle * Math.PI / 360);
    if (point.assumed) {
      assumptions.push('Catalog point angle is unknown; explicit point angle is a planning assumption requiring cutter/stock verification');
      tool.angle = point.angle;
      tool.toolName = `ASSUMED POINT ${point.angle}deg ${tool.toolName}`;
      name = `ASSUMED POINT ${point.angle}deg ${name}`;
    }
  } else {
    if (tool.toolType !== 1 || !Number.isFinite(tool.diameter) || tool.diameter <= 0) throw new Error('Indexed hole milling requires a real flat endmill');
    if (request.method === 'plunge_mill') {
      if (Math.abs(tool.diameter - candidate.diameter_mm) > 0.01) throw new Error('Plunge milling requires a diameter-matched flat endmill');
      assumptions.push('Equal-diameter axial endmill plunge assumes a centre-cutting cutter and suitable engagement; no drill-point cone is produced');
      name = `PLUNGE MILL ${name}`;
    } else if (!(tool.diameter < candidate.diameter_mm - 0.01)) throw new Error('Pocket milling requires a smaller flat cutter, never an oversized drill');
  }
  if (termination === 'through') name = `[THROUGH] ${name}`;
  if (name.length > 100) throw new Error('Operation name including assumption markers must fit 100 characters');
  const engagement = entry - (target - tip);
  if (!Number.isFinite(engagement) || !Number.isFinite(tool.fluteLength) || tool.fluteLength <= 0 || engagement > tool.fluteLength + 0.01)
    throw new Error(`Indexed hole requires ${engagement.toFixed(3)} mm flute below the highest existing material entry`);
  const parameters = indexedHoleParameters(request.parameters, tool);
  if (request.method === 'pocket_mill' && (!Number.isFinite(parameters.stepOverMM ?? tool.stepOverMM) || (parameters.stepOverMM ?? tool.stepOverMM) <= 0))
    throw new Error('Pocket milling requires a positive material-profile step-over in millimetres');
  parameters.startDepth = -entry; parameters.endDepth = request.method === 'pocket_mill' ? -target : -minimum;
  const diameter = status.project.stock_diameter_mm;
  if (!Number.isFinite(diameter) || diameter <= 0) throw new Error('Expected a verified cylindrical stock diameter');
  const kind = request.method === 'pocket_mill' ? 'pocket' : 'drill3d';
  // Keep the native 2D pocket defaults; face-based axial allowances do not apply.
  const settings = kind === 'pocket' ? {} :
    {offset:minimum - target + tip,retract_position:1,retract_distance:1,retract_z:diameter / 2 + 3};
  const nativeRequest = {kind,name,object_ids:kind === 'pocket' ? (request.boundary_object_ids ?? []).slice() : [candidate.mesh_id],parameters,settings};
  if (kind !== 'pocket') nativeRequest.selected_faces = {[candidate.mesh_id]:candidate.wall_face_ids.slice()};
  return {request:nativeRequest,tool,
    report:{method:request.method,setup_key:activeSetupKey(),candidate_id:candidate.id,wall_face_ids:candidate.wall_face_ids,
      entry_z_mm:entry,selected_min_z_mm:minimum,target_end_z_mm:target,tip_end_z_mm:target-tip,
      point_allowance_mm:tip,maximum_flute_engagement_mm:engagement,termination_declaration:termination,
      assumptions,source_geometry_needed:true,cleared_entry_required:true}};
}

function repairIndexedDepthMetadata(object) {
  const status = readStatus();
  if (status.project.machining_mode !== 'rotary') return {repaired:false};
  const before = readPath(object);
  if (![7,10].includes(before.type) || ![123456789,-99999].includes(before.depth?.endDepth)) return {repaired:false};
  if (!status.paths.some(path => path.id === before.id)) throw new Error('Indexed depth metadata repair requires the owning active coordinate');
  const selections = Object.entries(before.stepmesh_face_selection_map ?? {});
  if (selections.length !== 1) throw new Error('Known depth sentinel requires one verified coaxial wall selection');
  const candidate = selectIndexedHoleCandidate(selections[0][0], selections[0][1]);
  const end = -candidate.selected_min_z_mm;
  const preserved = path => JSON.stringify({state:path.emPathState,outputs:path.gcodemeshuuidmap,
    meshes:path.selectedmeshes,faces:path.stepmesh_face_selection_map,startDepth:path.depth.startDepth});
  const expected = preserved(before);
  writePath(object,{...before,depth:{...before.depth,endDepth:end}});
  const after = readPath(object);
  if (after.depth?.endDepth !== end || preserved(after) !== expected)
    throw new Error('Indexed sentinel repair did not preserve calculated outputs and selection; inspect before retrying');
  return {repaired:true,operation_id:before.id,previous_endDepth:before.depth.endDepth,restored_endDepth:end,
    calculation_state_preserved:true,owned_outputs_preserved:true,selection_preserved:true,
    basis:'Known native face-depth sentinel restored from the complete selected coaxial wall minimum; no generation or output cleanup performed'};
}

function validateIndexedTarget(target, minimum, entry, termination, explicit) {
  if (![target,minimum,entry].every(Number.isFinite) || !(target < entry - 0.001)) throw new Error('Target end Z must be finite and below the highest material entry');
  if (target < minimum - 0.01 && (!explicit || termination !== 'through' || target < minimum - 0.2 - 1e-6))
    throw new Error('Below-model target requires an explicit through declaration and at most 0.2 mm breakthrough; do not overcut a blind floor');
}

function indexedHolePointAngle(explicit, catalog) {
  const valid = value => Number.isFinite(value) && value > 0 && value < 180;
  if (explicit !== undefined && !valid(explicit)) throw new Error('Point angle must be between 0 and 180 degrees');
  if (valid(catalog)) {
    if (explicit !== undefined && Math.abs(explicit - catalog) > 0.1) throw new Error('Explicit point angle disagrees with catalog drill geometry');
    return {angle:catalog,assumed:false};
  }
  if (explicit === undefined) throw new Error('Catalog point angle is unknown; declare an explicit planning assumption');
  return {angle:explicit,assumed:true};
}

function indexedHoleParameters(edits = {}, tool) {
  const allowed = ['feedrate','plungeFeedrate','spindleSpeed','stepDown','stepOverMM','stepOver'];
  if (!edits || typeof edits !== 'object' || Array.isArray(edits) || Object.keys(edits).some(key => !allowed.includes(key)) ||
      !Object.values(edits).every(value => Number.isFinite(value) && value > 0)) throw new Error('Only finite positive indexed tool parameters are accepted; axis depths are derived from geometry');
  const result = {...edits};
  for (const key of ['feedrate','plungeFeedrate','spindleSpeed','stepDown']) if (!Number.isFinite(result[key] ?? tool[key]) || (result[key] ?? tool[key]) <= 0)
    throw new Error('Choose positive feed, plunge, spindle and step-down from a real material profile');
  return result;
}

function validateIndexedHolePath(path) {
  if (![7,10].includes(path.type) || path.tools?.length !== 1) throw new Error('Expected a single-tool indexed drilling or pocket operation');
  const selections = Object.entries(path.stepmesh_face_selection_map ?? {});
  if (selections.length !== 1) throw new Error('Indexed hole regeneration requires one coaxial wall selection');
  const candidate = selectIndexedHoleCandidate(selections[0][0], selections[0][1]), tool = path.tools[0];
  if (!path.depth || !Number.isFinite(path.depth.startDepth) || !Number.isFinite(path.depth.endDepth) ||
      path.depth.startDepth>-candidate.entry_z_mm+0.02 || Math.abs(path.depth.endDepth + candidate.selected_min_z_mm) > 0.02)
    throw new Error('Saved indexed axis depths no longer match the selected hole bounds');
  const method = path.type === 7 ? 'pocket_mill' : tool.toolType === 5 ? 'drill' : 'plunge_mill';
  const assumed = /ASSUMED POINT/.test(path.pathName ?? '');
  const point = method === 'drill' ? indexedHolePointAngle(undefined,tool.angle) : {angle:null};
  const tip = method === 'drill' ? tool.diameter / 2 / Math.tan(point.angle * Math.PI / 360) : 0;
  if ((path.type === 10 && !Number.isFinite(path.offset)) || (path.type === 7 && (path.axial_allowance?.length !== 1 || !Number.isFinite(path.axial_allowance[0]))))
    throw new Error('Saved indexed operation has no finite axial offset or allowance');
  const target = path.type === 10 ? candidate.selected_min_z_mm - path.offset + tip : candidate.selected_min_z_mm + path.axial_allowance[0];
  const request = {method,name:'regeneration validation',tool,mesh_id:candidate.mesh_id,wall_face_ids:candidate.wall_face_ids,entry_z_mm:-path.depth.startDepth,
    target_end_z_mm:target,termination:/\[THROUGH\]/.test(path.pathName ?? '')?'through':'unknown',parameters:{}};
  const result = prepareIndexedHoleRequest(request,candidate,readStatus()).report;
  if (path.type === 10 && (path.retract_position !== 1 || !Number.isFinite(path.retract_distance) || path.retract_distance <= 0 || !Number.isFinite(path.retract_z) || path.retract_z < readStatus().project.stock_diameter_mm / 2 + 1))
    throw new Error('Indexed drilling retract Z must clear cylindrical stock, not an absolute axis Z of 1 mm');
  if (assumed) result.assumptions.push('Saved operation retains an explicitly assumed drill-point angle; catalog geometry remains unverified');
  return result;
}
