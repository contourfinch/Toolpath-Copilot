'use strict';

const studio = Process.getModuleByName('MakeraStudio.exe');
const core = Process.getModuleByName('Qt5Core.dll');
const widgets = Process.getModuleByName('Qt5Widgets.dll');
const queue = [];
let inBridge = false;
let mainThreadId = null;
let notifyDepth = 0;
let activeBridgeJob = null;
let notifyIdleWaiter = null;

function main() {
  if (Process.arch !== 'x64') throw new Error('Only the analyzed x64 build is supported');
  const expected = [0x8b, 0x02, 0x89, 0x81, 0x9c, 0, 0, 0, 0xc3];
  const actual = new Uint8Array(studio.base.add(0xb61460).readByteArray(expected.length));
  if (!expected.every((value, index) => actual[index] === value)) {
    throw new Error('Studio native layout does not match the analyzed build');
  }
  const counter = Memory.alloc(4);
  counter.writeS32(2);
  if (decrementReference(counter) !== 0 || decrementReference(counter) !== 1 || counter.readS32() !== 0) {
    throw new Error('Native atomic reference-count self-check failed');
  }
  const notify = widgets.getExportByName('?notify@QApplication@@UEAA_NPEAVQObject@@PEAVQEvent@@@Z');
  const app = core.getExportByName('?self@QCoreApplication@@0PEAV1@EA').readPointer();
  const appThread = qt.thread(app);
  const hook = Interceptor.attach(notify, {
    onEnter(args) {
      this.onUiThread = qt.currentThread().equals(appThread);
      if (!this.onUiThread) return;
      notifyDepth++;
      // A native save grabs a screenshot: invoking it inside a paint event crashes Qt.
      // Only run at a top-level timer event, outside nested event/paint handlers.
      if (notifyDepth !== 1 || args[2].add(16).readU16() !== 1 || inBridge || queue.length === 0) return;
      const job = queue.shift();
      clearTimeout(job.timer);
      if (job.cancelled) return;
      mainThreadId = Process.getCurrentThreadId();
      send({kind:'bridge-stage',stage:'native_ui_running'});
      inBridge = true;
      activeBridgeJob={...job.context,dialog_events:[]};
      try { job.resolve(job.run()); } catch (error) { job.reject(error); }
      finally { inBridge = false;activeBridgeJob=null; }
    },
    onLeave() {
      if (this.onUiThread) notifyDepth--;
      if(notifyIdleWaiter&&notifyDepth===0&&!inBridge)notifyIdleWaiter();
    }
  });
  rpc.exports = {
    status: () => onMainThread(readStatus),
    createpath: request => onMainThread(() => createPath(request)),
    indexedholecandidates: () => onMainThread(readIndexedHoleCandidates),
    planindexedhole: request => onMainThread(() => planIndexedHole(request)),
    createindexedhole: request => onMainThread(() => createIndexedHole(request)),
    updatepath: request => onMainThread(() => updatePath(request)),
    generatepath: request => generatePathWithDialogEvents(request),
    saveproject: request => saveProjectWithPreparedView(request),
    importfile: request => onMainThread(() => importFile(request)),
    layers: () => onMainThread(readLayers),
    models: () => onMainThread(readModels),
    modelobjects: request => onMainThread(() => readModelObjects(request)),
    configurestock: request => onMainThread(() => configureStock(request)),
    showpathlist: () => onMainThread(showToolpathList),
    openproject: request => onMainThread(() => openProject(request)),
    pathvisibility: request => onMainThread(() => setToolpathVisibility(request)),
    pathgeometry: request => onMainThread(() => readToolpathGeometry(request)),
    contourtabs: request => onMainThread(() => readContourTabs(request)),
    setups: request => onMainThread(() => readSetups(request)),
    selectsetup: request => onMainThread(() => selectSetup(request)),
    enablebottom: request => onMainThread(() => enableBottomSetup(request)),
    enablerotaryindexed: request => onMainThread(() => enableRotaryIndexedSetups(request)),
    selectrotaryindexed: request => onMainThread(() => selectRotaryIndexedSetup(request)),
    stalescene: () => onMainThread(inspectStaleScene),
    cleanscene: request => onMainThread(() => cleanupStaleScene(request)),
    planpathchange:request=>onMainThread(()=>planPathChange(request)),
    deletepaths:request=>onMainThread(()=>deleteToolpaths(request)),
    reorderpaths:request=>onMainThread(()=>reorderToolpaths(request)),
    isolatepaths:request=>onMainThread(()=>isolateToolpaths(request)),
    renamepath:request=>onMainThread(()=>renameToolpath(request)),
    assigntoolnumbers:request=>onMainThread(()=>assignToolNumbers(request)),
    features: () => onMainThread(readFeatureInventory),
    camerastate:()=>onMainThread(getCameraState),
    camerarestore:request=>onMainThread(()=>restoreCameraState(request)),
    cameraview:request=>onMainThread(()=>setCameraView(request)),
    cameraorbit:request=>onMainThread(()=>orbitCamera(request)),
    fitisometric: () => onMainThread(setCameraIsometricFit),
    framefaces: request => onMainThread(() => frameModelFaces(request)),
    captureviewport: request => onMainThread(() => captureViewport(request)),
    inspectionscene: () => onMainThread(readInspectionScene),
    inspectionview: request => onMainThread(() => captureInspectionRegion(request)),
    simulationstatus: () => onMainThread(readSimulationState),
    simulationstart: request => startSimulationWithEvents(request),
    simulationpreflight: request => onMainThread(() => simulationPreflight(request)),
    simulationcacheinputs: request => onMainThread(() => readSimulationCacheInputs(request)),
    simulationcachearm: request => onMainThread(() => {
      simulationCacheContext={model_id:request.model_id,source_sha256:request.source_sha256,path_ids:request.path_ids};
      return {ok:true};
    }),
    stockseedclear: () => onMainThread(clearSimulationCacheSeed),
    simulationrecover: () => recoverSimulationProgress(),
    simulationseek: request => onMainThread(() => seekSimulation(request)),
    simulationplay: request => onMainThread(() => setSimulationPlaying(request)),
    simulationexit: () => onMainThread(exitSimulation),
    simulationrepair: () => repairSimulationDisplay(),
    simulationdisplay: request => onMainThread(() => setSimulationDisplay(request)),
    highlightpath: request => onMainThread(() => highlightToolpath(request)),
    layersvisibility: request => onMainThread(() => setLayersVisibility(request)),
    layervisibility: request => onMainThread(() => setLayerVisibility(request)),
    modelvisibility: request => onMainThread(() => setModelVisibility(request)),
    objects: request => onMainThread(() => readObjects(request)),
    newproject: request => onMainThread(() => createNewProject(request)),
    resetproject: request => onMainThread(() => resetProjectAfterBackup(request)),
    shutdown: async () => {
      if(activeSimulationStart&&!activeSimulationStart.finished)throw new Error('Studio is still handling a Qt event; preview startup cannot detach yet');
      await detachNotifyAtIdle(hook);
      if(studioDialogHook)studioDialogHook.detach();
      if(studioCalculationHook)studioCalculationHook.detach();
      if(studioSaveHook)studioSaveHook.detach();
      if(studioSaveActionHook)studioSaveActionHook.detach();
      if(studioThumbnailHook)studioThumbnailHook.detach();
      disposeSimulationObserver();
      if(typeof disposeSimulationStock==='function')disposeSimulationStock();
      disposeSimulationStartupObserver();
      restoreSimulationPreviewOptions();
      for (const job of queue.splice(0)) {
        clearTimeout(job.timer);
        job.reject(new Error('Native bridge detached'));
      }
      return true;
    }
  };
  onMainThread(readStatus).then(status => send({kind: 'native-bridge-ready',
    pid: status.pid, uiThreadId: status.uiThreadId, pathCount: status.paths.length,
    refreshMethods: status.refreshMethods}))
    .catch(error => send({kind: 'native-bridge-error', error: String(error)}));
}

function detachNotifyAtIdle(hook) {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{
      notifyIdleWaiter=null;
      reject(new Error('Studio is still handling a Qt event; native bridge cannot detach yet'));
    },5000);
    notifyIdleWaiter=()=>{
      if(notifyDepth!==0||inBridge)return;
      hook.detach();
      notifyIdleWaiter=null;
      clearTimeout(timer);
      // Continuous repainting can hide idle gaps from a polling timer. Stop at
      // the event boundary, then let its onLeave callback return before unload.
      setImmediate(resolve);
    };
    notifyIdleWaiter();
  });
}

function importFile(request) {
  const status = readStatus();
  const before = readLayers();
  const modelsBefore = readModels();
  if (status.coordinate === '0x0') throw new Error('Create a project before importing');
  // The native import handler consumes its by-value QString.
  native.importFile(ptr(status.designArea).add(0xf8).readPointer(), makeQString(request.path));
  const after = readLayers();
  native.markDirty(native.manager(), Memory.alloc(1).writeU8(1));
  const layers = after.layers.filter(layer => !before.layers.some(old => old.id === layer.id));
  const models = readModels().models.filter(model => !modelsBefore.models.some(old => old.id === model.id));
  if (/\.stl$/i.test(request.path)) {
    for (const model of models) {
      const {objects} = readModelObjects({model_id:model.id});
      model.meshes = objects.filter(o=>o.stl_mesh).map(o=>({id:o.id,...o.stl_mesh}));
    }
  }
  return {ok: layers.length + models.length > 0, source: request.path, layers, models,
    ...(!layers.length && !models.length ? {error: 'No new layers or models detected; inspect Studio before retrying'} : {})};
}

function readModels() {
  return {models: readList(native.manager().add(0x18 + 0x298)).map(model => ({
    id: model.readS32(), name: readQString(model.add(8)), type: model.add(0x10).readS32(),
    active: !!model.add(0x24).readU8(), visible: !!model.add(0x25).readU8(),
    group_ids: readStringVector(model.add(0x28))
  }))};
}

function readLayers(coordinate = native.coordinate(native.manager())) {
  if (coordinate.isNull()) return {coordinate: '0x0', layers: []};
  // Borrow the coordinate's QList; no copy or reference-count change.
  const layers = readList(coordinate.add(0x18)).map(image => ({
    id: image.readS32(), name: readQString(image.add(8)), type: image.add(0x10).readS32(),
    active: !!image.add(0x24).readU8(), visible: !!image.add(0x25).readU8(), group_ids: readStringVector(image.add(0x28))
  }));
  return {coordinate: coordinate.toString(), layers};
}

// One UI dispatch keeps the active coordinate stable across the selected layers.
function setLayersVisibility({layer_ids, visible}) {
  if (!layer_ids.length || new Set(layer_ids).size !== layer_ids.length)
    throw new Error('Provide distinct layer IDs for the active setup');
  const before = new Map(readLayers().layers.map(layer => [layer.id, layer.visible]));
  const unknown = layer_ids.filter(id => !before.has(id));
  if (unknown.length) throw new Error('Unknown layer IDs in active setup: ' + unknown.join(', '));

  const changed_layer_ids = [];
  for (const layer_id of layer_ids) {
    if (before.get(layer_id) === visible) continue;
    try {
      setLayerVisibility({layer_id, visible});
      changed_layer_ids.push(layer_id);
    } catch (error) {
      // The failing write may have taken effect before verification failed.
      return {ok:false, error:error.message, failed_layer_id:layer_id, changed_layer_ids,
        next:'Check list_layers before retrying. Previously applied changes were not rolled back.'};
    }
  }
  return {ok:true, layer_ids, visible, changed_layer_ids};
}

function setLayerVisibility(request) {
  return setObjectVisibility(request.layer_id, request.visible, false);
}

function setModelVisibility(request) {
  return setObjectVisibility(request.model_id, request.visible, true);
}

function setObjectVisibility(objectId, visible, isModel) {
  const before = readStatus();
  const objects = () => isModel ? readModels().models : readLayers().layers;
  if (!objects().some(object => object.id === objectId)) throw new Error('Unknown model/layer');
  const id = Memory.alloc(4).writeS32(objectId);
  const show = Memory.alloc(1).writeU8(visible ? 1 : 0);
  const model = Memory.alloc(1).writeU8(isModel ? 1 : 0);
  native.showLayer(ptr(before.designArea), id, show, model);
  const object = objects().find(object => object.id === objectId);
  if (object.visible !== visible) throw new Error('Native visibility did not match the request');
  native.markDirty(native.manager(), Memory.alloc(1).writeU8(1));
  return {ok: true, [isModel ? 'model' : 'layer']: object};
}

function readQString(string) {
  const data = string.readPointer();
  const length = data.add(4).readS32();
  if (length < 0 || length > 32768) throw new Error('Invalid QString size');
  return data.add(data.add(16).readS64().toNumber()).readUtf16String(length);
}

function makeQString(text) {
  const string = Memory.alloc(16);
  qt.stringFromText(string, Memory.allocUtf8String(text), -1);
  return string;
}

function readStringVector(vector) {
  const begin = vector.readPointer();
  const end = vector.add(8).readPointer();
  const count = end.sub(begin).toInt32() / 32;
  if (!Number.isInteger(count) || count < 0 || count > 20000) throw new Error('Invalid string-vector bounds');
  const values = [];
  for (let i = 0; i < count; i++) {
    const string = begin.add(i * 32);
    const length = string.add(16).readU64().toNumber();
    if (length < 0 || length > 4096) throw new Error('Invalid native string size');
    const data = string.add(24).readU64().toNumber() > 15 ? string.readPointer() : string;
    values.push(data.readUtf8String(length));
  }
  return values;
}

function readObjects(request = {}, layerState = readLayers()) {
  const {coordinate, layers} = layerState;
  if (coordinate === '0x0') return {coordinate, objects: []};
  const byGroup = new Map(layers.flatMap(layer => layer.group_ids.map(id => [id, layer])));
  const manager = native.sceneManager(ptr(0));
  const scene = manager.readPointer().add(0x100).readPointer().add(0x158).readPointer();
  if (scene.isNull()) throw new Error('No design scene');
  const objects = [];
  const seen = new Set();
  const treeSeen = new Set();
  const head = scene.add(8).readPointer();
  visitTree(head.add(8).readPointer());
  return {coordinate, objects: objects.filter(object => request.layer_id === undefined || object.layer_id === request.layer_id)};

  function visitTree(node) {
    if (node.equals(head) || node.add(0x19).readU8()) return;
    if (treeSeen.has(node.toString()) || treeSeen.size > 20000) throw new Error('Invalid scene tree');
    treeSeen.add(node.toString());
    visitTree(node.readPointer());
    for (const mesh of readPointerVector(node.add(0x40))) visitMesh(mesh, null);
    visitTree(node.add(0x10).readPointer());
  }

  function visitMesh(mesh, inheritedLayer) {
    if (seen.has(mesh.toString())) return;
    if (seen.size > 20000) throw new Error('Scene traversal bound exceeded');
    seen.add(mesh.toString());
    const table = mesh.readPointer();
    const col = table.sub(8).readPointer();
    if (col.readU32() !== 1) throw new Error('Unsupported native type metadata');
    const type = studio.base.add(col.add(12).readU32()).add(16).readCString();
    if (!['.?AVMesh@@', '.?AVAxisNodeMesh@@'].includes(type)) return;
    const id = readStringVectorElement(mesh.add(0x4b0));
    const layer = byGroup.get(id) ?? inheritedLayer;
    const children = readPointerVector(mesh.add(0x2b0));
    if (layer && !byGroup.has(id)) {
      const flags = mesh.add(0x260).readU32();
      if (flags & 0x22) {
        const bounds = readMeshBounds(mesh);
        objects.push({id, name: readStringVectorElement(mesh.add(0x100)), layer_id: layer.id,
          layer_name: layer.name, flags, child_count: children.length, bounds_mm: bounds,
          ...(request.include_transform?{world_matrix_column_major:Array.from({length:16},(_,i)=>mesh.add(0x70+4*i).readFloat())}:{}),
          center_mm: bounds.min.map((value, i) => (value + bounds.max[i]) / 2),
          size_mm: bounds.min.map((value, i) => bounds.max[i] - value)});
      }
    }
    for (const child of children) visitMesh(child, layer);
    if (type === '.?AVAxisNodeMesh@@') for (const child of readPointerVector(mesh.add(0x548))) visitMesh(child, layer);
  }
}

function readPointerVector(vector) {
  const first = vector.readPointer(), end = vector.add(8).readPointer();
  const count = end.sub(first).toInt32() / 8;
  if (!Number.isInteger(count) || count < 0 || count > 20000) throw new Error('Invalid native pointer vector');
  const values = [];
  for (let i = 0; i < count; i++) values.push(first.add(i * 8).readPointer());
  return values;
}

function readStringVectorElement(string) {
  const length = string.add(16).readU64().toNumber();
  if (length < 0 || length > 4096) throw new Error('Invalid native string size');
  return (string.add(24).readU64().toNumber() > 15 ? string.readPointer() : string).readUtf8String(length);
}

function readMeshBounds(mesh) {
  const getBounds = mesh.readPointer().add(0x70).readPointer();
  if (!getBounds.equals(studio.base.add(0xcaf00))) throw new Error('Unsupported mesh bounds accessor');
  const result = Memory.alloc(32);
  new NativeFunction(getBounds, 'pointer', ['pointer', 'pointer'], {exceptions: 'propagate'})(mesh, result);
  // The virtual accessor already applies the mesh world transform.
  const min = [0, 4, 8].map(offset => result.add(offset).readFloat());
  const max = [12, 16, 20].map(offset => result.add(offset).readFloat());
  if (![...min, ...max].every(Number.isFinite)) throw new Error('Invalid geometry bounds');
  return {min, max};
}

function createPath(request) {
  validateRequest(request);
  const relief=['relief3d','rotary_relief'].includes(request.kind);
  const modelContour = request.kind === 'contour3d';
  if (modelContour) request = {...request, model_mesh_ids:modelContourTargets(request, readModels().models, readModelObjects({bounds_only:true}).objects)};
  if(relief)request={...request,object_ids:resolveReliefTargets(request.object_ids,readModels().models,readModelObjects({bounds_only:true}).objects,request.kind==='relief3d')};
  const before = readStatus();
  if((before.project.machining_mode==='rotary')!==(request.kind==='rotary_relief'))throw new Error('Use rotary_relief only in a rotary project; indexed conventional operations are not supported');
  const knownIds = new Set(modelContour || relief ? request.object_ids :
    ['pocket3d', 'surface_finish', 'drill3d'].includes(request.kind) ? readModelObjects({bounds_only:true}).objects.filter(object => object.faces?.length).map(object => object.id) :
    readObjects().objects.map(object => object.id));
  if (!request.object_ids.every(id => knownIds.has(id))) {
    throw new Error('Use list_objects IDs, list_models group IDs for relief3d, or list_model_faces mesh IDs for face-based milling');
  }
  if (['pocket3d', 'surface_finish', 'drill3d'].includes(request.kind)) validateFaceSelection(request);
  else if (request.selected_faces) throw new Error('Explicit face selection requires a face-based operation');
  let sourceTool = request.tool ?? null;
  if (request.tool_from_path_id) {
    const source = before.paths.find(path => path.id === request.tool_from_path_id);
    if (!source || source.tools.length !== 1) throw new Error('Tool source must have exactly one tool');
    sourceTool = source.tools[0];
  }
  const boundaryIds = validateReliefBoundary(request, readObjects().objects);
  const selection = makeStringVector([...request.object_ids, ...boundaryIds]);
  if (!before.refreshMethods.includes('sltUpdatePathList()')) throw new Error('Supported Qt path-list refresh slot is unavailable');
  if (!sourceTool) throw new Error('Choose an explicit profile, catalog tool or existing path tool');
  validateContourTabs(request, sourceTool, before.project.stock_mm.height);
  if (modelContour) validateModelContourRequest(request,sourceTool,before.project.stock_mm.height);
  if(request.settings?.axial_allowance?.some(value=>value<0)&&request.stock_breakthrough_mm===undefined)throw new Error('Negative axial allowance requires explicit validated stock breakthrough');
  if(request.stock_breakthrough_mm!==undefined)validateHoleMillingRequest(request,sourceTool,before.project.stock_mm.height);
  const millingReach = requiredMillingReach(request, before.paths);
  if(request.kind==='rotary_relief')validateRotaryPath(request,sourceTool,before);
  if (['relief3d', 'pocket3d', 'surface_finish'].includes(request.kind))
    validateMillingTool(request,sourceTool,millingReach,before.project.stock_mm.height);
  if (request.kind === 'surface_finish' && sourceTool.toolType !== 0) throw new Error('Surface finishing requires a ball-nose cutter');
  if(['pocket3d','surface_finish'].includes(request.kind))validatePocketDepth(request,before.project.stock_mm.height);
  if (request.kind === 'drill3d') validateDrillRequest(request,sourceTool);
  return insertConfiguredPath(request,sourceTool,before,selection);
}

function insertConfiguredPath(request,sourceTool,before,selection) {
  request={...request,parameters:normalizeStepoverParameters(request.parameters,sourceTool)};
  // The native factory refresh clears meshes through old UI rows. Keep records,
  // detach those rows first, then repopulate without the clearing refresh.
  populateNativePathList(ptr(before.controller),true);
  try {
    native.create(ptr(before.controller), {pocket: 0, contour: 1, drill: 2, relief3d: 6, pocket3d: 7, contour3d:8, surface_finish: 7, drill3d: 10,rotary_relief:11}[request.kind], selection.vector);
  } finally {
    populateNativePathList(ptr(readStatus().controller),false);
  }
  const invalidated = invalidateDetachedCalculations(before.paths);
  const created = readStatus().paths.filter(path => !before.paths.some(old => old.id === path.id));
  if (created.length !== 1) throw new Error('Creation outcome unknown; do not retry automatically');
  const object = locatePath(created[0].id);
  try {
    configureCreatedPath(object, request, sourceTool);
    if (request.kind === 'contour3d') configureModelContour(object, request);
    populateNativePathList(ptr(before.controller),false);
  } catch (error) {
    if (request.kind === 'contour3d') {
      try {
        rollbackNewModelContour(before,object);
        return {ok:false,mutation_applied:invalidated.length>0,invalidated_path_ids:invalidated,
          rolled_back_new_contour:true,error:String(error)};
      } catch (cleanupError) {
        return {ok:false,mutation_applied:true,invalidated_path_ids:invalidated,operation_id:created[0].id,
          error:String(error),cleanup_error:String(cleanupError)};
      }
    }
    return {ok: false, mutation_applied: true, invalidated_path_ids: invalidated, path: readPath(object), error: String(error)};
  }
  const result = readPath(object);
  const after = readStatus();
  if (after.paths.length !== before.paths.length + 1 || !after.paths.some(path => path.id === result.id)) {
    return {ok: false, mutation_applied: true, path: result, error: 'Unexpected active path-list change; do not retry automatically'};
  }
  return {ok: true, path: result, before_count: before.paths.length, after_count: after.paths.length,
    invalidated_path_ids: invalidated,
    uiThreadId: mainThreadId, persistence: 'live unsaved project; no project file was edited or reloaded'};
}

function validateReliefBoundary(request, objects) {
  const ids = request.boundary_object_ids ?? [];
  if (!ids.length) {
    if (request.kind === 'relief3d' && request.settings?.bounding === 2) throw new Error('Graphic boundary mode requires boundary_object_ids');
    return [];
  }
  if (request.kind !== 'relief3d' || request.settings?.bounding !== 2 || new Set(ids).size !== ids.length ||
      ids.some(id => request.object_ids.includes(id) || !objects.some(object => object.id === id && object.flags & 0x22))) {
    throw new Error('Relief boundaries require distinct imported vector IDs and settings.bounding=2');
  }
  return ids;
}

function validateRotaryPath(request,tool,status){
  if(status.project.machining_mode!=='rotary'||status.project.stock_shape!=='cylindrical'||activeSetupKey()!==0)
    throw new Error('Rotary carving requires native rotary mode, cylindrical stock and the rotary coordinate');
  if(!tool||![0,1].includes(tool.toolType)||!Number.isFinite(tool.fluteLength)||tool.fluteLength<request.parameters.endDepth)
    throw new Error('Rotary carving requires a flat/ball cutter with sufficient flute length');
  const start=request.parameters.startDepth??0,end=request.parameters.endDepth,radius=status.project.stock_diameter_mm/2;
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||!Number.isFinite(radius)||radius<=0)
    throw new Error('Rotary depths and stock radius must be finite with 0 <= startDepth < endDepth');
  if(end>radius)
    throw new Error('Rotary radial depth cannot exceed the stock radius');
  if(request.boundary_object_ids?.length||request.selected_faces&&Object.keys(request.selected_faces).length||
      request.settings?.bounding!==undefined&&request.settings.bounding!==0)
    throw new Error('Rotary carving currently supports whole models with model bounding only');
}

function validateMillingTool(request,tool,reach,stockHeight) {
  if(![0,1].includes(tool.toolType))throw new Error('3D milling requires a flat or ball cutter');
  const maxDepth=stockHeight+(request.stock_breakthrough_mm??0);
  if(request.parameters.endDepth>maxDepth)throw new Error('Requested depth exceeds allowed stock depth of '+maxDepth+' mm including any validated breakthrough');
  if(!Number.isFinite(tool.fluteLength)||tool.fluteLength<reach){
    const available=Number.isFinite(tool.fluteLength)?tool.fluteLength+' mm':'unknown';
    throw new Error('Cutter flute length is '+available+'. Required reach is '+reach+' mm. Search list_tools with min_reach_mm='+reach+' and verify the matching cutter and material profile before retrying.');
  }
}

function requiredMillingReach(request, paths) {
  if (!request.cleared_by_path_id) return request.parameters.endDepth;
  if (request.kind !== 'relief3d') throw new Error('Cleared-entry reach currently requires whole-model relief operations');
  const clearing = paths.find(path => path.id === request.cleared_by_path_id);
  const start = request.parameters.startDepth ?? 0;
  if (!clearing || clearing.type !== 6 || clearing.emPathState !== 1 ||
      !request.object_ids.every(id => clearing.selectedmeshes.includes(id)) ||
      clearing.depth.endDepth < start || start <= 0 ||
      !Array.isArray(clearing.machining_allowance) || !clearing.machining_allowance.length || clearing.machining_allowance.some(value => value !== 0) ||
      !Array.isArray(clearing.lstSideAllowance) || !clearing.lstSideAllowance.length || clearing.lstSideAllowance.some(value => value !== 0)) {
    throw new Error('Cleared entry requires a calculated zero-allowance relief on the same models, reaching startDepth');
  }
  // This checks the declared sequence, not actual residual stock or shank clearance.
  return request.parameters.endDepth - start;
}

function validateFaceSelection(request) {
  const selection = request.selected_faces;
  if (!selection || Object.keys(selection).length !== request.object_ids.length ||
      Object.keys(selection).some(id => !request.object_ids.includes(id))) throw new Error('Face-based milling requires selected_faces for every selected mesh');
  const objects = readModelObjects({bounds_only:true}).objects;
  for (const id of request.object_ids) {
    // Frida's runtime can hash a geometry float and the equal RPC integer differently.
    // Normalize only the lookup keys, never the requested IDs or the native payload.
    const allowed = new Set(objects.find(object => object.id === id)?.faces?.map(face => String(face.id)));
    const faces = selection[id];
    if (!Array.isArray(faces) || !faces.length ||
        !faces.every(face => Number.isInteger(face) && face > 0) || new Set(faces.map(String)).size !== faces.length)
      throw new Error('Use distinct positive integer face IDs from list_model_faces for mesh '+id);
    const missing=faces.filter(face => !allowed.has(String(face)));
    if(missing.length)throw new Error('Unknown face IDs for mesh '+id+': '+missing.slice(0,10).join(', ')+'. Refresh list_model_faces for this mesh.');
  }
}

function invalidateDetachedCalculations(paths,exceptId) {
  const invalidated=[];
  const geometry=readToolpathGeometries(paths.map(path=>({path,key:activeSetupKey()})));
  for(const [i,path] of paths.entries()){
    if(path.id===exceptId||path.emPathState===0||geometry[i].generated_geometry_present)continue;
    native.setPathState(locatePath(path.id),Memory.alloc(4).writeS32(0));
    invalidated.push(path.id);
  }
  return invalidated;
}

function validateDrillRequest(request,tool) {
  const entries=Object.entries(request.selected_faces);
  if(entries.length!==1||entries[0][1].length!==1)throw new Error('Create one independently validated hole per drilling operation');
  const feature=readFeatureInventory().features.find(f=>f.mesh_id===entries[0][0]&&f.wall_face_id===entries[0][1][0]);
  if(feature?.kind!=='hole'||feature.through_model!==true||!feature.accessible_from_setup_top||!feature.axis_aligned_with_setup_z)throw new Error('Drill3D currently requires a recognized accessible top-side through-hole');
  if(tool.toolType!==5||Math.abs(tool.diameter-feature.diameter_world_mm)>.01)throw new Error('Choose a diameter-matched drill, not a mill or an oversized/undersized substitute');
  const offset=request.settings?.offset??0,entry=feature.entry_depth_from_stock_top_mm,end=feature.model_end_depth_from_stock_top_mm;
  if(offset<0||Math.abs(request.parameters.endDepth-end)>.01||Math.abs((request.parameters.startDepth??0)-entry)>.01)throw new Error('Drill depths must match inferred model entry/end; use nonnegative offset for extra axial depth');
  const engagement=end+offset-entry;
  if(!Number.isFinite(tool.fluteLength)||tool.fluteLength+1e-5<engagement)throw new Error(`Drill flute is too short: requires ${engagement.toFixed(3)} mm below the cleared entry plane`);
}

function validateHoleMillingRequest(request,tool,stockHeight) {
  const entries=Object.entries(request.selected_faces??{});
  if(request.kind!=='pocket3d'||tool.toolType!==1||entries.length!==1||entries[0][1].length!==1)throw new Error('Stock breakthrough milling requires one hole wall and a flat endmill');
  const feature=readFeatureInventory().features.find(f=>f.mesh_id===entries[0][0]&&f.wall_face_id===entries[0][1][0]);
  if(feature?.kind!=='hole'||feature.through_model!==true||!feature.accessible_from_setup_top||!feature.axis_aligned_with_setup_z||tool.diameter>=feature.diameter_world_mm)throw new Error('Choose an accessible through-hole and a smaller flat cutter');
  if(!(request.stock_breakthrough_mm>0)||Math.abs(request.parameters.endDepth-stockHeight-request.stock_breakthrough_mm)>.01)throw new Error('Explicit stock breakthrough must match requested milling end depth');
  const required=stockHeight+request.stock_breakthrough_mm-feature.model_end_depth_from_stock_top_mm;
  if(Math.abs((request.settings?.axial_allowance?.[0]??0)+required)>.01)throw new Error('Set axial_allowance to the negative model-to-breakthrough distance; endDepth alone does not extend the native floor');
  const step=request.parameters.stepDown??tool.stepDown,layers=(request.parameters.endDepth-(request.parameters.startDepth??0))/step;
  if(!Number.isFinite(layers)||Math.abs(layers-Math.round(layers))>1e-5)throw new Error('Choose stepDown that reaches the requested breakthrough layer exactly; fractional last-layer behavior is not yet exposed');
}

function validatePocketDepth(request,stockHeight) {
  const objects=readModelObjects({machining_frame:true}).objects;
  let required=0;
  for(const [id,ids] of Object.entries(request.selected_faces??{})){
    const mesh=objects.find(object=>object.id===id);
    for(const face of mesh.faces.filter(face=>ids.includes(face.id)))required=Math.max(required,stockHeight/2-face.world_bounds_mm.min[2]);
  }
  required-=request.settings?.axial_allowance?.[0]??0;
  if(request.parameters.endDepth+.01<required)throw new Error('Native 3D pocket endDepth does not clip the selected surface; declare its full geometry/allowance depth');
}

function updatePath(request) {
  const status = readStatus();
  const source = status.paths.find(path => path.id === request.id);
  if(status.project.machining_mode==='rotary'&&source&&source.type!==11)throw new Error('Recreate indexed hole operations from verified geometry; generic indexed editing is not supported');
  if (!source || ![0, 1, 2, 6, 7, 8,11].includes(source.type)) throw new Error('Expected a supported 2D or milling operation');
  if (request.profile_kind && request.profile_kind !== ['pocket', 'contour', 'drill'][source.type]) {
    throw new Error('Profile kind does not match the existing operation');
  }
  const generated=source.emPathState!==0||Object.keys(source.gcodemeshuuidmap).length>0;
  if (generated && !([6,7,8,11].includes(source.type)&&request.clear_generated===true)) {
    throw new Error('Use rename_toolpath for a name-only change. Generated 3D milling edits require clear_generated=true. Generated 2D and drill settings cannot be edited in place. Do not retry with another name. Back up, replace via delete_toolpaths then create_toolpath, and recheck order and dependencies.');
  }
  const edit = {...request, kind: ({0:'pocket',1:'contour',2:'drill',6:'relief3d',7:'pocket3d',8:'contour3d',11:'rotary_relief'})[source.type], object_ids: source.selectedmeshes,
    selected_faces:source.stepmesh_face_selection_map,preserve_settings:true};
  if(request.preserve_depths){
    if(![6,7].includes(source.type)||source.tools.length!==1||request.name!==source.pathName||
       source.depth.endDepth>status.project.stock_mm.height||source.axial_allowance?.some(value=>value<0))
      throw new Error('Settings-only edits require the current name and a single-tool 3D pocket or relief within stock. Otherwise supply explicit parameters and applicable breakthrough settings.');
    edit.parameters={startDepth:source.depth.startDepth,endDepth:source.depth.endDepth};
  }
  validateRequest(edit);
  if (!status.refreshMethods.includes('sltUpdatePathList()')) throw new Error('Supported Qt path-list refresh slot is unavailable');
  const toolSource = request.tool_from_path_id ? status.paths.find(path => path.id === request.tool_from_path_id) : null;
  if (request.tool_from_path_id && (!toolSource || toolSource.tools.length !== 1)) throw new Error('Tool source must have exactly one tool');
  const object = locatePath(request.id);
  const tool=toolSource?.tools[0]??request.tool??source.tools[0];
  edit.parameters=normalizeStepoverParameters(edit.parameters,tool);
  validateContourTabs(edit, tool, status.project.stock_mm.height);
  if (source.type === 8) prepareModelContourEdit(edit, source, tool, status.project, generated, object);
  if(source.type===11)validateRotaryPath({...edit,parameters:{...source.depth,...edit.parameters}},tool,status);
  if([6,7,11].includes(source.type)){
    if(source.type===7)validateFaceSelection(edit);
    else {
      const models = new Set([...readModels().models.flatMap(model => model.group_ids),...readModelObjects({bounds_only:true}).objects.filter(o=>o.faces?.length).map(o=>o.id)]);
      const boundaryIds = edit.object_ids.filter(id => !models.has(id));
      validateReliefBoundary({...edit,object_ids:edit.object_ids.filter(id => models.has(id)),boundary_object_ids:boundaryIds,
        settings:{...edit.settings,bounding:edit.settings?.bounding??source.bounding}},readObjects().objects);
      if (!edit.object_ids.some(id => models.has(id))) throw new Error('Unknown relief model');
    }
    const axial=edit.settings?.axial_allowance??source.axial_allowance??[0];
    if(source.type===7)validatePocketDepth({...edit,settings:{...edit.settings,axial_allowance:axial}},status.project.stock_mm.height);
    if(axial.some(value=>value<0)&&edit.stock_breakthrough_mm===undefined)throw new Error('Negative axial allowance requires explicit validated stock breakthrough');
    if(edit.stock_breakthrough_mm!==undefined)validateHoleMillingRequest(edit,tool,status.project.stock_mm.height);
    validateMillingTool(edit,tool,edit.parameters.endDepth,status.project.stock_mm.height);
    if(generated)native.clearGenerated(native.sceneManager(ptr(0)),object);
  }
  configureCreatedPath(object, edit, tool);
  populateNativePathList(ptr(status.controller),false);
  const invalidated=invalidateDetachedCalculations(status.paths,request.id);
  return {ok: true, path: readPath(object),invalidated_path_ids:invalidated, uiThreadId: mainThreadId, persistence: 'live unsaved project'};
}

function generatePath(request,queued=false) {
  showProjectView();
  const before = readStatus();
  const object = locatePath(request.id);
  let path = readPath(object);
  if(before.project.machining_mode==='rotary'&&[7,10].includes(path.type)&&[123456789,-99999].includes(path.depth?.endDepth)){
    repairIndexedDepthMetadata(object);
    path=readPath(object);
  }
  const regenerate3D = request.regenerate === true && [6, 7, 8, 10,11].includes(path.type);
  const regenerate2D = request.regenerate === true && [0,1,2].includes(path.type);
  if (![0, 1, 2, 6, 7, 8, 10,11].includes(path.type) || (path.emPathState !== 0 && !regenerate3D && !regenerate2D)) throw new Error('Calculate a fresh path, or explicitly request regenerate=true');
  const contourDepth = path.type === 8 ? preflightModelContourGeneration(path,before.project) : undefined;
  if(regenerate2D){
    invokePathStringSlot(ptr(before.designArea),'sltDeletePathMash',path.id);
    native.setPathState(object,Memory.alloc(4).writeS32(0));
    path=readPath(object);
  }
  if (path.tools.length !== 1 || !path.selectedmeshes.length) throw new Error('A tool and nonempty selection are required');
  if(path.type===11)validateRotaryPath({kind:'rotary_relief',parameters:path.depth,settings:path},path.tools[0],before);
  if([6,11].includes(path.type)){
    const ids=normalizeSavedReliefTargets(path);
    if(JSON.stringify(ids)!==JSON.stringify(path.selectedmeshes)){
      writePath(object,{...path,selectedmeshes:ids,nSelectObjCount:ids.length});
      path=readPath(object);
    }
  }
  if(path.type===10){
    if(before.project.machining_mode==='rotary')validateIndexedHolePath(path);
    else validateDrillRequest({selected_faces:path.stepmesh_face_selection_map,parameters:path.depth,settings:{offset:path.offset}},path.tools[0]);
    highlightToolpath({id:path.id});
  }
  if(path.type===7){
    if(before.project.machining_mode==='rotary'){validateIndexedHolePath(path);highlightToolpath({id:path.id});}
    else validatePocketDepth({selected_faces:path.stepmesh_face_selection_map,parameters:path.depth,settings:{axial_allowance:path.axial_allowance}},before.project.stock_mm.height);
  }
  const empty = Memory.alloc(16);
  empty.writeByteArray(new Uint8Array(16));
  const value = Memory.alloc(8).writePointer(object);
  const typeName = Memory.allocUtf8String('Paths*');
  const signalName = Memory.allocUtf8String('sigApplyPath');
  const argument = Memory.alloc(16);
  argument.writePointer(value);
  argument.add(8).writePointer(typeName);
  // Emit the existing controller signal so the calculation slot has its normal sender.
  if(queued)ensureQueuedPathPointerType();
  if(queued&&path.emPathState!==0)native.setPathState(object,Memory.alloc(4).writeS32(0));
  if (!qt.invoke(ptr(before.controller), signalName, queued?2:1, empty, argument, ...Array(9).fill(empty))) {
    throw new Error('Studio declined the native calculation signal');
  }
  if(queued)return {stock_height:before.project.stock_mm.height,contour_depth:contourDepth};
  return readGeneratedPathResult(object,before.project.stock_mm.height,contourDepth);
}

function readGeneratedPathResult(object,stockHeight,contourDepth){
  const rotary=readStatus().project?.machining_mode==='rotary';
  const indexedDepthRepair=rotary?repairIndexedDepthMetadata(object):null;
  const result = readPath(object);
  const output=readToolpathGeometry({id:result.id});
  const outputPresent=output.generated_geometry_present&&output.meshes.some(mesh=>mesh.vertex_count>0);
  const tabs=[1,8].includes(result.type)?summarizeContourTabs(result,stockHeight):null;
  const tabsPresent=!tabs?.enabled||tabs.generated_placement_valid;
  const breakthrough=result.type===7&&result.depth.endDepth>stockHeight&&!rotary
    ?checkBreakthroughDepth(output,stockHeight,result):null;
  const depthCheck=result.type===8?checkModelContourDepth(output,stockHeight,contourDepth):null;
  return {ok: result.emPathState === 1&&outputPresent&&tabsPresent&&(!depthCheck||depthCheck.matches)&&(!breakthrough||breakthrough.status==='through'), path: result,generated_geometry:output,motion_review:reviewGeneratedMotion(result,output,stockHeight,rotary),...(tabs?{tabs}:{}),
    ...(depthCheck?{model_contour_depth:depthCheck}:{}),
    ...(breakthrough?{breakthrough}:{}),
    ...(indexedDepthRepair?.repaired?{indexed_depth_metadata_repair:indexedDepthRepair}:{}),
    ...(result.type===10?{nominal_model_end_depth_mm:result.depth.endDepth,effective_tip_depth_mm:result.depth.endDepth+result.offset,
      requires_cleared_entry_plane:true,planned_tool:result.tools[0].id.startsWith('planned-')||result.tools[0].toolName.startsWith('PLANNED - ')}:{}),
    generated_object_count: Object.values(result.gcodemeshuuidmap).reduce((count, ids) => count + ids.length, 0),
    ...(result.emPathState !== 1 ? {error: 'Studio did not report successful calculation; inspect the operation'} :
      !outputPresent?{error:'Studio reported calculation success but produced no owned nonempty geometry; operation is incomplete'}:
      !tabsPresent?{error:'Generated tab count differs from the requested count; inspect placement before claiming retention'}:
      breakthrough&&breakthrough.status!=='through'?{error_code:'BREAKTHROUGH_DEPTH',error:'Generated motion retained. Breakthrough check: '+breakthrough.status+'. Inspect breakthrough before revising.'}:
      depthCheck&&!depthCheck.matches?{error:'Generated model contour depth differs from the requested depth'}:{})};
}

// A conservative screen of rendered cutter positions, not flute engagement or collision certification.
function reviewGeneratedMotion(path,output,height,rotary){
  if(rotary)return {status:'not_applicable',reason:'Rotary motion requires axis-specific review'};
  const depths=(output.meshes??[]).filter(m=>m.vertex_count>0).map(m=>m.bounds_setup_mm?.min?.[2]);
  const actual=Number.isFinite(height)&&output.generated_geometry_present&&depths.length&&depths.every(Number.isFinite)
    ?height/2-Math.min(...depths):null;
  const tool=path.tools?.[0],flute=tool?.fluteLength,requested=path.depth?.endDepth;
  const end=path.type===10?requested+path.offset:path.type===8?requested+(path.endOffset??0):requested;
  const issues=[];
  if(actual===null)issues.push('Missing generated setup bounds');
  if(!Number.isFinite(end))issues.push('Missing effective depth');
  else if(actual!==null&&actual>end+0.001)issues.push('Generated motion exceeds effective end setting');
  if(!(flute>0&&Number.isFinite(flute)))issues.push('Unknown flute length');
  else if(actual!==null&&actual>flute+0.001)issues.push('Stock-top depth exceeds flute length');
  return {status:issues.length?'review':'within_screen',requires_review:!!issues.length,issues,
    requested_end_depth_mm:requested,effective_end_depth_mm:end,actual_max_depth_mm:actual,flute_length_mm:flute,
    note:'Setup Z from stock top. Verify remaining stock, shoulder and holder. Resolve flagged motion before dependent cuts.'};
}

// The requested penetration is an upper bound. Never infer permission to increase it.
function checkBreakthroughDepth(output,stockHeight,path){
  const requested=path.depth.endDepth;
  const depths=output.meshes.map(m=>m.bounds_setup_mm?.min?.[2]);
  const measured=output.generated_geometry_present&&depths.length&&depths.every(Number.isFinite)
    ?stockHeight/2-Math.min(...depths):null;
  const tolerance=0.0001; // Ignore floating-point noise at the underside.
  const state=measured===null?'unverified':measured>requested+tolerance?'exceeds_request':
    measured<stockHeight-tolerance?'short':measured<=stockHeight+tolerance?'at_bottom':'through';
  const gap=measured===null?null:requested-measured;
  const step=path.tools?.[0]?.stepDown;
  const oneStep=Number.isFinite(step)&&step>0&&gap!==null&&Math.abs(gap-step)<=tolerance;
  return {status:state,stock_height_mm:stockHeight,requested_end_depth_mm:requested,
    generated_end_depth_mm:measured,generated_minus_stock_mm:measured===null?null:measured-stockHeight,
    shortfall_from_request_mm:gap,one_step_short:oneStep,
    guidance:state==='through'?'Confirm the effective margin and full opening in completed stock.':
      'Stop before accepting this operation. Check generated depth, allowances and backing authorization. Do not automatically deepen or retry.'};
}

function ensureQueuedPathPointerType(){
  const type=exported('?type@QMetaType@@SAHPEBD@Z','int',['pointer']);
  const name=Memory.allocUtf8String('Paths*');
  if(type(name)!==0)return;
  // Queued invocation copies this existing owned pointer, never the Paths object.
  const pointerType=type(Memory.allocUtf8String('void*'));
  const register=exported('?registerTypedef@QMetaType@@SAHPEBDH@Z','int',['pointer','int']);
  if(pointerType<=0||register(name,pointerType)!==pointerType||type(name)!==pointerType)
    throw new Error('Cannot register the native Paths* pointer for queued calculation');
}

function locatePath(id) {
  const coordinate = native.coordinate(native.manager());
  if (coordinate.isNull()) throw new Error('No active coordinate');
  const list = Memory.alloc(16);
  native.paths(coordinate, list);
  try {
    for (const object of readList(list)) if (readPath(object).id === id) return object;
  } finally { releaseList(list); }
  throw new Error('Live path no longer exists');
}

function validateRequest(request) {
  if (request.entry_ramp !== undefined && !['pocket', 'contour'].includes(request.kind)) {
    throw new Error('Entry ramp requires a 2D pocket or contour');
  }
  if (!request || !['pocket', 'contour', 'drill', 'relief3d', 'pocket3d', 'contour3d', 'surface_finish', 'drill3d','rotary_relief'].includes(request.kind)) throw new Error('Unsupported toolpath kind');
  if (request.kind === 'contour' && !request.preserve_settings &&
      ![0, 1, 2].includes(request.settings?.contourPosition)) {
    throw new Error('Choose explicit contour settings.contourPosition: 0=Outside, 1=Inside, 2=OnLine; Studio otherwise inherits Inside');
  }
  if (typeof request.name !== 'string' || !request.name.trim() || request.name.length > 100 || /[\x00-\x1f]/.test(request.name)) {
    throw new Error('A nonempty operation name of at most 100 characters is required');
  }
  const ids = request.object_ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 1000 || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === 'string' && /^[A-Za-z0-9{}_\-]{1,128}$/.test(id))) {
    throw new Error('object_ids must be a nonempty array of unique supported shape IDs');
  }
  const parameters = request.parameters;
  const allowed = ['startDepth', 'endDepth', 'feedrate', 'plungeFeedrate', 'spindleSpeed', 'stepDown', 'stepOverMM', 'stepOver'];
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters) ||
      Object.keys(parameters).some(key => !allowed.includes(key)) ||
      !Object.values(parameters).every(value => typeof value === 'number' && Number.isFinite(value))) {
    throw new Error('Only finite supported depth and tool parameters are accepted');
  }
  if (!(parameters.endDepth > (parameters.startDepth ?? 0)) || (parameters.startDepth ?? 0) < 0 ||
      Object.entries(parameters).some(([key, value]) => !['startDepth', 'endDepth'].includes(key) && value <= 0)) {
    throw new Error('Depths must satisfy 0 <= startDepth < endDepth; tool parameters must be positive');
  }
}

function makeStringVector(ids) {
  const elements = Memory.alloc(ids.length * 32);
  const keepAlive = [elements];
  ids.forEach((id, index) => {
    const string = elements.add(index * 32);
    string.writeByteArray(new Uint8Array(32));
    if (id.length <= 15) {
      string.writeUtf8String(id);
      string.add(24).writeU64(15);
    } else {
      const text = Memory.allocUtf8String(id);
      keepAlive.push(text);
      string.writePointer(text);
      string.add(24).writeU64(id.length);
    }
    string.add(16).writeU64(id.length);
  });
  const vector = Memory.alloc(24);
  vector.writePointer(elements);
  vector.add(8).writePointer(elements.add(ids.length * 32));
  vector.add(16).writePointer(elements.add(ids.length * 32));
  return {vector, keepAlive};
}

function normalizeStepoverParameters(parameters,tool) {
  const mm=parameters.stepOverMM,percent=parameters.stepOver;
  if(mm===undefined&&percent===undefined)return parameters;
  if(![0,1].includes(tool?.toolType))return parameters;
  const diameter=tool.diameter;
  if(!Number.isFinite(diameter)||diameter<=0)throw new Error('Stepover conversion requires a positive cutter diameter');
  if(mm!==undefined&&(!Number.isFinite(mm)||mm<=0||mm>diameter))throw new Error('Stepover millimetres must be positive and no larger than cutter diameter');
  if(percent!==undefined&&(!Number.isFinite(percent)||percent<=0||percent>100))throw new Error('Stepover percent must be in (0,100]');
  // Catalog percentages are rounded to whole points. Explicit MM is canonical.
  if(mm!==undefined&&percent!==undefined&&Math.abs(mm-diameter*percent/100)>diameter*.005+1e-8)
    throw new Error('Inconsistent millimetre and percentage stepover; provide one or a matching pair');
  const spacing=mm??diameter*percent/100;
  return {...parameters,stepOverMM:spacing,stepOver:100*spacing/diameter};
}

function configureCreatedPath(object, request, sourceTool) {
  const value = readPath(object);
  value.pathName = request.name;
  value.emPathState = 0;
  value.processingTime = 0;
  value.gcodemeshuuidmap = {};
  value.stepmesh_face_selection_map = request.selected_faces ?? {};
  if(request.kind==='contour3d'&&!request.preserve_settings)
    Object.assign(value.depth,{enablelastlayer:false,finishStepDown:0});
  if(['relief3d','rotary_relief'].includes(request.kind)){
    value.selectedmeshes=[...request.object_ids,...(request.boundary_object_ids??[])];
    value.nSelectObjCount=value.selectedmeshes.length;
  }
  if(!request.preserve_settings||request.parameters.startDepth!==undefined)value.depth.startDepth=request.parameters.startDepth??0;
  if (request.kind === 'relief3d'&&!request.preserve_settings) {
    Object.assign(value, {bounding: 0, bound_offset: 0, toolcontainment: 1, reliefdirection: 0,
      pocket_strategy: 1, finishing: [false], machining_allowance: [0], lstSideAllowance: [0]});
    Object.assign(value.depth, {enablelastlayer: false, finishStepDown: 0});
  }
  if(request.kind==='rotary_relief'&&!request.preserve_settings){
    Object.assign(value,{bounding:0,bound_offset:0,reliefdirection:0,finishing:[false],machining_allowance:[0],lstSideAllowance:[0],haveTailTop:true,enablestartposition:false});
    Object.assign(value.depth,{enablelastlayer:false,finishStepDown:0});
  }
  if (['pocket3d', 'surface_finish'].includes(request.kind)&&!request.preserve_settings) {
    Object.assign(value, {finshing: [request.kind === 'surface_finish'], radial_allowance: [0], axial_allowance: [0],
      toolcontainment: 1, pocket_strategy: 0, position_offset: 0, pathOrder: 2});
    Object.assign(value.depth, {enablelastlayer: false, finishStepDown: 0});
  }
  if(request.kind==='drill3d'){
    Object.assign(value,{offset:0,retract_position:1,retract_distance:1,retract_z:1});
    Object.assign(value.depth,{enablelastlayer:false,finishStepDown:0});
  }
  if (request.settings) Object.assign(value, request.settings);
  if (request.entry_ramp !== undefined) applyEntryRamp(value, request);
  if(['contour','contour3d'].includes(request.kind))applyContourTabs(value, request.tabs, request.preserve_settings);
  if (sourceTool) value.tools = [sourceTool];
  for (const [key, parameter] of Object.entries(request.parameters)) {
    if (key === 'startDepth' || key === 'endDepth') value.depth[key] = parameter;
    else {
      if (value.tools.length !== 1) throw new Error('Tool parameter changes require exactly one tool');
      value.tools[0][key] = parameter;
    }
  }
  if(request.depth_settings)Object.assign(value.depth,request.depth_settings);
  writePath(object, value);
}

function applyEntryRamp(path, request) {
  const ramp = request.kind === 'pocket' ? path.Ramping_clear : path.ramping;
  if (typeof ramp?.useRamping !== 'boolean') throw new Error('Native entry ramp record is unavailable');
  const requested = request.entry_ramp;
  ramp.useRamping = requested !== false;
  if (ramp.useRamping) {
    ramp.rampingType = requested.angle_deg === 'auto' ? 1 : 0;
    if (ramp.rampingType === 0) ramp.angle = requested.angle_deg;
    ramp.rampingdistance = requested.distance_mm;
    ramp.rampingZ = requested.start_height_mm;
  }
}

function writePath(object, value) {
  const text = JSON.stringify(value);
  const input = Memory.allocUtf8String(text);
  const bytes = Memory.alloc(16);
  const document = Memory.alloc(64);
  const json = Memory.alloc(32);
  const error = Memory.alloc(8);
  error.writeByteArray(new Uint8Array(8));
  qt.bytesFromText(bytes, input, -1);
  let documentReady = false;
  let objectReady = false;
  try {
    qt.parseJson(document, bytes, error);
    documentReady = true;
    if (error.add(4).readS32() !== 0) throw new Error('Qt rejected bridge JSON');
    qt.documentObject(document, json);
    objectReady = true;
    // The analyzed reader consumes/destructs its by-value QJsonObject argument.
    objectReady = false;
    pathSerializer(object, 2)(object, json);
  } finally {
    if (objectReady) qt.destroyObject(json);
    if (documentReady) qt.destroyDocument(document);
    qt.destroyBytes(bytes);
  }
}

function onMainThread(run,context={}) {
  send({kind:'bridge-stage',stage:'native_ui_queued'});
  return new Promise((resolve, reject) => {
    const job = {run, resolve, reject, context, cancelled: false};
    job.timer = setTimeout(() => {
      job.cancelled = true;
      const index = queue.indexOf(job);
      if (index !== -1) queue.splice(index, 1);
      reject(new Error('Studio UI thread did not service the bridge within 15 seconds'));
    }, 15000);
    queue.push(job);
  });
}

function readStatus() {
  const top = Memory.alloc(16);
  qt.topLevelWidgets(top);
  let controller = null;
  let mainWindow = null;
  try {
    const mainClass = Memory.allocUtf8String('MainWindow');
    const pending = readList(top).filter(object => qt.inherits(object, mainClass));
    if (pending.length !== 1) throw new Error('Expected exactly one live Studio MainWindow');
    mainWindow = pending[0];
    const seen = new Set();
    const className = Memory.allocUtf8String('KnifePathControl');
    while (pending.length) {
      const object = pending.shift();
      if (seen.has(object.toString())) continue;
      seen.add(object.toString());
      if (seen.size > 10000) throw new Error('Qt object traversal exceeded its bound');
      if (qt.inherits(object, className)) {
        controller = object;
        break;
      }
      pending.push(...readList(qt.children(object)));
    }
  } finally { releaseList(top); }
  if (controller === null) throw new Error('No live KnifePathControl object found');
  const manager = native.manager();
  const project = manager.add(0x18);
  const coordinate = native.coordinate(manager);
  const paths = [];
  if (!coordinate.isNull()) {
    const list = Memory.alloc(16);
    native.paths(coordinate, list);
    try {
      for (const object of readList(list)) paths.push(readPath(object));
    } finally { releaseList(list); }
  }
  return {
    pid: Process.id, executable: studio.path, moduleBase: studio.base.toString(),
    uiThreadId: mainThreadId, controller: controller.toString(),
    mainWindow: mainWindow.toString(), designArea: mainWindow.add(0x60).readPointer().toString(),
    coordinate: coordinate.toString(), paths, refreshMethods: readRefreshMethods(controller),
    project: {name: readQString(project), path: readQString(manager.add(0x10)),
      machining_mode:project.add(0x8c).readU8()?'rotary':'three_axis',scheme_code:project.add(0xa0).readS32(),
      stock_mm: {length: project.add(0xd8).readDouble(), width: project.add(0xe0).readDouble(), height: project.add(0xe8).readDouble()},
      stock_shape:project.add(0xd0).readS32()===1?'rectangular':project.add(0xd0).readS32()===0?'cylindrical':'unsupported',
      stock_shape_code:project.add(0xd0).readS32(),stock_diameter_mm:project.add(0xd0).readS32()===0?project.add(0xf0).readDouble():null,
      stock_bounds_native_world_mm:project.add(0xd0).readS32()===1?{min:[0xd8,0xe0,0xe8].map(off=>-project.add(off).readDouble()/2),max:[0xd8,0xe0,0xe8].map(off=>project.add(off).readDouble()/2)}:null,
      origin_mode: project.add(0xc4).readS32()}
  };
}

function readRefreshMethods(controller) {
  const table = core.getExportByName('??_7QObject@@6B@');
  const baseMethod = core.getExportByName('?metaObject@QObject@@UEBAPEBUQMetaObject@@XZ');
  let index = -1;
  for (let candidate = 0; candidate < 8; candidate++) {
    if (table.add(candidate * 8).readPointer().equals(baseMethod)) index = candidate;
  }
  if (index === -1) throw new Error('Cannot establish QObject metaObject vtable slot');
  const virtual = controller.readPointer().add(index * 8).readPointer();
  const getMetaObject = new NativeFunction(virtual, 'pointer', ['pointer']);
  const meta = getMetaObject(controller);
  return ['sltUpdatePathList()', 'sltUpdatePathInfo()', 'sltUpdatePathListName()'].filter(name =>
    qt.indexOfMethod(meta, Memory.allocUtf8String(name)) >= 0);
}

function readList(list) {
  const data = list.readPointer();
  if (data.isNull()) throw new Error('Null Qt list data');
  const begin = data.add(8).readS32();
  const end = data.add(12).readS32();
  if (begin < 0 || end < begin || end - begin > 10000) throw new Error('Invalid Qt list bounds');
  const values = [];
  for (let index = begin; index < end; index++) values.push(data.add(16 + index * 8).readPointer());
  return values;
}

function releaseList(list) {
  const data = list.readPointer();
  const references = data.readS32();
  if (references === -1) return;
  if (references <= 0) throw new Error('Unexpected Qt list reference count');
  if (decrementReference(data)) qt.disposeList(data);
}

function readPath(object) {
  const json = Memory.alloc(32);
  pathSerializer(object, 1)(object, json);
  const document = Memory.alloc(64);
  const bytes = Memory.alloc(16);
  let documentReady = false;
  let bytesReady = false;
  try {
    qt.documentFromObject(document, json);
    documentReady = true;
    qt.toJson(document, bytes, 1);
    bytesReady = true;
    const data = bytes.readPointer();
    const length = data.add(4).readS32();
    if (length < 0 || length > 1024 * 1024) throw new Error('Unexpected JSON size');
    const offset = data.add(16).readS64().toNumber();
    return JSON.parse(data.add(offset).readUtf8String(length));
  } finally {
    if (bytesReady) qt.destroyBytes(bytes);
    if (documentReady) qt.destroyDocument(document);
    qt.destroyObject(json);
  }
}

function pathSerializer(object, slot) {
  const type = object.add(0x30).readS32();
  const layouts = {
    0: [0x11adc28, 0xb62680, 0xb62260],
    1: [0x11ad650, 0xb462b0, 0xb44f30],
    2: [0x11ad948, 0xb4b220, 0xb4b010],
    6: [0x11add20, 0xb65290, 0xb64930],
    7: [0x11adc98, 0xb63d00, 0xb633a0],
    8: [0x11ad840, 0xb49760, 0xb47d10],
    10: [0x11ad9b0, 0xb4b7c0, 0xb4b5c0],
    11: [0x11adda8,0xb66680,0xb65e30]
  };
  const layout = layouts[type];
  if (!layout) return slot === 1 ? native.toJson : native.fromJson;
  const table = object.readPointer();
  if (!table.equals(studio.base.add(layout[0])) || !table.add(slot * 8).readPointer().equals(studio.base.add(layout[slot]))) {
    throw new Error('Unsupported derived path serialization layout');
  }
  return new NativeFunction(table.add(slot * 8).readPointer(), slot === 1 ? 'pointer' : 'void', ['pointer', 'pointer'], {exceptions: 'propagate'});
}

function exported(name, returns, args, module = core) {
  return new NativeFunction(module.getExportByName(name), returns, args, {exceptions: 'propagate'});
}

function nativeEntry(rva, returns, args) {
  // Studio uses caught C++ exceptions internally. Frida's default stealing
  // unwinds those frames and can leave callbacks pointing at expired locals.
  return new NativeFunction(studio.base.add(rva), returns, args, {exceptions: 'propagate'});
}

const qt = {
  thread: exported('?thread@QObject@@QEBAPEAVQThread@@XZ', 'pointer', ['pointer']),
  stringFromText: exported('?fromUtf8@QString@@SA?AV1@PEBDH@Z', 'pointer', ['pointer', 'pointer', 'int']),
  destroyString: exported('??1QString@@QEAA@XZ', 'void', ['pointer']),
  currentThread: exported('?currentThread@QThread@@SAPEAV1@XZ', 'pointer', []),
  topLevelWidgets: exported('?topLevelWidgets@QApplication@@SA?AV?$QList@PEAVQWidget@@@@XZ', 'pointer', ['pointer'], widgets),
  children: exported('?children@QObject@@QEBAAEBV?$QList@PEAVQObject@@@@XZ', 'pointer', ['pointer']),
  inherits: exported('?inherits@QObject@@QEBA_NPEBD@Z', 'bool', ['pointer', 'pointer']),
  disposeList: exported('?dispose@QListData@@SAXPEAUData@1@@Z', 'void', ['pointer']),
  documentFromObject: exported('??0QJsonDocument@@QEAA@AEBVQJsonObject@@@Z', 'pointer', ['pointer', 'pointer']),
  toJson: exported('?toJson@QJsonDocument@@QEBA?AVQByteArray@@W4JsonFormat@1@@Z', 'pointer', ['pointer', 'pointer', 'int']),
  destroyBytes: exported('??1QByteArray@@QEAA@XZ', 'void', ['pointer']),
  destroyDocument: exported('??1QJsonDocument@@QEAA@XZ', 'void', ['pointer']),
  destroyObject: exported('??1QJsonObject@@QEAA@XZ', 'void', ['pointer']),
  bytesFromText: exported('??0QByteArray@@QEAA@PEBDH@Z', 'pointer', ['pointer', 'pointer', 'int']),
  parseJson: exported('?fromJson@QJsonDocument@@SA?AV1@AEBVQByteArray@@PEAUQJsonParseError@@@Z', 'pointer', ['pointer', 'pointer', 'pointer']),
  documentObject: exported('?object@QJsonDocument@@QEBA?AVQJsonObject@@XZ', 'pointer', ['pointer', 'pointer']),
  indexOfMethod: exported('?indexOfMethod@QMetaObject@@QEBAHPEBD@Z', 'int', ['pointer', 'pointer']),
  invoke: exported('?invokeMethod@QMetaObject@@SA_NPEAVQObject@@PEBDW4ConnectionType@Qt@@VQGenericReturnArgument@@VQGenericArgument@@444444444@Z', 'bool', ['pointer', 'pointer', 'int', ...Array(11).fill('pointer')])
};

const native = {
  manager: nativeEntry(0x789930, 'pointer', []),
  coordinate: nativeEntry(0x7898c0, 'pointer', ['pointer']),
  paths: nativeEntry(0xd33390, 'pointer', ['pointer', 'pointer']),
  toJson: nativeEntry(0xb61660, 'pointer', ['pointer', 'pointer']),
  fromJson: nativeEntry(0xb5f460, 'void', ['pointer', 'pointer']),
  create: nativeEntry(0x8d26c0, 'void', ['pointer', 'int', 'pointer']),
  clearGenerated:nativeEntry(0xd7b930,'void',['pointer','pointer']),
  setPathState: nativeEntry(0xb61460, 'void', ['pointer', 'pointer']),
  importFile: nativeEntry(0xd98200, 'void', ['pointer', 'pointer']),
  markDirty: nativeEntry(0x78dd50, 'void', ['pointer', 'pointer']),
  sceneManager: nativeEntry(0xd92b30, 'pointer', ['pointer']),
  showLayer: nativeEntry(0x7e5fc0, 'void', ['pointer', 'pointer', 'pointer', 'pointer'])
};

// Qt's inline refcount destructor must stay atomic if a worker shares a list.
// win64: lock dec dword [rcx]; sete al; movzx eax, al; ret.
const referenceCode = Memory.alloc(Process.pageSize);
Memory.patchCode(referenceCode, 10, pointer => pointer.writeByteArray(
  [0xf0, 0xff, 0x09, 0x0f, 0x94, 0xc0, 0x0f, 0xb6, 0xc0, 0xc3]));
Memory.protect(referenceCode, Process.pageSize, 'r-x');
const decrementReference = new NativeFunction(referenceCode, 'int', ['pointer']);

main();
