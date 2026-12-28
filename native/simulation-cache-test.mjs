import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {simulationCache,cacheFingerprints,canonical} from './simulation-cache.mjs';
import {translation} from './simulation-stock.mjs';
import vm from 'node:vm';

async function main(){
  await checkNativeCacheOrder();
  const directory=await mkdtemp(join(tmpdir(),'makera-cache-test-'));
  try{await exerciseCache(directory);}finally{await rm(directory,{recursive:true,force:true});}
  console.log('Simulation cache: rolling inputs, prefix/suffix reuse, input witness, seed lineage, completion, corruption and optionality passed.');
}

async function checkNativeCacheOrder(){
  const context=vm.createContext({});
  vm.runInContext(await readFile(new URL('./simulation-cache.js',import.meta.url),'utf8'),context);
  context.readSimulationCacheInputs=request=>request;
  assert.equal(context.consumeSimulationCacheInputs({path_ids:['A']}),null);
  vm.runInContext("simulationCacheContext={path_ids:['B','C']}",context);
  assert.throws(()=>context.consumeSimulationCacheInputs({path_ids:['C']}),/remaining operation IDs/);
  assert.deepEqual(context.consumeSimulationCacheInputs({path_ids:['B']}).path_ids,['B']);
  assert.equal(context.consumeSimulationCacheInputs({path_ids:['C']}),null);
  vm.runInContext("simulationCacheContext={path_ids:['B','C']}",context);
  assert.deepEqual(context.consumeSimulationCacheInputs({path_ids:['B','C']}).path_ids,['B','C']);
  context.readSimulationState=()=>({active:false});
  context.simulationStock={seed:{armed:true,descriptor:{source_snapshot_path:'external.json'}}};
  assert.throws(()=>context.clearSimulationCacheSeed(),/External stock is already staged/);
  assert(context.simulationStock.seed.armed,'External seed must remain intact');
  context.simulationStock.seed.descriptor.simulation_cache_prefix_hash='cached-prefix';
  context.clearSimulationCacheSeed();assert.equal(context.simulationStock.seed,null);
}

async function exerciseCache(directory){
  const source_step_path=join(directory,'part.step');await writeFile(source_step_path,'immutable part');
  const args={cache_directory:directory,source_step_path,path_ids:['A','B'],grid_pitch_mm:0.1};
  const base={setup_key:0,stock_mm:{length:.2,width:.1,height:1},source_to_world_column_major:translation([-.1,-.05,-.5])};
  const operations=['A','B'].map(id=>({id,path:{id,type:6,pathName:id,showstate:true,processingTime:1,
    depth:{endDepth:1},selectedmeshes:['model'],stepmesh_face_selection_map:{model:[1]},
    tools:[{toolName:'flat',diameter:2,feedrate:100}],gcodemeshuuidmap:{0:['motion'+id]}},
    geometry:[{id:'model',sha256:'shape'},{id:'motion'+id,sha256:'motion'}]}));
  let info,clears=0,loads=0;
  const inputs=ids=>({base:{...base,source_sha256:createHash('sha256').update('immutable part').digest('hex')},
    operations:structuredClone(ids.map(id=>operations.find(op=>op.id===id)))});
  const raw=Buffer.alloc(328);for(const n of [0,164]){raw.writeInt32LE(1,n);raw.writeFloatLE(1,n+8);}
  const context={coordinate:'test',model_id:1,source_to_world_column_major:base.source_to_world_column_major,
    stock_mm:base.stock_mm,world_stock_min_mm:[-.1,-.05,-.5]};
  const api={simulationcacheinputs:async request=>{const result=inputs(request.path_ids);result.base.source_sha256=request.source_sha256;return result;},simulationstatus:async()=>({active:false}),
    simulationcachearm:async()=>({ok:true}),
    stockseedclear:async()=>{clears++;},stockcaptureinfo:async()=>info,
    stockcapturebytes:async(offset,length)=>raw.subarray(offset,offset+length),stockseedreadback:async(offset,length)=>raw.subarray(offset,offset+length),
    stockframe:async()=>context,stockseedload:async()=>{loads++;return {ok:true};}};
  const run=request=>simulationCache(api,{...args,...request});
  const complete=ids=>({path_ids:ids,engine:{pending_load:false,pending_seek:false},playback:{value:1,maximum:1},
    completion_evidence:{native_finished_observation:{finished:true,path_ids:ids}}});
  const simulate=(ids,seed=null)=>{info={meta:{nx:2,ny:1,pitch_mm:.1,xy_bounds:[0,0,.2,.1],z_max_mm:1,column_stride:164,max_intervals:20,byte_length:328},
    frame:context,renderer_offset_mm:[-.1,-.05,-.5],completion:complete(ids),seed,cache_inputs:inputs(ids)};};

  assert.equal((await run({action:'prepare'})).reused_count,0);assert.equal(clears,1);
  simulate(['A']);
  const a=await run({action:'checkpoint',through_path_id:'A'});assert(a.stored);
  assert.equal((await run({action:'prepare'})).reused_count,1);assert.equal(loads,1);
  const parent=JSON.parse(await readFile(a.snapshot_path,'utf8'));
  const seed={source_sha256:parent.sha256,source_snapshot_path:a.snapshot_path,prepared_sha256:parent.sha256,
    source_frame_sha256:parent.source_sha256,applied:1};
  simulate(['B']);await assert.rejects(run({action:'checkpoint',through_path_id:'B'}),/matching cached prefix/);
  simulate(['B'],seed);
  operations[1].path.depth.endDepth=2;
  await assert.rejects(run({action:'checkpoint',through_path_id:'B'}),/inputs changed/);
  operations[1].path.depth.endDepth=1;
  info.completion.playback.value=0;
  await assert.rejects(run({action:'checkpoint',through_path_id:'B'}),/endpoint/);
  info.completion=complete(['B']);
  const b=await run({action:'checkpoint',through_path_id:'B'});assert(b.stored);
  const cached=await run({action:'prepare'});assert(cached.all_cached);assert.equal(cached.reused_count,2);assert.equal(loads,1);
  assert.deepEqual(cached.snapshot_files,[a.snapshot_path,b.snapshot_path],'Expose the verified checkpoint chain for offline guide consumers');
  operations[0].path.pathName='renamed';operations[0].path.processingTime=300;operations[0].path.showstate=false;
  operations[0].path.tools[0].toolName='renamed tool';
  assert((await run({action:'prepare'})).all_cached);
  for(const change of [()=>{operations[1].path.tools[0].diameter=3;},()=>{operations[1].geometry[1].sha256='new motion';},
    ()=>{operations[1].path.stepmesh_face_selection_map.model=[2];}]){
    const saved=structuredClone(operations[1]);change();assert.equal((await run({action:'prepare'})).reused_count,1);operations[1]=saved;
  }
  const savedA=structuredClone(operations[0]);operations[0].geometry[0].sha256='moved model';
  assert.equal((await run({action:'prepare'})).reused_count,0);operations[0]=savedA;
  base.stock_mm.height=2;assert.equal((await run({action:'prepare'})).reused_count,0);base.stock_mm.height=1;
  assert.equal((await run({action:'prepare',path_ids:['B','A']})).reused_count,0);
  assert.equal((await run({action:'prepare',grid_pitch_mm:.05})).reused_count,0);
  await writeFile(source_step_path,'changed part');assert.equal((await run({action:'prepare'})).reused_count,0);
  await writeFile(source_step_path,'immutable part');
  base.stock_mm.length=1000;base.stock_mm.width=1000;
  await assert.rejects(run({action:'prepare',grid_pitch_mm:.025}),/4 GiB/);
  base.stock_mm.length=300;base.stock_mm.width=210;
  assert.equal((await run({action:'prepare'})).reused_count,0,'The large plate now fits the snapshot ceiling');
  base.stock_mm.length=400;base.stock_mm.width=400;
  assert.equal((await run({action:'prepare'})).reused_count,0,'Grids above 2 GiB remain eligible');
  base.stock_mm.length=.2;base.stock_mm.width=.1;
  const manifest=JSON.parse(await readFile(b.snapshot_path,'utf8'));
  await writeFile(join(directory,manifest.columns_file),'corrupted');
  const fallback=await run({action:'prepare'});assert.equal(fallback.reused_count,1);assert(fallback.misses.length);
  assert.deepEqual(fallback.snapshot_files,[a.snapshot_path]);
  const fingerprints=cacheFingerprints(inputs(['A','B']),.1),key=fingerprints.operations[0].prefix_hash;
  const record=JSON.parse(await readFile(join(directory,key+'.cache.json'),'utf8'));record.parent_count=1;
  await writeFile(join(directory,key+'.cache.json'),JSON.stringify(record));
  assert.equal((await run({action:'prepare'})).reused_count,0);
  await assert.rejects(run({action:'prepare',path_ids:['A','A']}),/distinct/);
  await run({action:'prepare'});simulate(['A']);info.cache_inputs=null;
  await assert.rejects(run({action:'checkpoint',through_path_id:'A'}),/input witness/);
  assert.equal(canonical({z:2,a:{y:1,x:0}}),canonical({a:{x:0,y:1},z:2}));
}

await main();
