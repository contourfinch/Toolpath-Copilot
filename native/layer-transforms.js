// Native positioning of imported 2D layers; source files are never rewritten.
function readLayerTransforms(request={}){
  const state=readLayerPositionState();
  if(request.layer_ids?.some(id=>!state.layers.some(layer=>layer.id===id)))throw Error('Unknown layer ID in the active setup');
  return {...compactLayerPositionState(state),layers:state.layers.filter(layer=>!request.layer_ids||request.layer_ids.includes(layer.id))
    .map(layer=>request.detail==='full'?layer:compactPositionedLayer(layer))};
}

function readLayerPositionState(){
  const status=readStatus(),objects=readObjects({include_transform:true}).objects;
  const layers=readLayers().layers.map(layer=>{
    const members=objects.filter(object=>object.layer_id===layer.id);
    const bounds=members.length?{min:[0,1,2].map(k=>Math.min(...members.map(o=>o.bounds_mm.min[k]))),max:[0,1,2].map(k=>Math.max(...members.map(o=>o.bounds_mm.max[k])))}:null;
    return {...layer,objects:members,object_count:members.length,bounds_mm:bounds};
  });
  const other_setups=readCoordinateEntries().filter(entry=>entry.pointer.toString()!==status.coordinate).map(entry=>{
    const state=readLayers(entry.pointer);
    return {key:entry.key,layers:state.layers,objects:readObjects({include_transform:true},state).objects};
  });
  return {coordinate:status.coordinate,side:readSetups().active_side,stock_mm:status.project.stock_mm,layers,other_setups,
    models:readModels().models.length?readModelTransforms().models:[]};
}

function compactLayerPositionState(state){
  return {coordinate:state.coordinate,side:state.side,stock_mm:state.stock_mm,
    coordinate_frame:'native WORLD XY millimetres, matching list_objects; stock centre is zero; camera does not affect positioning'};
}

function compactPositionedLayer({objects,...layer}){return layer;}

function preflightLayerMove(request){
  return preflightLayerTransform({...request,kind:'move'});
}

function preflightLayerTransform(request){
  if(!Array.isArray(request.layer_ids)||!request.layer_ids.length||new Set(request.layer_ids).size!==request.layer_ids.length)
    throw Error('Choose distinct layer_ids from the active setup');
  if(request.kind==='move'&&(!Array.isArray(request.delta_mm)||request.delta_mm.length!==2||!request.delta_mm.every(v=>Number.isFinite(v)&&Math.abs(v)<=10000)))
    throw Error('delta_mm must contain finite world X/Y offsets within 10000 mm');
  if(request.kind==='mirror'&&!['x','y'].includes(request.axis))throw Error('Choose world coordinate x or y to negate about stock centre zero');
  if(!['move','mirror'].includes(request.kind))throw Error('Unknown layer transform');
  if(readSimulationState().active)throw Error('Exit Preview before positioning layers');
  const setups=readSetups();
  if(setupMachiningMode()!=='three_axis'||!['top','bottom'].includes(setups.active_side)||setups.setups.some(setup=>setup.paths.length))
    throw Error('Layer positioning requires a 3-axis Top/Bottom setup and no CAM in any setup');
  const state=readLayerPositionState();
  for(const id of request.layer_ids){
    const layer=state.layers.find(item=>item.id===id);
    if(!layer?.object_count)throw Error(`Layer ${id} is unknown or has no movable 2D objects`);
    for(const object of layer.objects)layerTransformMatrix(object.world_matrix_column_major,request);
  }
  if(request.kind==='mirror')readLayerMirrorControls();
  return {state,fingerprint:JSON.stringify(state)};
}

function moveLayers(request){
  return transformLayers({...request,kind:'move'});
}

function transformLayers(request){
  const status=checkPathMutationBackup({...request,expected_path_ids:[]}),before=preflightLayerTransform(request);
  if(before.fingerprint!==request.expected_fingerprint)throw Error('Artwork changed after preflight; transform cancelled');
  const area=ptr(status.designArea);
  try{
    const manager=selectTransformLayers(area,request.layer_ids,before.state);
    // The Bottom toolbar uses its mirrored setup X; this API accepts world XY.
    if(request.kind==='move'){
      const [x,y]=request.delta_mm,toolbarDelta=before.state.side==='bottom'?[-x,y,0]:[x,y,0];
      applyNativeSelectionTransform(area,manager,{kind:'move',delta_mm:toolbarDelta});
    }else applyNativeLayerMirror(request.axis);
    const after=readLayerPositionState();verifyLayerTransform(before.state,after,request);
    native.markDirty(native.manager(),Memory.alloc(1).writeU8(1));
    return {ok:true,backup_path:request.backup_path,...compactLayerPositionState(after),
      ...(request.kind==='move'?{delta_mm:request.delta_mm}:{axis:request.axis,pivot_world_mm:[0,0,0],reflection_applied:true}),
      before:before.state.layers.filter(l=>request.layer_ids.includes(l.id)).map(compactPositionedLayer),
      after:after.layers.filter(l=>request.layer_ids.includes(l.id)).map(compactPositionedLayer),
      registration_preserved:true,unselected_unchanged:true,saved:false,reinspect_required:true};
  }catch(error){throw Error(`${error.message}. Outcome requires inspection; do not repeat automatically. Preserved project: ${request.backup_path}`);}
}

function readLayerMirrorControls(){
  const dialogs=findNamedQtObjects(ptr(readStatus().mainWindow),'MirrorDlg').filter(object=>qt.inherits(object,Memory.allocUtf8String('MirrorDlg')));
  if(dialogs.length!==1)throw Error('Cannot identify the native Mirror dialog');
  const dialog=dialogs[0],names=['checkBox_copy','radioButton_horizontal','radioButton_vertical','radioButton_image','radioButton_rough'];
  const controls=names.map(name=>{
    const matches=findNamedQtObjects(dialog,name).filter(object=>qt.inherits(object,Memory.allocUtf8String('QAbstractButton')));
    if(matches.length!==1)throw Error(`Cannot identify Mirror control ${name}`);
    return {name,object:matches[0]};
  });
  return {dialog,controls};
}

function applyNativeLayerMirror(axis){
  const {dialog,controls}=readLayerMirrorControls();
  const checked=exported('?isChecked@QAbstractButton@@QEBA_NXZ','bool',['pointer'],widgets);
  const setChecked=exported('?setChecked@QAbstractButton@@QEAAX_N@Z','void',['pointer','bool'],widgets);
  const before=controls.map(control=>({...control,checked:!!checked(control.object)}));
  const set=(name,value)=>setChecked(controls.find(control=>control.name===name).object,+value);
  try{
    // Stock-centre mode reflects the whole selection about zero, never each object's centre.
    set('checkBox_copy',false);set('radioButton_rough',true);
    set(axis==='x'?'radioButton_horizontal':'radioButton_vertical',true);
    invokeLifecycleSlot(dialog,'on_btnMirrorOK_clicked',[],[]);
  }finally{
    for(const control of before.filter(control=>control.checked||control.name==='checkBox_copy'))setChecked(control.object,+control.checked);
  }
}

function layerTransformMatrix(matrix,request){
  if(request.kind==='move')return modelTransformMatrix(matrix,[0,0,0],{kind:'move',delta_mm:[...request.delta_mm,0]});
  modelTransformMatrix(matrix,[0,0,0],{kind:'move',delta_mm:[0,0,0]});
  const row=request.axis==='x'?0:1;
  return matrix.map((value,index)=>index%4===row?-value:value);
}

function selectTransformLayers(area,ids,state){
  const records=readList(native.coordinate(native.manager()).add(0x18)),manager=area.add(0xf8).readPointer();
  const targets=ids.map(id=>records.find(record=>record.readS32()===id));
  if(targets.some(record=>!record))throw Error('Selected layer disappeared');
  nativeEntry(0xda5cd0,'void',['pointer'])(manager);
  for(const record of targets)nativeEntry(0xda0640,'void',['pointer','pointer'])(manager,record);
  const expected=new Set(state.layers.filter(layer=>ids.includes(layer.id)).flatMap(layer=>layer.objects.map(object=>object.id)));
  const selected=readPointerVector(designScene().add(0x118)).map(mesh=>readStringVectorElement(mesh.add(0x4b0)));
  if(selected.length!==expected.size||selected.some(id=>!expected.has(id)))throw Error('Native selection does not exactly match the requested layers');
  return manager;
}

function verifyLayerTransform(before,after,request){
  const ids=request.layer_ids;
  if(before.coordinate!==after.coordinate||before.side!==after.side||JSON.stringify(before.stock_mm)!==JSON.stringify(after.stock_mm)||JSON.stringify(before.models)!==JSON.stringify(after.models)||JSON.stringify(before.other_setups)!==JSON.stringify(after.other_setups))
    throw Error('Setup, stock or a 3D model changed unexpectedly');
  if(before.layers.length!==after.layers.length)throw Error('Layer membership changed unexpectedly');
  for(const layer of before.layers){
    const current=after.layers.find(item=>item.id===layer.id);
    if(!current||current.object_count!==layer.object_count||JSON.stringify(current.group_ids)!==JSON.stringify(layer.group_ids))throw Error('Layer objects changed unexpectedly');
    if(!ids.includes(layer.id)){
      if(JSON.stringify(layer)!==JSON.stringify(current))throw Error('An unselected layer changed unexpectedly');
      continue;
    }
    for(const object of layer.objects){
      const actual=current.objects.find(item=>item.id===object.id);
      const expected=layerTransformMatrix(object.world_matrix_column_major,request);
      const bounds={};
      for(const key of ['min','max'])bounds[key]=object.bounds_mm[key].map((v,k)=>request.kind==='move'?v+(request.delta_mm[k]??0):
        k===(request.axis==='x'?0:1)?-object.bounds_mm[key==='min'?'max':'min'][k]:v);
      if(!actual||!modelMatricesMatch(expected,actual.world_matrix_column_major)||!modelMatricesMatch(object.size_mm,actual.size_mm)||
        !['min','max'].every(key=>modelMatricesMatch(bounds[key],actual.bounds_mm[key])))
        throw Error(`Native ${request.kind} did not preserve the requested transform and shape of object ${object.id}`);
    }
  }
}

rpc.exports.layertransforms=request=>onMainThread(()=>readLayerTransforms(request));
rpc.exports.preflightlayermove=request=>onMainThread(()=>preflightLayerMove(request));
rpc.exports.movelayers=request=>onMainThread(()=>moveLayers(request));
rpc.exports.preflightlayermirror=request=>onMainThread(()=>preflightLayerTransform({...request,kind:'mirror'}));
rpc.exports.mirrorlayers=request=>onMainThread(()=>transformLayers({...request,kind:'mirror'}));
