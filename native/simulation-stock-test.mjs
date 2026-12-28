import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,unlink,rmdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {exportSimulationStock,loadSimulationStock,rotaryStockFrame,readStockBytes,validateStockCompletion,inverseRigid,multiplyRigid,translation,MAX_NATIVE_STOCK_BYTES} from './simulation-stock.mjs';

async function main(){
  await checkLargeStockLayout();
  await checkRotaryCapturePolicy();
  await checkRotaryExport();
  assert.equal(MAX_NATIVE_STOCK_BYTES,4*1024**3);
  const matrix=translation([3,-2,7]);
  assert.deepEqual(multiplyRigid(inverseRigid(matrix),matrix),translation([0,0,0]));
  const scaled=translation([0,0,0]);scaled[0]=2;assert.throws(()=>inverseRigid(scaled),/scaling or shear/);
  const mirrored=translation([0,0,0]);mirrored[0]=-1;assert.throws(()=>inverseRigid(mirrored),/reflection/);
  const completion={path_ids:['cut'],engine:{pending_load:false,pending_seek:false},playback:{value:1,maximum:1},
    completion_evidence:{native_finished_observation:{finished:true,path_ids:['cut']}}};
  assert.throws(()=>validateStockCompletion({...completion,playback:{value:0,maximum:1}},['cut']),/completed simulation/);
  const directory=await mkdtemp(join(tmpdir(),'makera-stock-test-'));
  const source_step_path=join(directory,'part.step'),path=join(directory,'stock.json');
  const raw=Buffer.alloc(328);for(const n of [0,164]){raw.writeInt32LE(1,n);raw.writeFloatLE(1,n+8);}
  const context={coordinate:'test',model_id:1,source_to_world_column_major:translation([-.1,-.05,-.5]),
    stock_mm:{length:.2,width:.1,height:1},world_stock_min_mm:[-.1,-.05,-.5]};
  const info={meta:{nx:2,ny:1,pitch_mm:0.10000000149011612,xy_bounds:[0,0,.2,.1],z_max_mm:1,column_stride:164,max_intervals:20,byte_length:328},
    frame:context,renderer_offset_mm:[-.1,-.05,-.5],completion,seed:null};
  let temporary;
  const reads=[];
  await assert.rejects(readStockBytes(async()=>raw,raw.length,0),/chunk size/);
  await assert.rejects(readStockBytes(async()=>{throw Error('Must reject before reading');},MAX_NATIVE_STOCK_BYTES+1),/stock length/);
  for(const size of [3000*2100*164,3*1024**3,MAX_NATIVE_STOCK_BYTES]){
    await assert.rejects(readStockBytes(async(offset,length)=>{
      assert.equal(offset,0);assert.equal(length,32*1024**2);throw Error('Accepted size without allocation');
    },size),/Accepted size without allocation/);
  }
  assert((await readStockBytes(async(offset,length)=>{reads.push([offset,length]);return raw.subarray(offset,offset+length);},raw.length,100)).equals(raw));
  assert.deepEqual(reads,[[0,100],[100,100],[200,100],[300,28]]);
  await assert.rejects(readStockBytes(async()=>Buffer.alloc(1),raw.length,100),/slice length/);
  const api={stockcaptureinfo:async()=>info,stockcapturebytes:async(offset,length)=>raw.subarray(offset,offset+length),stockframe:async()=>context,
    stockseedload:async request=>{temporary=request.path;assert((await readFile(temporary)).equals(raw));
      assert.equal(request.descriptor.prepared_sha256,createHash('sha256').update(raw).digest('hex'));return {ok:true,staged_for_next_simulation:true};}};
  try{
    await writeFile(source_step_path,'source frame');
    const saved=await exportSimulationStock(api,{path,source_step_path});
    assert(gunzipSync(await readFile(saved.columns_path)).equals(raw));
    assert.deepEqual(saved.engine_to_source_column_major,translation([0,0,0]));
    await assert.rejects(exportSimulationStock(api,{path,source_step_path}),/overwrite/);
    await assert.rejects(exportSimulationStock(api,{path:path+'.json',source_step_path},['different']),/matching operations/);
    const loaded=await loadSimulationStock(api,{path,source_step_path});
    assert.equal(loaded.staged_for_next_simulation,true);
    assert.equal(loaded.grid_pitch_mm,0.1);
    await assert.rejects(readFile(temporary),/ENOENT/);
    info.seed={source_frame_sha256:saved.source_sha256,prepared_sha256:saved.sha256,source_sha256:'preceding',applied:1};
    const seededPath=join(directory,'seeded.json');
    api.stockseedreadback=async(offset,length)=>Buffer.alloc(length);
    await assert.rejects(exportSimulationStock(api,{path:seededPath,source_step_path}),/read-back differs/);
    await assert.rejects(readFile(seededPath),/ENOENT/);
    api.stockseedreadback=async(offset,length)=>raw.subarray(offset,offset+length);
    const seeded=await exportSimulationStock(api,{path:seededPath,source_step_path});
    assert.equal(seeded.cumulative,true);
    assert.equal(JSON.parse(await readFile(seededPath,'utf8')).seed.readback_sha256,saved.sha256);
    await writeFile(source_step_path,'wrong source');
    await assert.rejects(loadSimulationStock(api,{path,source_step_path}),/hashes differ/);
  }finally{
    for(const name of ['part.step','stock.json','stock.columns.bin.gz','seeded.json','seeded.columns.bin.gz'])await unlink(join(directory,name)).catch(e=>{if(e.code!=='ENOENT')throw e;});
    await rmdir(directory);
  }
  console.log('Native stock MCP export/reload: rotary export-only capture, hashes, transforms, endpoint binding, no overwrite and temporary-file cleanup passed.');
}

async function checkRotaryCapturePolicy(){
  const project={machining_mode:'rotary',stock_shape:'cylindrical',stock_mm:{length:80,width:36,height:36},stock_diameter_mm:36,stock_bounds_native_world_mm:null};
  const context=vm.createContext({rpc:{exports:{}},readStatus:()=>({coordinate:'rotary',project}),consumeSimulationCacheInputs:()=>null,
    readModels:()=>({models:[{id:1,type:3}]}),readModelTransforms:()=>({models:[{meshes:[{matrix:translation([0,0,0])}]}]})});
  vm.runInContext(await readFile(new URL('./simulation-stock.js',import.meta.url),'utf8'),context);
  vm.runInContext('simulationStock={seed:null}',context);
  assert.equal(context.prepareSimulationStock({}).capture,true);
  const frame=context.nativeStockFrame(undefined,{capture:true});
  assert.equal(frame.stock_mode,'rotary');assert.equal(frame.stock_diameter_mm,36);assert.equal(frame.world_stock_min_mm,null);
  assert.throws(()=>context.nativeStockFrame(undefined),/export only/);
  const prepared=vm.runInContext('simulationStock.context',context);
  assert.deepEqual(Object.keys(prepared.model_matrices),['1']);
  assert.equal(context.sameStockContext({...frame,coordinate:'indexed-90'},prepared),true);
  assert.equal(context.sameStockContext({...frame,source_to_world_column_major:translation([1,0,0])},prepared),false);
  assert.equal(context.sameStockContext({...frame,stock_mode:undefined,coordinate:'indexed-90'},prepared),false);
  vm.runInContext('simulationStock={seed:{armed:true}}',context);
  assert.throws(()=>context.prepareSimulationStock({}),/reload requires/);
  project.stock_shape='rectangular';vm.runInContext('simulationStock={seed:null}',context);
  assert.equal(context.prepareSimulationStock({}).capture,false);
  assert.throws(()=>context.nativeStockFrame(undefined,{capture:true}),/rotary cylindrical/);
}

async function checkRotaryExport(){
  const meta={nx:2,ny:1,pitch_mm:0.1,xy_bounds:[0,0,.2,.1],z_max_mm:.1,column_stride:164,max_intervals:20,byte_length:328};
  const frame={coordinate:'rotary',model_id:1,source_to_world_column_major:translation([0,0,0]),stock_mm:{length:.2,width:.1,height:.1},
    world_stock_min_mm:null,stock_mode:'rotary',stock_diameter_mm:.1};
  assert.deepEqual(rotaryStockFrame({meta,frame}),{axis:'engine_x',length_mm:.2,diameter_mm:.1,axis_engine_yz_mm:[.05,.05]});
  assert.equal(rotaryStockFrame({meta,frame:{...frame,stock_mode:undefined}}),null);
  assert.throws(()=>rotaryStockFrame({meta,frame:{...frame,stock_diameter_mm:.5}}),/cylindrical stock/);
  const raw=Buffer.alloc(328);for(const n of [0,164]){raw.writeInt32LE(1,n);raw.writeFloatLE(.1,n+8);}
  const completion={path_ids:['turn'],engine:{pending_load:false,pending_seek:false},playback:{value:1,maximum:1},
    completion_evidence:{native_finished_observation:{finished:true,path_ids:['turn']}}};
  const api={stockcaptureinfo:async()=>({meta,frame,renderer_offset_mm:[-.1,-.05,-.05],completion,seed:null}),
    stockcapturebytes:async(offset,length)=>raw.subarray(offset,offset+length),
    stockframe:async()=>{throw Error('Rotary load must be refused before reading the target frame');}};
  const directory=await mkdtemp(join(tmpdir(),'makera-rotary-stock-test-'));
  const source_step_path=join(directory,'part.step'),path=join(directory,'stock.json');
  try{
    await writeFile(source_step_path,'rotary source');
    const saved=await exportSimulationStock(api,{path,source_step_path});
    assert.equal(saved.stock_mode,'rotary');
    assert.deepEqual(saved.engine_to_source_column_major,translation([-.1,-.05,-.05]));
    assert.equal(JSON.parse(await readFile(path,'utf8')).rotary_stock.diameter_mm,.1);
    await assert.rejects(loadSimulationStock(api,{path,source_step_path}),/export only/);
  }finally{
    for(const name of ['part.step','stock.json','stock.columns.bin.gz'])await unlink(join(directory,name)).catch(e=>{if(e.code!=='ENOENT')throw e;});
    await rmdir(directory);
  }
}

async function checkLargeStockLayout(){
  const context=vm.createContext({rpc:{exports:{}}});
  vm.runInContext(await readFile(new URL('./simulation-stock.js',import.meta.url),'utf8'),context);
  const maximumColumns=Math.floor(MAX_NATIVE_STOCK_BYTES/164);
  for(const [nx,ny] of [[3000,2100],[4000,4000],[maximumColumns,1]]){
    assert.equal(context.readNativeColumnLayout(volume(nx,ny)).byte_length,nx*ny*164);
  }
  assert.throws(()=>context.readNativeColumnLayout(volume(maximumColumns+1,1)),/oversized/);
  assert.throws(()=>context.readNativeColumnLayout(volume(4000,4000,-164)),/oversized/);

  function volume(nx,ny,lengthDelta=0){
    const pointer=value=>({sub:other=>pointer(value-other.value),value,
      toString:()=>`0x${value.toString(16)}`,toInt32:()=>Number(BigInt.asIntN(32,value))});
    return {readU64:()=>({toNumber:()=>nx}),add:offset=>({
      readU64:()=>({toNumber:()=>ny}),
      readPointer:()=>pointer(offset===40?0n:BigInt(nx*ny*164+lengthDelta)),
      readFloat:()=>offset===16?.1:0
    })};
  }
}

await main();
