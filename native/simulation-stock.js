// Native remaining-stock snapshots for the host-verified Studio/Dexel build.
let simulationStock=null;
const MAX_NATIVE_STOCK_BYTES=4*1024*1024*1024;

function initializeSimulationStock(request){
  if(simulationStock)return {ok:true};
  const module=Process.getModuleByName('dexeltool.dll');
  if(module.path.replace(/\\/g,'/').toLowerCase()!==request.module_path.replace(/\\/g,'/').toLowerCase())throw Error('Loaded Dexel module differs from the verified file');
  const state={module,armed:false,captured:null,error:null,seed:null,hooks:[]};
  state.callback=new NativeCallback((self,volume,progress,version)=>captureNativeStockColumns(state,volume,progress,version),
    'void',['pointer','pointer','pointer','pointer']);
  state.table=Memory.alloc(48);state.table.writeByteArray(new Uint8Array(48));state.table.add(16).writePointer(state.callback);
  state.object=Memory.alloc(32);state.object.writeByteArray(new Uint8Array(32));state.object.writePointer(state.table);
  state.function=Memory.alloc(64);state.function.writeByteArray(new Uint8Array(64));state.function.add(56).writePointer(state.object);
  state.visit=new NativeFunction(module.getExportByName('?VisitSharedVolumeWithVersion@DexelMillingSession@dexeltool@@QEBA_NAEBV?$function@$$A6AXAEBVCompressVolume@dexeltool@@AEBUMillingProgress@2@H@Z@std@@@Z'),'bool',['pointer','pointer']);
  state.hooks.push(Interceptor.attach(module.getExportByName('?IsFinished@DexelMillingSession@dexeltool@@QEBA_NXZ'),{
    onEnter(args){this.session=args[0];},
    onLeave(result){
      if(!state.armed||(result.toUInt32()&255)===0||Process.getCurrentThreadId()!==mainThreadId)return;
      state.armed=false;
      try{if(!state.visit(this.session,state.function))state.error='Native completed volume is unavailable';}
      catch(error){state.error=String(error);}
    }
  }));
  state.hooks.push(Interceptor.attach(module.base.add(0x1ee20),{
    onEnter(args){this.output=args[1];},
    onLeave(){if(state.seed?.armed)restoreNativeStockColumns(state.seed,this.output);}
  }));
  simulationStock=state;
  return {ok:true};
}

function captureNativeStockColumns(state,volume,progress,version){
  try{
    const meta=readNativeColumnLayout(volume),begin=volume.add(40).readPointer();
    const impl=native.sceneManager(ptr(0)).readPointer().add(0x100).readPointer().add(0x2c0).readPointer().readPointer();
    state.captured={meta:{...meta,progress:[0,4,8].map(n=>progress.add(n).readU32()),version:version.readS32()},
      bytes:begin.readByteArray(meta.byte_length),generation:simulationGeneration,
      path_ids:simulationPathIds?.slice(),renderer_offset_mm:[0x154,0x158,0x15c].map(n=>impl.add(n).readFloat()),
      coordinate:state.context.coordinate,stock_mm:state.context.stock_mm,model_matrices:state.context.model_matrices,cache_inputs:state.cache_inputs};
  }catch(error){state.error=String(error);}
}

function readNativeColumnLayout(volume){
  const nx=volume.readU64().toNumber(),ny=volume.add(8).readU64().toNumber(),byte_length=nx*ny*164;
  const begin=volume.add(40).readPointer(),end=volume.add(48).readPointer();
  if(!Number.isSafeInteger(byte_length)||nx<1||ny<1||byte_length>MAX_NATIVE_STOCK_BYTES||Number(end.sub(begin).toString())!==byte_length)
    throw Error('Unsupported or oversized native column storage');
  return {nx,ny,pitch_mm:volume.add(16).readFloat(),xy_bounds:[20,24,28,32].map(n=>volume.add(n).readFloat()),
    z_max_mm:volume.add(116).readFloat(),column_stride:164,max_intervals:20,byte_length};
}

function restoreNativeStockColumns(seed,volume){
  seed.armed=false;
  try{
    const actual=readNativeColumnLayout(volume),expected=seed.meta;
    if(actual.nx!==expected.nx||actual.ny!==expected.ny||Math.abs(actual.pitch_mm-expected.pitch_mm)>1e-6||actual.byte_length!==seed.bytes.byteLength||
      !actual.xy_bounds.every((v,i)=>Math.abs(v-expected.xy_bounds[i])<1e-4))throw Error('Loaded stock does not match the initialized native grid');
    if(Math.abs(actual.z_max_mm-seed.context.stock_mm.height)>1e-5)throw Error('Loaded stock Z bounds differ');
    const begin=volume.add(40).readPointer();begin.writeByteArray(seed.bytes);
    seed.readback=begin.readByteArray(seed.bytes.byteLength);seed.applied=1;
  }catch(error){seed.error=String(error);}
}

function prepareSimulationStock(request){
  if(!simulationStock)throw Error('Native stock capture was not initialized');
  const status=readStatus();
  simulationStock.cache_inputs=consumeSimulationCacheInputs(request);
  const mode=stockCaptureMode(status.project);
  if(mode!=='three_axis'&&simulationStock.seed?.armed)throw Error('Native stock reload requires ordinary rectangular 3-axis stock');
  if(!mode){simulationStock.armed=false;simulationStock.captured=null;return {capture:false};}
  if(simulationStock.seed?.armed){
    const seed=simulationStock.seed;
    if(JSON.stringify(nativeStockFrame(seed.context.model_id))!==JSON.stringify(seed.context))throw Error('Project, stock or model pose changed after stock loading');
    if(Math.abs((request.grid_pitch_mm??0.1)-seed.meta.pitch_mm)>1e-6)throw Error('Next simulation pitch must match the loaded native stock pitch');
  }else simulationStock.seed=null;
  simulationStock.context={coordinate:status.coordinate,stock_mm:status.project.stock_mm,
    ...(mode==='rotary'?{model_matrices:sourceModelMatrices()}:{})};
  simulationStock.armed=true;simulationStock.captured=null;simulationStock.error=null;
  return {capture:true,loaded_stock:!!simulationStock.seed};
}

// Rotary cylinders use the same dexel engine with axis-aligned engine X along
// the rotary axis. They can be exported; reload remains 3-axis only.
function stockCaptureMode(project){
  if(project.machining_mode==='three_axis'&&project.stock_shape==='rectangular')return 'three_axis';
  if(project.machining_mode==='rotary'&&project.stock_shape==='cylindrical')return 'rotary';
  return null;
}

// Indexed rotary playback switches the active coordinate, so rotary capture is
// bound to the unchanged source-model matrices recorded before simulation.
function sourceModelMatrices(){
  return Object.fromEntries(readModels().models.filter(m=>m.type===3)
    .map(m=>[m.id,readModelTransforms({model_id:m.id}).models[0].meshes[0].matrix]));
}

function sameStockContext(frame,captured){
  if(JSON.stringify(frame.stock_mm)!==JSON.stringify(captured.stock_mm))return false;
  if(frame.stock_mode!=='rotary')return frame.coordinate===captured.coordinate;
  const prepared=captured.model_matrices?.[frame.model_id];
  return !!prepared&&prepared.every((v,i)=>Math.abs(v-frame.source_to_world_column_major[i])<1e-5);
}

function nativeStockFrame(model_id,{capture=false}={}){
  const status=readStatus(),mode=stockCaptureMode(status.project);
  if(!mode||(mode==='rotary'&&!capture))throw Error(mode==='rotary'?'Rotary native stock supports export only; reload requires ordinary rectangular 3-axis stock':'Native stock snapshots require ordinary rectangular 3-axis or rotary cylindrical stock');
  const candidates=readModels().models.filter(m=>m.type===3);
  const selected=model_id===undefined?(candidates.length===1?candidates[0]:null):candidates.find(m=>m.id===model_id);
  if(!selected)throw Error('Choose model_id for the common source STEP coordinate frame');
  const model=readModelTransforms({model_id:selected.id}).models[0],matrix=model.meshes[0].matrix;
  if(!model.meshes.every(m=>m.matrix.every((v,i)=>Math.abs(v-matrix[i])<1e-5)))throw Error('Source model meshes do not share one rigid frame');
  const frame={coordinate:status.coordinate,model_id:selected.id,source_to_world_column_major:matrix,stock_mm:status.project.stock_mm};
  if(mode==='rotary')return {...frame,world_stock_min_mm:null,stock_mode:'rotary',stock_diameter_mm:status.project.stock_diameter_mm};
  return {...frame,world_stock_min_mm:status.project.stock_bounds_native_world_mm.min};
}

function nativeStockCaptureInfo(request){
  const state=readSimulationState(),captured=simulationStock?.captured;
  if(simulationStock?.error)throw Error(simulationStock.error);
  if(!state.active||!captured||captured.generation!==simulationGeneration||!state.completion_evidence||
    JSON.stringify(state.path_ids)!==JSON.stringify(captured.path_ids))throw Error('No captured completed stock for this preview; start and complete simulation through this bridge first');
  const frame=nativeStockFrame(request.model_id,{capture:true});
  if(!sameStockContext(frame,captured))throw Error('Preview stock context changed');
  const seed=simulationStock.seed;
  if(seed&&(seed.applied!==1||seed.error))throw Error(seed.error??'Loaded stock was not applied');
  return {meta:captured.meta,renderer_offset_mm:captured.renderer_offset_mm,frame,completion:state,cache_inputs:captured.cache_inputs,
    seed:seed?{...seed.descriptor,applied:seed.applied,error:seed.error}:null};
}

function loadNativeStockSeed(request){
  if(!simulationStock)throw Error('Initialize native stock support first');
  if(readSimulationState().active)throw Error('Exit Preview before loading stock for the next simulation');
  const frame=nativeStockFrame(request.model_id);
  if(JSON.stringify(frame)!==JSON.stringify(request.context))throw Error('Target stock/model changed during preparation');
  const bytes=File.readAllBytes(request.path);
  if(bytes.byteLength!==request.meta.byte_length||bytes.byteLength>MAX_NATIVE_STOCK_BYTES)throw Error('Prepared stock file length mismatch');
  simulationStock.seed={armed:true,bytes,meta:request.meta,context:frame,descriptor:request.descriptor,applied:0,error:null,readback:null};
  return {ok:true,staged_for_next_simulation:true,bytes:bytes.byteLength,grid_pitch_mm:request.meta.pitch_mm};
}

function simulationStockSummary(){
  if(!simulationStock)return null;
  const seed=simulationStock.seed;
  return {capture_armed:simulationStock.armed,captured:!!simulationStock.captured,error:simulationStock.error,
    ...(seed?{loaded_stock:{staged:seed.armed,applied:seed.applied,error:seed.error,sampling:seed.descriptor.sampling}}:{})};
}

// Frida RPC messages are limited to 128 MiB, so large stock grids transfer in bounded slices.
function transferSlice(bytes,offset=0,length=bytes.byteLength-offset){
  if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<0||offset+length>bytes.byteLength)throw Error('Invalid stock transfer range');
  return offset===0&&length===bytes.byteLength?bytes:bytes.slice(offset,offset+length);
}

function disposeSimulationStock(){
  for(const hook of simulationStock?.hooks??[])hook.detach();
  simulationStock=null;
}

rpc.exports.stockinitialize=request=>initializeSimulationStock(request);
rpc.exports.stockprepare=request=>onMainThread(()=>prepareSimulationStock(request));
rpc.exports.stockframe=request=>onMainThread(()=>nativeStockFrame(request.model_id));
rpc.exports.stockcaptureinfo=request=>onMainThread(()=>nativeStockCaptureInfo(request));
rpc.exports.stockcapturebytes=(offset,length)=>{if(!simulationStock?.captured)throw Error('No captured stock');return transferSlice(simulationStock.captured.bytes,offset,length);};
rpc.exports.stockseedload=request=>onMainThread(()=>loadNativeStockSeed(request));
rpc.exports.stockseedreadback=(offset,length)=>{if(!simulationStock?.seed?.readback)throw Error('No native initial-stock read-back');return transferSlice(simulationStock.seed.readback,offset,length);};
