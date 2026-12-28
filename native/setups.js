// Coordinate map and edit slots are tied to the pinned build.
function readSetups(request = {}) {
  request ??= {};
  const status = readStatus(), active = native.coordinate(native.manager()), entries=readCoordinateEntries();
  const rotary=status.project.machining_mode==='rotary',indexed=rotary&&entries.length>1;
  const result = {active_side:null, setups:entries.map(entry => {
    const list = Memory.alloc(16), paths = [];
    native.paths(entry.pointer, list);
    try { for (const object of readList(list)) paths.push(readPath(object)); }
    finally { releaseList(list); }
    const angle=rotaryIndexedAngle(entry.key);
    return {side:rotary?(indexed&&angle!==null?`rotary_${angle}`:entry.key===0?'rotary':`unsupported_${entry.key}`):entry.key === 0 ? 'top' : entry.key === 1 ? 'bottom' : `unsupported_${entry.key}`,
      key:entry.key, active:entry.pointer.equals(active), operation_ids:paths.map(p => p.id), paths,
      ...(rotary?{angle_deg:angle,dynamic_rotation_operation_ids:paths.filter(path=>path.type===11).map(path=>path.id)}:{}),
      ...(rotary?{stock_radius_mm:status.project.stock_shape==='cylindrical'&&Number.isFinite(status.project.stock_diameter_mm)?status.project.stock_diameter_mm/2:null}:{}),
      world_to_setup_matrix_column_major:rotary&&!indexed?null:setupFrameMatrix(entry.key,rotary?'rotary':'three_axis')};
  }), stock_mm:status.project.stock_mm};
  result.active_side=result.setups.find(s=>s.active)?.side??null;
  if(request.include_geometry){
    const entries=result.setups.flatMap(s=>s.paths.map(path=>({path,key:s.key})));
    const geometry=readToolpathGeometries(entries);
    entries.forEach(({path},i)=>{
      path.generated_geometry=geometry[i];
      if(path.emPathState===1&&geometry[i].generated_geometry_present)
        path.motion_review=reviewGeneratedMotion(path,geometry[i],result.stock_mm.height,rotary);
      if(!rotary&&path.type===7&&path.depth?.endDepth>result.stock_mm.height)
        geometry[i].breakthrough=checkBreakthroughDepth(geometry[i],result.stock_mm.height,path);
    });
  }
  return result;
}

function readCoordinateEntries() {
  const head = native.manager().add(0x18 + 0x288).readPointer(), entries = [], seen = new Set();
  visit(head.add(8).readPointer());
  return entries;
  function visit(node) {
    if (node.equals(head) || node.add(0x19).readU8()) return;
    if (seen.has(node.toString()) || seen.size >= 16) throw new Error('Unsupported coordinate tree');
    seen.add(node.toString()); visit(node.readPointer());
    entries.push({key:node.add(0x20).readS32(),pointer:node.add(0x28).readPointer()});
    visit(node.add(0x10).readPointer());
  }
}

function rotaryIndexedAngle(key) {
  return [0,180,270,90][key]??null;
}

function setupMachiningMode() {
  if(typeof native!=='undefined'&&typeof native.manager==='function'){
    const manager=native.manager();
    if(manager&&typeof manager.add==='function')return manager.add(0x18+0x8c).readU8()?'rotary':'three_axis';
  }
  return typeof readStatus==='function'?readStatus().project?.machining_mode??'three_axis':'three_axis';
}

function setupFrameMatrix(key,mode=setupMachiningMode()) {
  if(mode==='rotary'){
    const frames=[
      [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1],
      [1,0,0,0, 0,-1,0,0, 0,0,-1,0, 0,0,0,1],
      [1,0,0,0, 0,0,-1,0, 0,1,0,0, 0,0,0,1],
      [1,0,0,0, 0,0,1,0, 0,-1,0,0, 0,0,0,1]
    ];
    return frames[key]??null;
  }
  if (![0,1].includes(key)) return null;
  const sign = key === 1 ? -1 : 1;
  return [sign,0,0,0, 0,1,0,0, 0,0,sign,0, 0,0,0,1];
}

function enableRotaryIndexedSetups(request) {
  const status=checkPathMutationBackup(request),before=readSetups();
  assertRotaryIndexedProject(status);
  if(before.setups.some(setup=>rotaryIndexedAngle(setup.key)===null)||!before.setups.some(setup=>setup.key===0))
    throw new Error('Only native cardinal rotary coordinates are supported');
  if(before.setups.length<4){
    preparePathMutation();
    const args=[1,1,1,1].map(value=>Memory.alloc(1).writeU8(value));
    args.push(Memory.alloc(4).writeS32(11),Memory.alloc(1).writeU8(1));
    new NativeFunction(studio.base.add(0x7de140),'void',Array(7).fill('pointer'),{exceptions:'propagate'})(ptr(status.designArea),...args);
  }
  const after=readSetups();
  if(![0,1,2,3].every(key=>after.setups.some(setup=>setup.key===key))||
      before.setups.some(setup=>JSON.stringify(setupPathPreservationState(setup))!==JSON.stringify(setupPathPreservationState(after.setups.find(item=>item.key===setup.key)))))
    throw new Error('Indexed setup enablement did not preserve operations; inspect backup before retrying');
  assertRotaryIndexedProject(readStatus());
  return after;
}

function assertRotaryIndexedProject(status) {
  if(status.project.machining_mode!=='rotary'||status.project.stock_shape!=='cylindrical'||status.project.origin_mode!==11)
    throw new Error('Indexed setups require native rotary mode, cylindrical stock and origin11');
}

function setupPathPreservationState(setup) {
  return setup?.paths.map(path=>({id:path.id,state:path.emPathState,outputs:path.gcodemeshuuidmap,
    meshes:path.selectedmeshes,faces:path.stepmesh_face_selection_map}));
}

function selectRotaryIndexedSetup(request) {
  if(readSimulationState().active)throw new Error('Exit Preview before switching indexed machining setups');
  const status=readStatus();
  assertRotaryIndexedProject(status);
  const angle=request?.angle_deg;
  if(![0,90,180,270].includes(angle))throw new Error('Indexed angle must be 0, 90, 180 or 270 degrees');
  const before=readSetups(),setup=before.setups.find(item=>rotaryIndexedAngle(item.key)===angle);
  if(!setup)throw new Error('Requested indexed coordinate is not enabled');
  if(!setup.active)new NativeFunction(studio.base.add(0x8d47e0),'void',['pointer','int'],{exceptions:'propagate'})(ptr(status.controller),setup.key);
  const after=readSetups();
  if(!after.setups.some(item=>item.key===setup.key&&item.active))throw new Error('Native indexed selection failed; inspect before retrying');
  return after;
}

function selectSetup(request) {
  if (readSimulationState().active) throw new Error('Exit Preview before switching machining setups');
  const before = readSetups(), side = before.setups.find(s => s.side === request.side);
  if (!side) throw new Error('Requested machining setup is not enabled');
  refreshSetupSelector();
  if (!side.active) {
    const status = readStatus(), buttons = findNamedQtObjects(ptr(status.mainWindow), request.side === 'bottom' ? 'btnBottom' : 'btnTop');
    if (buttons.length !== 1) throw new Error('Expected one native setup selector');
    exported('?click@QAbstractButton@@QEAAXXZ','void',['pointer'],widgets)(buttons[0]);
  }
  const after = readSetups();
  if (!after.setups.some(s => s.side === request.side && s.active)) throw new Error('Native setup selection failed; inspect before retrying');
  return after;
}

function enableBottomSetup(request) {
  const status = checkPathMutationBackup(request), before = readSetups();
  if (before.setups.some(s => !['top','bottom'].includes(s.side)) || !before.setups.some(s => s.side === 'top')) throw new Error('Only existing Top/Bottom coordinates are supported');
  assertBottomSetupProject(status.project);
  if (!before.setups.some(s => s.side === 'bottom')) {
    preparePathMutation();
    const args = [1,1,0,0].map(value => Memory.alloc(1).writeU8(value));
    args.push(Memory.alloc(4).writeS32(2), Memory.alloc(1).writeU8(0));
    new NativeFunction(studio.base.add(0x7de140),'void',Array(7).fill('pointer'),{exceptions:'propagate'})(ptr(status.designArea),...args);
  }
  const after = readSetups();
  if (!after.setups.some(s => s.side === 'bottom') || before.setups.some(s => JSON.stringify(s.operation_ids) !== JSON.stringify(after.setups.find(a => a.side === s.side)?.operation_ids))) throw new Error('Setup enablement did not preserve operations; inspect backup before retrying');
  after.selector = refreshSetupSelector();
  return after;
}

function assertBottomSetupProject(project) {
  if (project.machining_mode !== 'three_axis' || project.stock_shape !== 'rectangular' ||
      ![0,30].includes(project.scheme_code) || project.origin_mode !== 2)
    throw new Error('Bottom setup requires rectangular three-axis stock, scheme 0 or 30 and top-centre origin');
}

function refreshSetupSelector() {
  const state=readStatus(),controller=ptr(state.controller),keys=new Set(readCoordinateEntries().map(entry=>entry.key));
  const controls=[['top',0,'btnTop'],['bottom',1,'btnBottom']].map(([side,key,name])=>{
    const buttons=findNamedQtObjects(controller,name);
    if(buttons.length!==1)throw new Error('Expected one native machining-side button per side');
    return {side,enabled:state.project?.machining_mode!=='rotary'&&keys.has(key),button:buttons[0]};
  });
  // The design-area slot updates coordinates but leaves KnifePathControl's buttons stale.
  const setVisible=exported('?setVisible@QWidget@@UEAAX_N@Z','void',['pointer','bool'],widgets);
  const isHidden=exported('?isHidden@QWidget@@QEBA_NXZ','bool',['pointer'],widgets);
  for(const control of controls)setVisible(control.button,control.enabled?1:0);
  const result=controls.map(({side,enabled,button})=>({side,enabled,button_hidden:!!isHidden(button)}));
  if(result.some(control=>control.button_hidden===control.enabled))throw new Error('Machining-side selector did not refresh; inspect enabled setups before retrying');
  return result;
}

function activeSetupKey() {
  const coordinate = native.coordinate(native.manager());
  const entry = readCoordinateEntries().find(e => e.pointer.equals(coordinate));
  const keys=setupMachiningMode()==='rotary'?[0,1,2,3]:[0,1];
  if (!entry || !keys.includes(entry.key)) throw new Error('Unsupported machining coordinate');
  return entry.key;
}

function locateSetupPath(id) {
  for (const entry of readCoordinateEntries()) {
    const list = Memory.alloc(16); native.paths(entry.pointer,list);
    try {
      const found=readList(list).find(object=>readPath(object).id===id);
      if(found)return found;
    } finally { releaseList(list); }
  }
  throw new Error('Unknown operation across enabled setups');
}

function modelInSetupFrame(object, key,mode=setupMachiningMode()) {
  if (!object.world_matrix_column_major) return object;
  const frame=setupFrameMatrix(key,mode);
  if(!frame)return object;
  const matrix = object.world_matrix_column_major.slice();
  for (const offset of [0,4,8,12]) matrix.splice(offset,3,...setupFramePoint(matrix.slice(offset,offset+3),frame));
  return {...object, native_world_matrix_column_major:object.world_matrix_column_major,
    world_matrix_column_major:matrix, coordinate_space:'active_setup',
    faces:object.faces?.map(face => ({...face, native_world_bounds_mm:face.world_bounds_mm,
      world_bounds_mm:boundsInSetupFrame(face.world_bounds_mm,key,mode)}))};
}

function boundsInSetupFrame(bounds, key,mode=setupMachiningMode()) {
  const frame=setupFrameMatrix(key,mode);
  if(!bounds||!frame||key===0)return bounds;
  const corners=[];
  for(const x of [bounds.min[0],bounds.max[0]])for(const y of [bounds.min[1],bounds.max[1]])for(const z of [bounds.min[2],bounds.max[2]])corners.push(setupFramePoint([x,y,z],frame));
  return {min:[0,1,2].map(axis=>Math.min(...corners.map(point=>point[axis]))),max:[0,1,2].map(axis=>Math.max(...corners.map(point=>point[axis])))};
}

function setupFramePoint(point,frame) {
  return [0,1,2].map(row=>frame[row]*point[0]+frame[row+4]*point[1]+frame[row+8]*point[2]||0);
}
