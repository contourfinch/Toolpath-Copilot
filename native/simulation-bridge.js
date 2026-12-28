// Appended to bridge.js. Native simulation state and ordinary Qt preview exit.
let simulationPathIds=null,simulationPathFrames=null;
let simulationGeneration=0,simulationObservedSession=null,simulationFinishedObservation=null,simulationObserver=null;
function startSimulation(request,queued=false) {
  const ids = request?.path_ids;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || !ids.every(id => typeof id === 'string')) {
    throw new Error('path_ids must contain distinct toolpath IDs in machining order');
  }
  const status = readStatus();
  const selection=resolveSimulationSelection(status,ids);
  validateSimulationSelection(status,selection);
  const paths=selection.entries.map(entry=>entry.path);
  assertPreviewToolNumbers(paths);
  const outputs=readToolpathGeometries(selection.entries);
  if(outputs.length!==ids.length||outputs.some(o=>!o.generated_geometry_present))throw new Error('Simulation requires owned nonempty generated output; inspect list_toolpaths and recalculate only missing paths');
  if (readSimulationState().active) exitSimulation();
  if(queued)setSimulationStartupStage('preview_prepare_view');
  restoreSimulationPreviewOptions();
  prepareSimulationPreview(request,paths);
  observeSimulationCompletion();
  simulationGeneration++;simulationObservedSession=null;simulationFinishedObservation=null;
  // The preview backend consumes load/seek work during viewport rendering.
  // An occluded/minimized Studio can otherwise leave these flags pending.
  const window=ptr(status.mainWindow);
  if(queued)showProjectView();
  exported('?showNormal@QWidget@@QEAAXXZ','void',['pointer'],widgets)(window);
  exported('?raise@QWidget@@QEAAXXZ','void',['pointer'],widgets)(window);
  exported('?activateWindow@QWidget@@QEAAXXZ','void',['pointer'],widgets)(window);
  if(queued)setSimulationStartupStage('preview_prepare_paths');
  const list = Memory.alloc(16);
  if(status.project.machining_mode==='rotary')
    new NativeFunction(studio.base.add(0x8cda90),'pointer',['pointer','pointer'],{exceptions:'propagate'})(ptr(status.controller),list);
  else native.paths(native.coordinate(native.manager()), list);
  try {
    const frames=orderSimulationPathList(list,selection.entries,status.project.machining_mode==='rotary');
    if(queued){activeSimulationStart.paths=paths;queueSimulationDispatch(ptr(status.designArea),list);}
    else invokeSimulationMethod(ptr(status.designArea), 'sltPreviewPath', list, 'QList<Paths*>');
    simulationPathIds=ids.slice();simulationPathFrames=frames;
    if(!queued)configureSimulationPreview(request,paths);
  } finally { releaseList(list); }
  return {ok: true, path_ids: ids, state: readSimulationState()};
}

function resolveSimulationSelection(status,ids){
  const setups=status.project.machining_mode==='rotary'?readSetups().setups:[{key:activeSetupKey(),paths:status.paths}];
  const all=setups.flatMap(setup=>setup.paths.map(path=>({path,key:setup.key})));
  const entries=ids.map(id=>{
    const matches=all.filter(entry=>entry.path.id===id);
    if(matches.length!==1||matches[0].path.emPathState!==1)throw new Error(`Toolpath must be uniquely owned and successfully calculated before simulation: ${id}`);
    return matches[0];
  });
  return {setups,entries};
}

function validateSimulationSelection(status,{setups,entries}){
  if(status.project.machining_mode!=='rotary')return;
  const cardinal=[0,1,2,3],indexed=cardinal.every(key=>setups.some(setup=>setup.key===key));
  if(status.project.stock_shape!=='cylindrical'||entries.some(({path,key})=>!cardinal.includes(key)||
      ![0,1,2,6,7,10,11].includes(path.type)||(path.type===11?key!==0:!indexed)))
    throw new Error('Rotary preview requires cylindrical stock, carving in coordinate0, and supported fixed-axis operations in enabled cardinal indexed setups');
}

function orderSimulationPathList(list,entries,rotary){
  const available=new Map();
  for(const pointer of readList(list)){
    const path=readPath(pointer);
    if(available.has(path.id))throw new Error('Native preview list contains duplicate operation IDs');
    available.set(path.id,{pointer,path});
  }
  const selected=entries.map(({path,key})=>{
    const item=available.get(path.id);
    if(!item)throw new Error(`Native preview list omitted requested operation: ${path.id}`);
    if(rotary&&item.path.dPathAngle!==rotaryIndexedAngle(key))throw new Error(`Native indexed angle did not match coordinate for operation: ${path.id}`);
    return {...item,key};
  });
  let data=list.readPointer();
  // The slot copies/releases the list; keep detached native Qt-owned storage.
  if(data.readS32()!==1){
    new NativeFunction(studio.base.add(0x77d200),'void',['pointer','int'],{exceptions:'propagate'})(list,data.add(4).readS32());
    data=list.readPointer();
  }
  if(data.readS32()!==1)throw new Error('Could not detach native preview path list');
  const begin=data.add(8).readS32(),end=data.add(12).readS32();
  if(entries.length>end-begin)throw new Error('Preview selection exceeds native path list');
  selected.forEach((item,index)=>data.add(16+(begin+index)*8).writePointer(item.pointer));
  data.add(12).writeS32(begin+selected.length);
  return rotary?selected.map(({path,key})=>({id:path.id,coordinate_key:key,angle_deg:path.dPathAngle,motion_mode:path.type===11?'continuous_rotary':'indexed'})):null;
}

function seekSimulation(request) {
  if (!Number.isFinite(request?.fraction) || request.fraction < 0 || request.fraction > 1) throw new Error('fraction must be between zero and one');
  const before = readSimulationState();
  if (!before.active || !before.playback) throw new Error('No active native simulation');
  if (!before.engine?.running) throw new Error('Start playback and wait for engine.running before seeking');
  const slider = ptr(readStatus().designArea).add(0xc0).readPointer();
  const value = Math.round(before.playback.minimum + request.fraction * (before.playback.maximum - before.playback.minimum));
  exported('?setValue@QAbstractSlider@@QEAAXH@Z', 'void', ['pointer', 'int'], widgets)(slider, value);
  const argument = Memory.alloc(4).writeS32(value);
  invokeSimulationMethod(slider, 'sliderMoved', argument, 'int');
  return {ok: true, requested_fraction: request.fraction, state: readSimulationState(), note: 'Playback position alone does not prove stock calculation has finished; inspect engine.finished and capture a later frame.'};
}

function setSimulationPlaying(request) {
  if (typeof request?.playing !== 'boolean') throw new Error('playing must be boolean');
  const before = readSimulationState();
  if (!before.active || !before.engine) throw new Error('No active native simulation');
  if (request.speed !== undefined) {
    const index = [1,5,10,20].indexOf(request.speed);
    if (index < 0) throw new Error('Unsupported simulation speed');
    const group = ptr(readStatus().designArea).add(0xc8).readPointer();
    const button = exported('?button@QButtonGroup@@QEBAPEAVQAbstractButton@@H@Z','pointer',['pointer','int'],widgets)(group,index);
    if (button.isNull()) throw new Error('Missing native speed button');
    exported('?click@QAbstractButton@@QEAAXXZ','void',['pointer'],widgets)(button);
  }
  const current=request.speed===undefined?before:readSimulationState();
  if(!current.active||!current.engine)throw new Error('Preview session changed while setting playback speed; inspect simulation_status');
  if (current.engine.running !== request.playing) {
    const button = ptr(readStatus().designArea).add(0xd8).readPointer();
    if (button.isNull() || !qt.inherits(button, Memory.allocUtf8String('QAbstractButton'))) throw new Error('Missing native playback button');
    exported('?click@QAbstractButton@@QEAAXXZ', 'void', ['pointer'], widgets)(button);
  }
  return {ok: true, requested_playing: request.playing, state: readSimulationState()};
}

function invokeSimulationMethod(object, name, data, type, connection=1) {
  const empty = Memory.alloc(16); empty.writeByteArray(new Uint8Array(16));
  const typeName = Memory.allocUtf8String(type), methodName = Memory.allocUtf8String(name);
  const argument = Memory.alloc(16); argument.writePointer(data); argument.add(8).writePointer(typeName);
  if (!qt.invoke(object, methodName, connection, empty, argument, ...Array(9).fill(empty))) throw new Error(`Studio declined native simulation method ${name}`);
}

function readSimulationState() {
  const area = ptr(readStatus().designArea);
  const active = area.add(0x179).readU8() !== 0;
  const slider = area.add(0xc0).readPointer();
  let playback = null;
  if (!slider.isNull() && qt.inherits(slider, Memory.allocUtf8String('QAbstractSlider'))) {
    const get = name => exported(`?${name}@QAbstractSlider@@QEBAHXZ`, 'int', ['pointer'], widgets)(slider);
    playback = {value: get('value'), minimum: get('minimum'), maximum: get('maximum')};
  }
  const view = native.sceneManager(ptr(0)).readPointer();
  const renderer = view.add(0x100).readPointer();
  const backend = renderer.isNull() ? ptr(0) : renderer.add(0x2c0).readPointer();
  let engine = null;
  if (!backend.isNull()) {
    const implementation = backend.readPointer(), session = implementation.add(0x88).readPointer();
    engine = {pending_load: implementation.add(0x3cb).readU8() !== 0, session_present: !session.isNull(),
      pending_seek:implementation.add(0x440).readU8()!==0,requested_fraction:implementation.add(0x444).readFloat(),
      running: implementation.add(0x380).readU8() !== 0 && implementation.add(0x381).readU8() === 0 && implementation.add(0x382).readU8() === 0};
    if (!session.isNull()) {
      if(active)observeSimulationCompletion();
      if(active)simulationObservedSession=session.toString();
      const dexel = Process.getModuleByName('dexeltool.dll');
      engine.finished = !!exported('?IsFinished@DexelMillingSession@dexeltool@@QEBA_NXZ', 'bool', ['pointer'], dexel)(session);
      engine.paused = !!exported('?IsPaused@DexelMillingSession@dexeltool@@QEBA_NXZ', 'bool', ['pointer'], dexel)(session);
    }
  }
  return {active, playback, engine, path_ids:active?simulationPathIds:null,
    ...(typeof simulationStockSummary==='function'?{native_stock:simulationStockSummary()}:{}),
    ...(active&&simulationPathFrames?{path_frames:simulationPathFrames}:{}),
    ...(active&&simulationPreviewOptions?{preview_options:simulationPreviewOptions}:{}),
    ...(active&&simulationFinishedObservation?{completion_evidence:{native_finished_observation:simulationFinishedObservation}}:{}),
    source: 'native Studio preview and DexelMillingSession'};
}

function observeSimulationCompletion(){
  if(simulationObserver)return;
  const module=Process.findModuleByName('dexeltool.dll');
  if(!module)return;
  const address=module.getExportByName('?IsFinished@DexelMillingSession@dexeltool@@QEBA_NXZ');
  simulationObserver=Interceptor.attach(address,{
    onEnter(args){this.session=args[0].toString();this.generation=simulationGeneration;},
    onLeave(value){recordSimulationCompletion(this.session,this.generation,(value.toUInt32()&0xff)!==0);}
  });
}

function recordSimulationCompletion(session,generation,finished){
  if(finished&&session===simulationObservedSession&&generation===simulationGeneration&&simulationPathIds)
    simulationFinishedObservation={finished:true,generation,path_ids:simulationPathIds.slice(),observed_at_ms:Date.now(),basis:'Observed native DexelMillingSession::IsFinished return for the active preview session'};
}

function disposeSimulationObserver(){
  if(simulationObserver)simulationObserver.detach();
  simulationObserver=null;simulationObservedSession=null;simulationFinishedObservation=null;
}

function setSimulationDisplay(request){
  const state=readSimulationState();
  if(!state.active)throw new Error('Open Preview before changing its display');
  if(state.engine?.pending_load)throw new Error('Wait for Preview loading before changing display; loading resets renderer options');
  const names={material:'checkBox__show_material',model:'checkBox_display_model',tool:'checkBox__show_tool',toolpaths:'checkBox_show_toolpath_line',texture:'checkBox_Texture'};
  const entries=Object.entries(request);
  if(!entries.length||entries.some(([key,value])=>!(key in names)||typeof value!=='boolean'))throw new Error('Choose boolean preview display options');
  const area=ptr(readStatus().designArea);
  const controls=Object.entries(names).map(([key,name])=>{
    const found=findNamedQtObjects(area,name);
    if(found.length!==1||!qt.inherits(found[0],Memory.allocUtf8String('QCheckBox')))throw new Error('Unsupported preview display controls');
    return [key,found[0]];
  });
  const checked=exported('?isChecked@QAbstractButton@@QEBA_NXZ','bool',['pointer'],widgets);
  // Studio connects renderer updates to clicked, not only the checked property.
  const click=exported('?click@QAbstractButton@@QEAAXXZ','void',['pointer'],widgets);
  const before=Object.fromEntries(controls.map(([key,control])=>[key,!!checked(control)]));
  for(const [key,control] of controls)if(request[key]!==undefined&&!!checked(control)!==request[key])click(control);
  const display=Object.fromEntries(controls.map(([key,control])=>[key,!!checked(control)]));
  if(entries.some(([key,value])=>display[key]!==value))throw new Error('Preview display did not update');
  return {ok:true,before,display,display_only:true};
}

function exitSimulation() {
  const before = readSimulationState();
  if (before.active) {
    const empty = Memory.alloc(16); empty.writeByteArray(new Uint8Array(16));
    const methodName = Memory.allocUtf8String('sltExitPreview');
    if (!qt.invoke(ptr(readStatus().designArea), methodName, 1, ...Array(11).fill(empty))) {
      throw new Error('Studio declined native simulation exit');
    }
  }
  const after = readSimulationState();
  if (after.active) throw new Error('Studio remained in simulation preview');
  simulationPathIds=null;simulationPathFrames=null;
  restoreSimulationPreviewOptions();
  simulationObservedSession=null;simulationFinishedObservation=null;
  return {ok: true, before, after};
}
