// Appended to the hash-pinned bridge; mutations use Studio's Qt lifecycle slots.
function assignToolNumbers(request){
  const before=checkPathMutationBackup(request),allBefore=readSetups().setups.flatMap(s=>s.paths),changes=planToolNumbers(allBefore);
  preparePathMutation();
  for(const path of allBefore){
    const edits=changes.filter(c=>c.operation_id===path.id);
    if(!edits.length)continue;
    for(const edit of edits)path.tools[edit.tool_index].toolNumber=edit.to;
    writePath(locateSetupPath(path.id),path);
  }
  populateNativePathList(ptr(before.controller),false);
  native.markDirty(native.manager(),Memory.alloc(1).writeU8(1));
  const after=readStatus();
  const allAfter=readSetups().setups.flatMap(s=>s.paths);
  if(planToolNumbers(allAfter).length)throw new Error('Tool numbering did not persist; inspect before retrying');
  for(const path of allAfter){
    const original=allBefore.find(p=>p.id===path.id);
    if(!original||path.emPathState!==original.emPathState||JSON.stringify(path.gcodemeshuuidmap)!==JSON.stringify(original.gcodemeshuuidmap))throw new Error('Calculation metadata changed during numbering; inspect before regenerating');
  }
  return {ok:true,changes,paths:after.paths,saved:false,note:'Tool numbers updated; no geometry recalculated or machine job exported'};
}

function renameToolpath(request){
  const before=checkPathMutationBackup(request);
  const original=before.paths.find(p=>p.id===request.id);
  if(!original)throw new Error('Choose an existing active-setup operation ID');
  if(typeof request.name!=='string'||!request.name.trim()||request.name.length>100||/[\x00-\x1f]/.test(request.name))
    throw new Error('Choose a nonempty operation name without control characters');
  if(original.pathName===request.name)return {ok:true,changed:false,path:original};
  const geometry=readToolpathGeometry({id:request.id});
  preparePathMutation();
  const renamed={...original,pathName:request.name};
  writePath(locatePath(request.id),renamed);
  populateNativePathList(ptr(before.controller),false);
  native.markDirty(native.manager(),Memory.alloc(1).writeU8(1));
  const after=readStatus().paths;
  const expected=before.paths.map(p=>p.id===request.id?renamed:p);
  if(JSON.stringify(expected)!==JSON.stringify(after)||
      JSON.stringify(geometry)!==JSON.stringify(readToolpathGeometry({id:request.id})))
    throw new Error('Rename verification failed. Inspect the active document and retain the pre-rename backup.');
  return {ok:true,changed:true,previous_name:original.pathName,path:renamed,
    generated_geometry_present:geometry.generated_geometry_present,saved:false};
}

function planPathChange(request){
  const before=readStatus(),ids=before.paths.map(p=>p.id);
  const requested=request.kind==='delete'?request.ids:request.path_ids;
  return {expected_path_ids:ids,result_path_ids:validatePathChange(request.kind,requested,ids),coordinate:before.coordinate};
}

function validatePathChange(kind,requested,current){
  if(!Array.isArray(requested)||!requested.length||new Set(requested).size!==requested.length||requested.some(id=>typeof id!=='string'||!current.includes(id)))throw new Error('Choose distinct existing operation IDs');
  if(kind==='delete')return current.filter(id=>!requested.includes(id));
  if(kind!=='reorder'||requested.length!==current.length)throw new Error('Reordering requires every current operation ID exactly once');
  return requested.slice();
}

function deleteToolpaths(request){
  const before=checkPathMutationBackup(request);
  const expected=validatePathChange('delete',request.ids,before.paths.map(p=>p.id));
  preparePathMutation();
  removeNativePathRows(before,request.ids);
  const after=readStatus().paths;
  assertPathOrder(expected,after.map(p=>p.id));
  return {ok:true,deleted_ids:request.ids,path_ids:expected,paths:after,saved:false};
}

function removeNativePathRows(before,ids) {
  const controller=ptr(before.controller);
  // Full refresh reads Paths* from old rows and clears their meshes. Detach those
  // rows before deleting records, then populate directly without that clearing pass.
  populateNativePathList(controller,true);
  try {
    for(const id of ids){
      invokePathStringSlot(ptr(before.designArea),'sltDeletePathMash',id);
      invokePathStringSlot(ptr(before.designArea),'sltDeleteToolPath',id);
      if(readStatus().paths.some(p=>p.id===id))throw new Error('Native deletion did not remove the operation; inspect before retrying');
    }
  } finally {
    populateNativePathList(controller,false);
  }
  native.markDirty(native.manager(),Memory.alloc(1).writeU8(1));
}

function populateNativePathList(controller,empty) {
  const list=Memory.alloc(16);
  if(empty)list.writePointer(core.getExportByName('?shared_null@QListData@@2UData@1@B'));
  else native.paths(native.coordinate(native.manager()),list);
  try {
    new NativeFunction(studio.base.add(0x8d0fb0),'void',['pointer','pointer'],{exceptions:'propagate'})(controller,list);
  } finally {
    if(!empty)releaseList(list);
  }
}

function checkPathMutationBackup(request){
  const before=readStatus();
  const normalize=s=>String(s).replace(/\\/g,'/').toLowerCase();
  if(!request.backup_path||normalize(before.project.path)!==normalize(request.backup_path)||before.coordinate!==request.expected_coordinate)throw new Error('Path mutation requires a verified new backup of this coordinate');
  assertPathOrder(request.expected_path_ids,before.paths.map(p=>p.id));
  const dirty=new NativeFunction(studio.base.add(0x789b40),'bool',['pointer'],{exceptions:'propagate'});
  if(dirty(native.manager()))throw new Error('Project changed after backup; path mutation cancelled');
  return before;
}

function assertPathOrder(expected,actual){
  if(!Array.isArray(expected)||expected.length!==actual.length||expected.some((id,i)=>id!==actual[i]))throw new Error('Operation list changed unexpectedly; inspect before retrying');
}

function preparePathMutation(){
  if(readSimulationState().active)exitSimulation();
  showProjectView();
}

function invokePathStringSlot(object,name,id){
  const string=makeStringVector([id]);
  invokeLifecycleSlot(object,name,[string.vector.readPointer()],['std::string']);
}

function invokeLifecycleSlot(object,name,values,types){
  const empty=Memory.alloc(16);empty.writeByteArray(new Uint8Array(16));
  const typeNames=types.map(type=>Memory.allocUtf8String(type));
  const args=values.map((value,i)=>{const arg=Memory.alloc(16);arg.writePointer(value);arg.add(8).writePointer(typeNames[i]);return arg;});
  if(!qt.invoke(object,Memory.allocUtf8String(name),1,empty,...args,...Array(10-args.length).fill(empty)))throw new Error(`Studio declined ${name}`);
}

function reorderToolpaths(request){
  const before=checkPathMutationBackup(request);
  const desired=validatePathChange('reorder',request.path_ids,before.paths.map(p=>p.id));
  preparePathMutation();
  const moves=[];
  for(let target=0;target<desired.length;target++){
    const current=readStatus().paths.map(p=>p.id),source=current.indexOf(desired[target]);
    if(source===target)continue;
    // Qt rowsMoved destination is a pre-removal insertion index. These moves always go backwards.
    if(source<target)throw new Error('Unexpected reorder state');
    moveNativePathRow(ptr(before.controller),source,target);
    const expected=current.slice();expected.splice(target,0,expected.splice(source,1)[0]);
    assertPathOrder(expected,readStatus().paths.map(p=>p.id));
    populateNativePathList(ptr(before.controller),false);
    moves.push({id:desired[target],from:source,to:target});
  }
  native.markDirty(native.manager(),Memory.alloc(1).writeU8(1));
  const after=readStatus().paths;
  assertPathOrder(desired,after.map(p=>p.id));
  return {ok:true,path_ids:desired,moves,paths:after,saved:false};
}

function moveNativePathRow(controller,source,target){
  const index=Memory.alloc(24);index.writeByteArray(new Uint8Array(24));index.writeS32(-1);index.add(4).writeS32(-1);
  const from=Memory.alloc(4).writeS32(source),to=Memory.alloc(4).writeS32(target);
  invokeLifecycleSlot(controller,'sltPathListRowMoved',[index,from,from,index,to],['QModelIndex','int','int','QModelIndex','int']);
}

function isolateToolpaths(request){
  const status=readStatus(),ids=request.visible_path_ids;
  const paths=status.project?.machining_mode==='rotary'?readSetups().setups.flatMap(setup=>setup.paths):status.paths;
  if(!Array.isArray(ids)||new Set(ids).size!==ids.length||ids.some(id=>!paths.some(p=>p.id===id)))throw new Error('Choose distinct existing IDs for isolation');
  for(const path of paths)setToolpathVisibility({id:path.id,visible:ids.includes(path.id)});
  return {ok:true,visible_path_ids:ids,hidden_path_ids:paths.filter(p=>!ids.includes(p.id)).map(p=>p.id),display_only:true,execution_sequence_changed:false};
}
