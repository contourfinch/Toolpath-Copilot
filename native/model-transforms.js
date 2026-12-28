// Native toolbar controls, limited to model preparation before CAM or derived outlines.
function readModelTransforms(request={}) {
  const status=readStatus(),objects=readModelObjects({...request,bounds_only:true}).objects;
  const models=readModels().models.filter(m=>request.model_id===undefined||m.id===request.model_id).map(model=>{
    const meshes=objects.filter(o=>o.model_id===model.id&&o.faces?.length).map(o=>{
      const bounds={min:[0,1,2].map(k=>Math.min(...o.faces.map(f=>f.world_bounds_mm.min[k]))),max:[0,1,2].map(k=>Math.max(...o.faces.map(f=>f.world_bounds_mm.max[k])))};
      return {mesh_id:o.id,matrix:o.world_matrix_column_major,bounds_mm:bounds};
    });
    if(!meshes.length)throw new Error('Model has no inspectable STEP faces');
    const bounds={min:[0,1,2].map(k=>Math.min(...meshes.map(m=>m.bounds_mm.min[k]))),max:[0,1,2].map(k=>Math.max(...meshes.map(m=>m.bounds_mm.max[k])))};
    return {model_id:model.id,name:model.name,meshes,bounds_mm:bounds,center_mm:bounds.min.map((v,k)=>(v+bounds.max[k])/2),size_mm:bounds.min.map((v,k)=>bounds.max[k]-v)};
  });
  return {models,stock_mm:status.project.stock_mm,stock_shape:status.project.stock_shape,stock_bounds_native_world_mm:status.project.stock_bounds_native_world_mm,coordinate_frame:'native world centered on stock; rectangular stock top is +height/2; column-major matrices',bounds_basis:'STEP tessellation; not exact BRep extrema'};
}

function preflightModelTransform(request) {
  if(readSimulationState().active)throw new Error('Exit Preview before model preparation');
  const setups=readSetups();
  if(!setups.setups.some(s=>['top','rotary'].includes(s.side)&&s.active)||setups.setups.some(s=>s.paths.length))throw new Error('Model preparation requires active Top or rotary and no CAM operations in any setup');
  if(hasTransformOutlines())throw new Error('Prepare models before importing or extracting 2D outlines; existing outlines would become stale');
  const state=readModelTransforms(),model=state.models.find(m=>m.model_id===request.model_id);
  if(!model)throw new Error('Unknown model ID');
  modelTransformMatrix(model.meshes[0].matrix,model.center_mm,request);
  return {state,fingerprint:JSON.stringify(state.models)};
}

function transformModel(request) {
  const status=checkPathMutationBackup({...request,expected_path_ids:[]}),before=preflightModelTransform(request);
  if(before.fingerprint!==request.expected_fingerprint)throw new Error('Model geometry changed after preflight; transform cancelled');
  return applyVerifiedTransform(status,before.state,request).result;
}

// A prepared assembly is one synchronous UI-thread mutation under a single verified backup.
// Every intermediate readback must match before the next change is allowed.
function positionAssembly(request){
  const status=checkPathMutationBackup({...request,expected_path_ids:[]});
  const initial=preflightModelTransform(request);
  if(initial.fingerprint!==request.expected_fingerprint)throw Error('Assembly changed after preflight');
  let state=initial.state;
  const changes=[];
  const apply=(model_id,delta)=>{
    const step=applyVerifiedTransform(status,state,{model_id,backup_path:request.backup_path,...delta});
    state=step.state;
    changes.push({model_id,...delta,pivot_correction_mm:step.result.pivot_correction_mm});
  };
  if(request.kind==='rotate'){
    for(const model of state.models)apply(model.model_id,{kind:'rotate',axis:request.axis,degrees:request.degrees});
  }
  if(request.translation?.some(v=>v!==0))apply(request.model_id,{kind:'move',delta_mm:request.translation});
  if(request.reference_id!==undefined){
    const shift=assemblyOffset(state,request);
    if(shift.some(v=>Math.abs(v)>0.00001))apply(request.reference_id,{kind:'move',delta_mm:shift});
    if(assemblyOffset(state,request).some(v=>Math.abs(v)>0.002))throw Error('Reference registration failed. Inspect the preserved setup.');
  }
  return {ok:true,placement:state,changes,reinspect_required:true};
}

function assemblyOffset(state,request){
  function matrix(id){
    const meshes=state.models.find(m=>m.model_id===id)?.meshes;
    if(!meshes?.length||meshes.some(m=>!modelMatricesMatch(meshes[0].matrix,m.matrix)))
      throw Error('A shared STEP source frame is required on all meshes');
    return meshes[0].matrix;
  }
  const main=matrix(request.model_id),reference=matrix(request.reference_id);
  if(!modelMatricesMatch(main.slice(0,12),reference.slice(0,12)))throw Error('Incompatible model bases. Refusing automatic registration.');
  return [12,13,14].map(k=>main[k]-reference[k]);
}

function applyVerifiedTransform(status,state,request){
  const model=state.models.find(m=>m.model_id===request.model_id),area=ptr(status.designArea);
  const {manager,meshes}=selectTransformModel(area,request.model_id);
  const originals=meshes.map(mesh=>({mesh,matrix:Array.from({length:16},(_,i)=>mesh.add(0x70+4*i).readFloat())}));
  const expected=originals.map(o=>modelTransformMatrix(o.matrix,model.center_mm,request));
  const nativeCenter=readSelectedNativeCenter(meshes);
  const nativeExpected=originals.map(o=>modelTransformMatrix(o.matrix,nativeCenter,request));
  let pivotCorrection=null;
  try {
    applyNativeSelectionTransform(area,manager,request);
    const actual=originals.map(o=>Array.from({length:16},(_,i)=>o.mesh.add(0x70+4*i).readFloat()));
    if(!actual.every((matrix,i)=>modelMatricesMatch(expected[i],matrix))){
      if(request.kind==='move'||!actual.every((matrix,i)=>modelMatricesMatch(nativeExpected[i],matrix)))throw new Error('Native transform differs from requested world-space change');
      // Cached CAD bounds can exceed trimmed tessellation. Compensate only a
      // verified native-pivot transform, preserving the API's visible centre.
      pivotCorrection=[0,1,2].map(k=>expected[0][12+k]-nativeExpected[0][12+k]);
      const selected=selectTransformModel(area,request.model_id);
      applyNativeSelectionTransform(area,selected.manager,{kind:'move',delta_mm:pivotCorrection});
    }
    for(let i=0;i<originals.length;i++) {
      const actual=Array.from({length:16},(_,k)=>originals[i].mesh.add(0x70+4*k).readFloat());
      if(!modelMatricesMatch(expected[i],actual))throw new Error('Native transform differs from requested world-space change');
    }
    const after=readModelTransforms();
    for(const other of state.models.filter(m=>m.model_id!==request.model_id))if(JSON.stringify(other)!==JSON.stringify(after.models.find(m=>m.model_id===other.model_id)))throw new Error('Another model changed unexpectedly');
    native.markDirty(native.manager(),Memory.alloc(1).writeU8(1));
    return {state:after,result:{ok:true,backup_path:request.backup_path,before:model,after:after.models.find(m=>m.model_id===request.model_id),native_pivot_mm:nativeCenter,pivot_correction_mm:pivotCorrection,saved:false,reinspect_required:true}};
  } catch(error) {
    throw new Error(`${error.message}. Outcome requires inspection; do not repeat automatically. Preserved project: ${request.backup_path}`);
  }
}

function readSelectedNativeCenter(meshes){
  const combined=Memory.alloc(64),center=Memory.alloc(16);
  nativeEntry(0x61100,'void',['pointer'])(combined);
  try{
    for(const mesh of meshes){
      const box=Memory.alloc(64);
      new NativeFunction(mesh.readPointer().add(0x70).readPointer(),'pointer',['pointer','pointer'],{exceptions:'propagate'})(mesh,box);
      try{nativeEntry(0x61340,'void',['pointer','pointer'])(combined,box);}
      finally{nativeEntry(0x61130,'void',['pointer'])(box);}
    }
    nativeEntry(0x61760,'void',['pointer','pointer'])(combined,center);
    const values=[0,1,2].map(i=>center.add(i*4).readFloat());
    if(!values.every(Number.isFinite))throw new Error('Native model pivot is not finite');
    return values;
  }finally{nativeEntry(0x61130,'void',['pointer'])(combined);}
}

function applyNativeSelectionTransform(area,manager,request){
  const mode=request.kind;
  nativeEntry(0xda2e20,'void',['pointer','bool','bool','bool'])(manager,+(mode==='move'),+(mode==='rotate'),+(mode==='scale'));
  try{
    let values,slot;
    if(mode==='move'){
      values=request.delta_mm.map((v,k)=>area.add(0x100+4*k).readFloat()+v);slot='sltMoveObj';
    }else if(mode==='rotate'){
      values=['x','y','z'].map(axis=>axis===request.axis?request.degrees:0);slot='sltRotateObjWorld';
    }else{
      values=[0,1,2].map(k=>area.add(0x118+4*k).readFloat()*request.factor);slot='sltScaleObj';
    }
    invokeLifecycleSlot(area,slot,values.map(v=>Memory.alloc(4).writeFloat(v)),values.map(()=>'float'));
  }finally{invokeLifecycleSlot(area,{move:'sltExitMoveMode',rotate:'sltExitRotationMode',scale:'sltExitZoomMode'}[mode],[],[]);}
}

function selectTransformModel(area,modelId) {
  const records=readList(native.manager().add(0x18+0x298)).filter(p=>p.readS32()===modelId);
  if(records.length!==1)throw new Error('Expected one native model record');
  const manager=area.add(0xf8).readPointer(),scene=designScene();
  nativeEntry(0xda5cd0,'void',['pointer'])(manager);
  nativeEntry(0xda0640,'void',['pointer','pointer'])(manager,records[0]);
  const meshes=readPointerVector(scene.add(0x118)),owned=new Set(readModelObjects({model_id:modelId,bounds_only:true}).objects.map(o=>o.id));
  if(!meshes.length||meshes.some(mesh=>!owned.has(readStringVectorElement(mesh.add(0x4b0)))))throw new Error('Native selection contains objects outside the requested model');
  if(!meshes.some(mesh=>(mesh.add(0x260).readU32()&0x400)!==0))throw new Error('Native selection has no STEP face mesh');
  return {manager,meshes};
}

function hasTransformOutlines() {
  const groups=new Set();
  for(const entry of readCoordinateEntries())for(const image of readList(entry.pointer.add(0x18)))for(const id of readStringVector(image.add(0x28)))groups.add(id);
  const head=designScene().add(8).readPointer(),seen=new Set(),nodes=new Set();let found=false;
  visitTree(head.add(8).readPointer());return found;
  function visitTree(node){
    if(found||node.equals(head)||node.add(0x19).readU8())return;
    if(nodes.has(node.toString())||nodes.size>=20000)throw new Error('Invalid scene tree');
    nodes.add(node.toString());visitTree(node.readPointer());
    for(const mesh of readPointerVector(node.add(0x40)))visitMesh(mesh,false);
    visitTree(node.add(0x10).readPointer());
  }
  function visitMesh(mesh,inLayer){
    if(found||seen.has(mesh.toString()))return;
    if(seen.size>=20000)throw new Error('Scene traversal exceeded bound');seen.add(mesh.toString());
    const col=mesh.readPointer().sub(8).readPointer(),type=studio.base.add(col.add(12).readU32()).add(16).readCString();
    if(!['.?AVMesh@@','.?AVAxisNodeMesh@@'].includes(type))return;
    const root=groups.has(readStringVectorElement(mesh.add(0x4b0)));
    if(inLayer&&!root&&(mesh.add(0x260).readU32()&0x22)){found=true;return;}
    for(const child of readPointerVector(mesh.add(0x2b0)))visitMesh(child,inLayer||root);
    if(type==='.?AVAxisNodeMesh@@')for(const child of readPointerVector(mesh.add(0x548)))visitMesh(child,inLayer||root);
  }
}

rpc.exports.positionassembly=request=>onMainThread(()=>positionAssembly(request));
rpc.exports.modeltransforms=request=>onMainThread(()=>readModelTransforms(request));
rpc.exports.preflightmodeltransform=request=>onMainThread(()=>preflightModelTransform(request));
rpc.exports.transformmodel=request=>onMainThread(()=>transformModel(request));
