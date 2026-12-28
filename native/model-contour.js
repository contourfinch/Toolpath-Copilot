// Studio generates a setup-local silhouette from its own imported model meshes.
function modelContourTargets(request, models, objects) {
  if (request.object_ids.length !== 1) throw new Error('Model contour requires one imported model');
  const selected = objects.find(o => o.id === request.object_ids[0]);
  const model = models.find(m => m.id === selected?.model_id);
  if (!model?.visible || (!selected.group && !selected.faces?.length))
    throw new Error('Choose a visible STEP model group or its face mesh');
  const members = objects.filter(o => o.model_id === model.id && !o.group);
  if (members.filter(o => o.faces?.length).length !== 1)
    throw new Error('Model contour currently requires one native face mesh in the selected model');
  return members.filter(o => o.faces?.length || (o.flags & 0x800)).map(o => o.id);
}

function configureModelContour(object, request) {
  const path = readPath(object);
  Object.assign(path, {selectModel:true, nModelObjCount:1,
    lstModelMeshID:request.model_mesh_ids, lstContourMeshID:[], selectedmeshes:[], nSelectObjCount:0,
    outerContourOnly:true, innerContourOnly:false, smallHoleInnerContourOnly:false, isShowStrategy2:false});
  writePath(object, path);
  invokeLifecycleSlot(ptr(readStatus().controller), 'sigGenerateContour', [Memory.alloc(8).writePointer(object)], ['Paths*']);
  const traced = readPath(object);
  if (traced.lstContourMeshID.length !== 1)
    throw new Error('Studio must generate one outer outline from this model. Inspect the new uncalculated operation.');
  const stockHeight = readStatus().project.stock_mm.height;
  const planeDepth = modelContourPlaneDepth(traced.lstContourMeshID, stockHeight);
  traced.depth.endDepth = planeDepth;
  traced.endOffset = request.parameters.endDepth - planeDepth;
  traced.selectedmeshes = traced.lstContourMeshID.slice();
  traced.nSelectObjCount = traced.selectedmeshes.length;
  writePath(object, traced);
}

function rollbackNewModelContour(before, object) {
  const path = readPath(object);
  const expected = before.paths.map(p => p.id);
  const current = readStatus();
  if (current.coordinate !== before.coordinate || expected.includes(path.id) || path.type !== 8)
    throw new Error('Cannot identify the newly created contour for cleanup');
  assertPathOrder(expected, current.paths.filter(p => p.id !== path.id).map(p => p.id));
  const traceIds = new Set(path.lstContourMeshID);
  const otherPaths = readSetups().setups.flatMap(s => s.paths).filter(p => p.id !== path.id);
  if (otherPaths.some(p => [...(p.lstContourMeshID??[]), ...p.selectedmeshes].some(id => traceIds.has(id))))
    throw new Error('Generated outline is referenced by another path; inspect the new operation');
  if (traceIds.size) invokeLifecycleSlot(ptr(before.controller), 'sigClearContour', [Memory.alloc(8).writePointer(object)], ['Paths*']);
  removeNativePathRows(before,[path.id]);
  assertPathOrder(expected,readStatus().paths.map(p => p.id));
  if (traceIds.size && readSceneMeshGeometry(traceIds).size)
    throw new Error('Studio retained a generated outline after cleanup; inspect the test result before retrying');
}

function prepareModelContourEdit(edit, path, tool, project, generated, object) {
  if (!path.selectModel || !path.outerContourOnly || path.isShowStrategy2 || path.tab?.supportTabs === 2 ||
      path.selectedmeshes.length !== 1 || path.selectedmeshes[0] !== path.lstContourMeshID?.[0])
    throw new Error('Editing requires one native outer model contour with automatic or disabled tabs');
  const planeDepth = modelContourPlaneDepth(path.lstContourMeshID, project.stock_mm.height);
  const endDepth = edit.parameters.endDepth;
  const startDepth = edit.parameters.startDepth ?? path.depth.startDepth;
  const settings = {contourPosition:path.contourPosition, ...edit.settings};
  const depthSettings = {...path.depth, ...edit.depth_settings};
  if (!(endDepth > startDepth)) throw new Error('Effective end depth must exceed the retained start depth');
  validateModelContourRequest({...edit, settings, depth_settings:depthSettings}, tool, project.stock_mm.height);
  const tabs = edit.tabs ?? (path.tab?.supportTabs === 1 && {
    count:path.tab.tabsAutoNums, width_mm:path.tab.tabsWidth, height_mm:path.tab.tabsHeight});
  validateContourTabs({...edit, parameters:{startDepth,endDepth}, tabs}, tool, project.stock_mm.height);
  edit.tabs = tabs;
  edit.settings = {...settings, endOffset:endDepth-planeDepth};
  edit.parameters = {...edit.parameters,startDepth,endDepth:planeDepth};
  if (generated) native.clearGenerated(native.sceneManager(ptr(0)),object);
}

function modelContourPlaneDepth(outlineIds, stockHeight) {
  if (outlineIds?.length !== 1) throw new Error('Model contour requires a single traced outer outline');
  const mesh = readSceneMeshGeometry(new Set(outlineIds)).get(outlineIds[0]);
  if (!mesh || mesh.vertex_count < 3) throw new Error('Model contour outline is missing or empty');
  const bounds = boundsInSetupFrame(mesh.bounds_world_mm, activeSetupKey());
  if (Math.abs(bounds.max[2] - bounds.min[2]) > 0.001)
    throw new Error('Traced outer outline must be planar in the active setup');
  return stockHeight / 2 - bounds.min[2];
}

function validateModelContourRequest(request, tool, stockHeight) {
  if (tool?.toolType !== 1 || !(tool.fluteLength >= request.parameters.endDepth) ||
      request.parameters.endDepth > stockHeight || request.settings?.contourPosition !== 0)
    throw new Error('Model contour requires Outside compensation, a flat endmill with sufficient flute length and depth within the stock');
  if (request.depth_settings?.enablelastlayer || request.depth_settings?.finishStepDown ||
      Object.keys(request.settings ?? {}).some(key => !['contourPosition','workDirection','pathOrder','position_offset'].includes(key)))
    throw new Error('Only perimeter compensation, direction, order and ordinary depth layers are supported for model contour');
}

function preflightModelContourGeneration(path, project) {
  if (project.machining_mode !== 'three_axis' || !path.selectModel || !path.outerContourOnly ||
      path.isShowStrategy2 || path.selectedmeshes.length !== 1 || path.selectedmeshes[0] !== path.lstContourMeshID?.[0])
    throw new Error('Calculation supports a single traced model outer contour in ordinary Top/Bottom setups');
  const planeDepth = modelContourPlaneDepth(path.lstContourMeshID, project.stock_mm.height);
  if (!Number.isFinite(path.endOffset) || Math.abs(planeDepth - path.depth.endDepth) > 0.01)
    throw new Error('Model contour outline depth has changed; recreate from the current model');
  const endDepth = planeDepth + path.endOffset;
  if (!(endDepth > path.depth.startDepth) || path.depth.startDepth < 0)
    throw new Error('Model contour effective end depth must exceed start depth');
  validateModelContourRequest({parameters:{endDepth}, settings:{contourPosition:path.contourPosition}, depth_settings:path.depth}, path.tools[0], project.stock_mm.height);
  return endDepth;
}

function checkModelContourDepth(output, stockHeight, expectedDepth) {
  const observed = Math.max(...output.meshes.map(m => stockHeight / 2 - m.bounds_setup_mm.min[2]));
  return {requested_end_depth_mm:expectedDepth, generated_end_depth_mm:Number.isFinite(observed) ? observed : null,
    matches:Number.isFinite(observed) && Math.abs(observed - expectedDepth) <= 0.01};
}
