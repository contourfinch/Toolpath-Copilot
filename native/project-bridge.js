// Appended to bridge.js. Native offsets are for the SHA-256 pinned by its host.
// Direct creation requires an empty document; replacement first verifies a backup.
function resetProjectAfterBackup(request) {
  const before = readStatus();
  const normalize = value => value.replace(/\\/g, '/').toLowerCase();
  if (!request.backup_path || before.coordinate !== request.expected_coordinate ||
      normalize(before.project.path) !== normalize(request.backup_path)) {
    throw new Error('Project replacement requires a fresh verified backup of the current document');
  }
  if (readSimulationState().active) exitSimulation();
  showProjectView();
  // Same close/reset preparation used by MainWindow::on_actionNew_triggered.
  const isDirty = new NativeFunction(studio.base.add(0x789b40), 'bool', ['pointer'], {exceptions:'propagate'});
  if (isDirty(native.manager())) throw new Error('Document changed after backup; replacement cancelled');
  const prepare = new NativeFunction(studio.base.add(0x75d700), 'bool', ['pointer'], {exceptions:'propagate'});
  // Old rows must not survive record reset and later clear newly loaded meshes.
  populateNativePathList(ptr(before.controller),true);
  let prepared=false;
  try {prepared=prepare(ptr(before.mainWindow));}
  finally {if(!prepared&&readStatus().coordinate!=='0x0')populateNativePathList(ptr(readStatus().controller),false);}
  if (!prepared) throw new Error('Studio declined native document reset; backup remains available');
  const after = readStatus();
  if (after.coordinate !== '0x0' || after.paths.length || readModels().models.length || readLayers().layers.length) {
    throw new Error('Native reset did not produce an empty document; inspect Studio before retrying');
  }
  clearRetiredSceneAfterReset();
  return {ok:true,backup_path:request.backup_path,previous_project:before.project};
}

function openProject(request) {
  const status=readStatus();
  if(status.coordinate!=='0x0'||status.paths.length||readModels().models.length)throw new Error('Open project requires empty Studio startup; save the current document first');
  const homes=findNamedQtObjects(ptr(status.mainWindow),'widgetHome').filter(p=>qt.inherits(p,Memory.allocUtf8String('HomeWidget')));
  if(homes.length!==1)throw new Error('Could not identify native project-open signal');
  const text=makeQString(request.path),empty=Memory.alloc(16),argument=Memory.alloc(16),type=Memory.allocUtf8String('QString');
  empty.writeByteArray(new Uint8Array(16));argument.writePointer(text);argument.add(8).writePointer(type);
  try{
    if(!qt.invoke(homes[0],Memory.allocUtf8String('sigOpenPrjFilePath'),1,empty,argument,...Array(9).fill(empty)))throw new Error('Studio declined project open');
    let after=readStatus();
    if(after.coordinate==='0x0')return {ok:false,project:after.project,path_count:after.paths.length};
    if(String(after.project.path).replace(/\\/g,'/').toLowerCase()!==String(request.path).replace(/\\/g,'/').toLowerCase())
      throw new Error('Native project open did not finish loading the requested document');
    const repairs=normalizeLoadedRotaryDepths();
    after=readStatus();
    return {ok:true,project:after.project,path_count:after.paths.length,
      ...(repairs.length?{rotary_depth_repairs:repairs}:{})};
  }finally{qt.destroyString(text);}
}

// The pinned loader subtracts cylindrical radius from saved type11 depths. The
// bridge's type11 API and archive metadata use nonnegative radial removal depths.
// Repair only the proven, wholly negative interval, never repeated wrapping.
function normalizeLoadedRotaryDepths() {
  const status=readStatus();
  if(status.project?.machining_mode!=='rotary')return [];
  const before=readSetups(),changes=planLoadedRotaryDepthRepairs(status.project,before.setups);
  if(!changes.length)return [];
  if(readSimulationState().active)throw new Error('Exit Preview before repairing loaded rotary depth metadata');
  const entries=before.setups.flatMap(setup=>setup.paths.map(path=>({path,key:setup.key})));
  const geometry=readToolpathGeometries(entries),manager=native.manager();
  const wasDirty=nativeEntry(0x789b40,'bool',['pointer'])(manager),attempted=[];
  try {
    for(const change of changes){
      const original=entries.find(entry=>entry.path.id===change.operation_id).path;
      const value=JSON.parse(JSON.stringify(original));
      Object.assign(value.depth,change.depth_after);
      attempted.push(original);
      writePath(locateSetupPath(original.id),value);
    }
    verifyRotaryDepthRepair(before,changes,geometry,status.coordinate);
  }catch(error){
    try {
      for(const path of attempted)writePath(locateSetupPath(path.id),path);
      verifyRotaryDepthRepair(before,[],geometry,status.coordinate);
      native.markDirty(manager,Memory.alloc(1).writeU8(wasDirty?1:0));
    }catch(rollback){throw new Error(`Rotary depth repair failed and preservation could not be verified: ${error.message}; ${rollback.message}. Reopen the original backup before saving`);}
    throw new Error(`Rotary depth repair cancelled; original operation metadata restored: ${error.message}`);
  }
  native.markDirty(manager,Memory.alloc(1).writeU8(1));
  return changes;
}

function planLoadedRotaryDepthRepairs(project,setups) {
  const entries=setups.flatMap(setup=>setup.paths.map(path=>({path,key:setup.key}))),changes=[];
  if(!entries.some(entry=>entry.path.type===11))return changes;
  const radius=project.stock_diameter_mm/2;
  if(project.stock_shape!=='cylindrical'||project.origin_mode!==11||!Number.isFinite(project.stock_diameter_mm)||radius<=0)
    throw new Error('Cannot establish canonical type11 rotary depth metadata without cylindrical stock and origin11');
  if(new Set(entries.map(entry=>entry.path.id)).size!==entries.length)throw new Error('Ambiguous operation IDs in rotary coordinates');
  for(const {path,key} of entries){
    if(path.type!==11)continue;
    const start=path.depth?.startDepth,end=path.depth?.endDepth;
    // Studio's own automatic-depth rotary paths store this opaque sentinel.
    // Preserve it byte-for-byte; it is not a numeric depth to radius-shift.
    if(key===0&&start===-radius&&end===-9.255963134931783e+61&&path.depth?.enablelastlayer===true)continue;
    if(key!==0||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)
      throw new Error(`Ambiguous type11 rotary depth metadata for ${path.id}; inspect the original project before saving`);
    if(start>=0&&end<=radius)continue;
    if(start<0&&start>=-radius&&end<=0){
      changes.push({operation_id:path.id,setup_key:key,depth_before:{startDepth:start,endDepth:end},
        depth_after:{startDepth:start+radius,endDepth:end+radius},reason:'loaded_axis_shift_to_canonical_radial'});
      continue;
    }
    throw new Error(`Unsupported type11 rotary depth interval for ${path.id}; refusing repeated radius shifts or mixed depth frames`);
  }
  return changes;
}

function verifyRotaryDepthRepair(before,changes,geometry,coordinate) {
  const after=readSetups();
  const snapshot=(setups,repairs)=>setups.map(setup=>({key:setup.key,active:setup.active,paths:setup.paths.map(path=>{
    const change=repairs.find(item=>item.operation_id===path.id);
    return change?{...path,depth:{...path.depth,...change.depth_after}}:path;
  })}));
  if(readStatus().coordinate!==coordinate||JSON.stringify(snapshot(before.setups,changes))!==JSON.stringify(snapshot(after.setups,[])))
    throw new Error('Operation state, selection or output references changed during rotary depth repair');
  const entries=after.setups.flatMap(setup=>setup.paths.map(path=>({path,key:setup.key})));
  if(JSON.stringify(geometry)!==JSON.stringify(readToolpathGeometries(entries)))
    throw new Error('Owned generated geometry changed during rotary depth repair');
}

function showToolpathList() {
  const status = readStatus();
  if (status.coordinate === '0x0') throw new Error('Open a project first');
  const lists = findNamedQtObjects(ptr(status.designArea), 'PathListWidget');
  if (lists.length !== 1) throw new Error('Could not identify the native toolpath list');
  const parent = exported('?parentWidget@QWidget@@QEBAPEAV1@XZ', 'pointer', ['pointer'], widgets)(lists[0]);
  if (!qt.inherits(parent, Memory.allocUtf8String('QStackedWidget'))) throw new Error('Unsupported toolpath panel layout');
  const indexOf = exported('?indexOf@QStackedWidget@@QEBAHPEAVQWidget@@@Z', 'int', ['pointer', 'pointer'], widgets);
  const index = indexOf(parent, lists[0]);
  if (index < 0) throw new Error('Toolpath list is not a stack page');
  exported('?setCurrentIndex@QStackedWidget@@QEAAXH@Z', 'void', ['pointer', 'int'], widgets)(parent, index);
  refreshSetupSelector();
  native.manager().add(0x18 + 0x8d).writeU8(0);
  native.markDirty(native.manager(), Memory.alloc(1).writeU8(1));
  const current = exported('?currentIndex@QStackedWidget@@QEBAHXZ', 'int', ['pointer'], widgets)(parent);
  return {ok: current === index, view: 'toolpath_list', path_count: status.paths.length, saved: false};
}

function configureStock(request) {
  const dimensions=stockDimensions(request);
  if(readSimulationState().active)throw new Error('Exit Preview before configuring stock');
  if(readStatus().coordinate==='0x0')throw new Error('Open or create a project before configuring stock');
  if (readSetups().setups.some(setup=>setup.paths.length)) throw new Error('Configure stock before creating toolpaths in any setup');
  return applyStockDimensions(dimensions);
}

function stockDimensions(request) {
  const shape=request?.shape??'rectangular';
  if(!['rectangular','cylindrical'].includes(shape))throw new Error('Unsupported stock shape');
  const keys=shape==='cylindrical'?['length','diameter']:['length','width','height'];
  if(!request||!keys.every(key=>Number.isFinite(request[key])&&request[key]>0&&request[key]<=1000))
    throw new Error('Stock dimensions must be finite positive mm values up to 1000');
  return shape==='cylindrical'?{shape,length:request.length,width:request.diameter,height:request.diameter,diameter:request.diameter,code:0}:
    {shape,length:request.length,width:request.width,height:request.height,code:1};
}

function applyStockDimensions(request) {
  const before=readStatus(),setup = findNamedQtObjects(ptr(before.mainWindow), 'pageStockWgt');
  if (setup.length !== 1) throw new Error('Expected Studio stock setup widget');
  const shapes=findNamedQtObjects(setup[0],'cmbShape');
  if(shapes.length!==1||!qt.inherits(shapes[0],Memory.allocUtf8String('QComboBox')))throw new Error('Unsupported stock shape control');
  const names=request.code===0?['dspbLength','dspbDiameter']:['dspbLength','dspbWidth','dspbHeight'];
  const controls = names.map(name => {
    const matches = findNamedQtObjects(setup[0], name);
    if (matches.length !== 1) throw new Error('Ambiguous stock dimension control');
    const children = readList(qt.children(matches[0])).filter(child => qt.inherits(child, Memory.allocUtf8String('QDoubleSpinBox')));
    if (children.length !== 1) throw new Error('Unsupported stock dimension control');
    return children[0];
  });
  const set = exported('?setValue@QDoubleSpinBox@@QEAAXN@Z', 'void', ['pointer', 'double'], widgets);
  const keys=request.code===0?['length','diameter']:['length','width','height'];
  controls.forEach((control,index)=>set(control,request[keys[index]]));
  // editingFinished reads the widget's shape, which can be stale after native New.
  exported('?setCurrentIndex@QComboBox@@QEAAXH@Z','void',['pointer','int'],widgets)(shapes[0],request.code);
  invokeLifecycleSlot(setup[0],'on_cmbShape_activated',[Memory.alloc(4).writeS32(request.code)],['int']);
  const diameter=request.diameter??(Number.isFinite(before.project.stock_diameter_mm)&&before.project.stock_diameter_mm>0?before.project.stock_diameter_mm:50);
  const args=[request.length,request.width,request.height,diameter].map(v=>Memory.alloc(8).writeDouble(v));
  args.push(Memory.alloc(4).writeS32(request.code));
  invokeLifecycleSlot(ptr(before.designArea),'sltStockSizeChanged',args,['double','double','double','double','StockShapeType']);
  const actual=readStatus().project,index=exported('?currentIndex@QComboBox@@QEBAHXZ','int',['pointer'],widgets)(shapes[0]);
  const matched=request.code===0?Math.abs(actual.stock_mm.length-request.length)<0.0001&&Math.abs(actual.stock_diameter_mm-request.diameter)<0.0001:
    ['length','width','height'].every(key=>Math.abs(actual.stock_mm[key]-request[key])<0.0001);
  if(actual.stock_shape!==request.shape||index!==request.code||!matched)throw new Error('Stock shape/dimension verification failed after mutation; inspect Studio before retrying');
  return {ok:true,stock_shape:actual.stock_shape,stock_mm:actual.stock_mm,stock_diameter_mm:actual.stock_diameter_mm};
}

function findNamedQtObjects(root, wanted) {
  const getName = exported('?objectName@QObject@@QEBA?AVQString@@XZ', 'pointer', ['pointer', 'pointer']);
  const pending = [root], seen = new Set(), matches = [];
  while (pending.length) {
    const object = pending.shift();
    if (seen.has(object.toString())) continue;
    if (seen.size > 15000) throw new Error('Qt object traversal exceeded its bound');
    seen.add(object.toString());
    const name = Memory.alloc(16); getName(object, name);
    try { if (readQString(name) === wanted) matches.push(object); }
    finally { qt.destroyString(name); }
    pending.push(...readList(qt.children(object)));
  }
  return matches;
}

function createNewProject(request) {
  validateNewProject(request);
  const before = readStatus();
  if (before.coordinate !== '0x0' || before.paths.length || readLayers().layers.length) {
    throw new Error('New project creation requires Studio at its empty startup document; save the current project first');
  }
  const visible = exported('?isVisibleTo@QWidget@@QEBA_NPEBV1@@Z', 'bool', ['pointer', 'pointer'], widgets);
  if (!visible(ptr(before.mainWindow), ptr(0)) || !visible(ptr(before.designArea), ptr(0))) {
    throw new Error('Initialize a new project through Studio\'s normal Create Project dialog first; a hidden or uninitialized Design view can crash native stock creation');
  }
  const area = ptr(before.designArea);
  const context = area.add(0x30);
  const resetEntry = context.readPointer().add(8).readPointer();
  if (!resetEntry.equals(studio.base.add(0x7cd470))) throw new Error('Unexpected project-context reset method');
  const manager = native.manager();
  const project = manager.add(0x18);
  configureBlankProject(project, request);

  // The factory wrappers also create default operations. Invoke their verified
  // context reset directly so the new document has geometry and operations empty.
  const initialize = new NativeFunction(resetEntry, 'void', ['pointer', 'uint8', 'uint8', 'int'], {exceptions: 'propagate'});
  const rotary=request.machining_mode==='rotary';
  initialize(context, 1, rotary?1:0, rotary?11:2);
  enableProjectWidgets(area);
  configureStock(request.stock);
  showProjectView();
  native.markDirty(manager, Memory.alloc(1).writeU8(1));
  const after = readStatus();
  const layers = readLayers().layers;
  // Native layer-name counters survive project resets; verify emptiness, not the label.
  if (after.coordinate === '0x0' || after.paths.length || layers.length !== 1 || layers[0].id !== 0 || layers[0].type !== 1 || readObjects().objects.length ||
      after.project.machining_mode!==(rotary?'rotary':'three_axis')) {
    return {ok: false, mutation_applied: true, error: 'Blank project verification failed; do not retry automatically'};
  }
  return {ok: true, name: request.name, coordinate: after.coordinate, path_count: 0,
    stock: {...request.stock},stock_shape:after.project.stock_shape,machining_mode:after.project.machining_mode,default_layers: layers,
    origin: rotary?'native 4-axis origin, X rotary coordinate':'stock centre, top coordinate', persistence: 'live unsaved project'};
}

function showProjectView() {
  const status = readStatus();
  const getName = exported('?objectName@QObject@@QEBA?AVQString@@XZ', 'pointer', ['pointer', 'pointer']);
  const count = exported('?count@QStackedWidget@@QEBAHXZ', 'int', ['pointer'], widgets);
  const widget = exported('?widget@QStackedWidget@@QEBAPEAVQWidget@@H@Z', 'pointer', ['pointer', 'int'], widgets);
  const select = exported('?setCurrentIndex@QStackedWidget@@QEAAXH@Z', 'void', ['pointer', 'int'], widgets);
  const visible = exported('?isVisibleTo@QWidget@@QEBA_NPEBV1@@Z', 'bool', ['pointer', 'pointer'], widgets);
  const show = exported('?showNormal@QWidget@@QEAAXXZ', 'void', ['pointer'], widgets);
  const pending = [ptr(status.mainWindow)], seen = new Set();
  let found = false;
  while (pending.length && !found) {
    const object = pending.shift();
    if (seen.has(object.toString())) continue;
    if (seen.size > 15000) throw new Error('Project view traversal bound exceeded');
    seen.add(object.toString());
    if (qt.inherits(object, Memory.allocUtf8String('QStackedWidget'))) {
      for (let i = 0; i < count(object); i++) {
        const name = Memory.alloc(16);
        getName(widget(object, i), name);
        try {
          if (readQString(name) === 'widgetDesign') { select(object, i); found = true; break; }
        } finally { qt.destroyString(name); }
      }
    }
    if (!found) pending.push(...readList(qt.children(object)));
  }
  if (!found) throw new Error('Could not locate Studio Design view');
  show(ptr(status.mainWindow));
  if (!visible(ptr(status.designArea), ptr(0))) throw new Error('Studio Design view is not visible; preview capture would wait indefinitely');
}

function validateNewProject(request) {
  if (!request || typeof request.name !== 'string' || !request.name.trim() ||
      request.name.length > 100 || /[\x00-\x1f]/.test(request.name)) {
    throw new Error('A project name of 1–100 characters is required');
  }
  const dimensions=stockDimensions(request.stock);
  if(!['three_axis','rotary'].includes(request.machining_mode??'three_axis'))throw new Error('Unsupported machining mode');
  if(request.machining_mode==='rotary'&&dimensions.shape!=='cylindrical')throw new Error('Rotary projects require cylindrical stock');
}

function configureBlankProject(project, request) {
  const rotary=request.machining_mode==='rotary',stock=stockDimensions(request.stock);
  const assign = exported('??4QString@@QEAAAEAV0@AEBV0@@Z', 'pointer', ['pointer', 'pointer']);
  const name = makeQString(request.name);
  try { assign(project, name); } finally { qt.destroyString(name); }
  const emptyPath = makeQString('');
  try { assign(native.manager().add(0x10), emptyPath); } finally { qt.destroyString(emptyPath); }
  // These offsets are corroborated by the native project/stock writers and
  // factory initializer. Set them before reset so Studio builds the matching stock.
  project.add(0x8c).writeU8(rotary?1:0);
  project.add(0x8d).writeU8(1);
  project.add(0xa0).writeS32(rotary?40:0);
  project.add(0xc0).writeS32(0);
  project.add(0xc4).writeS32(rotary?11:2);
  project.add(0xd0).writeS32(stock.code);
  project.add(0xd8).writeDouble(stock.length);
  project.add(0xe0).writeDouble(stock.width);
  project.add(0xe8).writeDouble(stock.height);
  if(stock.code===0)project.add(0xf0).writeDouble(stock.diameter);
  project.add(0x2a4).writeS32(0);
}

function enableProjectWidgets(area) {
  const enabled = exported('?setEnabled@QWidget@@QEAAX_N@Z', 'void', ['pointer', 'uint8'], widgets);
  const show = exported('?show@QWidget@@QEAAXXZ', 'void', ['pointer'], widgets);
  const ready = new NativeFunction(studio.base.add(0x78dd40), 'void', ['pointer', 'pointer']);
  ready(native.manager(), Memory.alloc(1).writeU8(1));
  enabled(area.add(0xb0).readPointer(), 1);
  const ui = area.add(0x38).readPointer();
  show(ui.add(0xb8).readPointer());
  show(ui.add(0xc8).readPointer());
}
