import {readFile,writeFile,mkdir,rename,unlink} from 'node:fs/promises';
import {join,isAbsolute,extname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {z} from 'zod';
import {STUDIO_STOCK_SHA,DEXEL_STOCK_SHA,MAX_NATIVE_STOCK_BYTES,exportSimulationStock,loadSimulationStock,validateStockCompletion} from './simulation-stock.mjs';

const VERSION=1;
export const simulationCacheSchema=z.object({action:z.enum(['prepare','checkpoint']),
  cache_directory:z.string().min(1).max(1024),source_step_path:z.string().min(1).max(1024),
  model_id:z.number().int().positive().optional(),path_ids:z.array(z.string().min(1)).min(1).max(100),
  grid_pitch_mm:z.union([z.literal(0.1),z.literal(0.05),z.literal(0.025)]).default(0.1),
  through_path_id:z.string().min(1).optional()
}).strict();

export async function simulationCache(api,request){
  const args=simulationCacheSchema.parse(request),started=Date.now();
  if(!isAbsolute(args.cache_directory)||!isAbsolute(args.source_step_path))throw Error('Cache and source paths must be absolute');
  if(!['.step','.stp'].includes(extname(args.source_step_path).toLowerCase()))throw Error('Cache source must be the immutable source STEP');
  if(new Set(args.path_ids).size!==args.path_ids.length)throw Error('Cache operation IDs must be distinct and ordered');
  if(args.action==='prepare'&&(await api.simulationstatus()).active)throw Error('Exit Preview before preparing a simulation cache');
  if(args.action==='prepare')await api.stockseedclear();
  const source_sha256=hash(await readFile(args.source_step_path));
  const inputs=await api.simulationcacheinputs({...args,source_sha256});
  const fingerprints=cacheFingerprints(inputs,args.grid_pitch_mm);
  await mkdir(args.cache_directory,{recursive:true});
  const result=args.action==='prepare'?await prepareCache(api,args,fingerprints):await checkpointCache(api,args,fingerprints);
  if(args.action==='prepare'&&result.remaining_path_ids.length)
    await api.simulationcachearm({model_id:args.model_id,source_sha256,path_ids:result.remaining_path_ids});
  return {ok:true,...result,elapsed_ms:Date.now()-started};
}

export function cacheFingerprints(inputs,pitch){
  const stock=inputs.base.stock_mm;
  if(Math.ceil(stock.length/pitch)*Math.ceil(stock.width/pitch)*164>MAX_NATIVE_STOCK_BYTES)
    throw Error('Stock grid exceeds the 4 GiB snapshot limit at this pitch; use ordinary simulation without caching');
  const base_hash=hash(canonical({version:VERSION,studio:STUDIO_STOCK_SHA,dexel:DEXEL_STOCK_SHA,pitch,base:inputs.base}));
  let parent=base_hash;
  const operations=inputs.operations.map(({id,path,geometry})=>{
    // Keep every unknown field; omit only known labels, display state and timing.
    const {pathName,showstate,processingTime,...settings}=path;
    settings.tools=settings.tools?.map(({toolName,...tool})=>tool);
    const input_hash=hash(canonical({settings,geometry}));
    const prefix_hash=hash(canonical({parent,input_hash}));parent=prefix_hash;
    return {id,input_hash,prefix_hash};
  });
  return {base_hash,operations};
}

async function prepareCache(api,args,fingerprints){
  if((await api.simulationstatus()).active)throw Error('Exit Preview before preparing a simulation cache');
  const misses=[];
  for(let count=fingerprints.operations.length;count>0;count--){
    const record=await readCacheRecord(args.cache_directory,fingerprints,count,misses);
    if(!record)continue;
    const all_cached=count===fingerprints.operations.length;
    const load=all_cached?null:await loadSimulationStock(api,{path:record.snapshot_path,source_step_path:args.source_step_path,model_id:args.model_id},
      {cache_prefix_hash:record.operations.at(-1).prefix_hash});
    return {action:'prepare',reused_count:count,cached_path_ids:args.path_ids.slice(0,count),
      remaining_path_ids:args.path_ids.slice(count),snapshot_path:record.snapshot_path,all_cached,
      snapshot_files:record.snapshot_files,
      staged_for_next_simulation:!all_cached,load,misses,
      note:all_cached?'Result is on disk; no live Preview was started.':'Simulate remaining operations in order; checkpoint after any completed prefix. Reload before restarting a suffix.'};
  }
  return {action:'prepare',reused_count:0,remaining_path_ids:args.path_ids,all_cached:false,staged_for_next_simulation:false,misses,
    note:'No valid prefix. Simulate from the blank; checkpoint after any completed prefix.'};
}

async function readCacheRecord(directory,fingerprints,count,misses=[],verifyPayload=true){
  const expected=fingerprints.operations.slice(0,count),key=expected.at(-1).prefix_hash;
  try{
    const record=JSON.parse(await readFile(join(directory,key+'.cache.json'),'utf8'));
    if(record.version!==VERSION||record.base_hash!==fingerprints.base_hash||canonical(record.operations)!==canonical(expected))throw Error('Cache fingerprint/history mismatch');
    const snapshot_path=join(directory,record.snapshot_file);
    if(!/^[a-f0-9-]+\.stock\.json$/.test(record.snapshot_file))throw Error('Invalid cache snapshot name');
    const bytes=await readFile(snapshot_path);
    if(hash(bytes)!==record.manifest_sha256)throw Error('Cache stock manifest hash mismatch');
    const stock=JSON.parse(bytes);
    if(stock.studio_sha256!==STUDIO_STOCK_SHA||stock.dexel_sha256!==DEXEL_STOCK_SHA)throw Error('Cache engine build mismatch');
    validateStockCompletion(stock.completion,stock.completion?.path_ids);
    const simulated=expected.slice(record.parent_count).map(op=>op.id);
    if(!Number.isInteger(record.parent_count)||record.parent_count<0||record.parent_count>=count)throw Error('Invalid cache parent');
    if(!simulated.length||canonical(stock.completion.path_ids)!==canonical(simulated))throw Error('Cache completion history mismatch');
    let snapshot_files=[];
    if(record.parent_count){
      const parent=await readCacheRecord(directory,fingerprints,record.parent_count,misses,false);
      if(!parent||stock.seed?.source_sha256!==parent.stock.sha256||stock.seed?.source_snapshot_path!==parent.snapshot_path||
        stock.seed?.applied!==1||stock.seed?.readback_sha256!==stock.seed?.prepared_sha256)throw Error('Cache seed lineage mismatch');
      snapshot_files=parent.snapshot_files;
    }else if(stock.seed)throw Error('Cache root must start from the native blank');
    if(!/^[a-f0-9-]+\.stock\.columns\.bin\.gz$/.test(stock.columns_file))throw Error('Invalid cache payload name');
    if(verifyPayload){
      const raw=gunzipSync(await readFile(join(directory,stock.columns_file)),{maxOutputLength:MAX_NATIVE_STOCK_BYTES});
      if(raw.length!==stock.meta.byte_length||hash(raw)!==stock.sha256)throw Error('Cache stock payload hash mismatch');
    }
    return {...record,snapshot_path,stock,snapshot_files:[...snapshot_files,snapshot_path]};
  }catch(error){
    if(error.code!=='ENOENT'&&misses.length<10)misses.push({count,reason:error.message.slice(0,200)});
    return null;
  }
}

async function checkpointCache(api,args,fingerprints){
  const count=args.path_ids.indexOf(args.through_path_id)+1;
  if(!count)throw Error('checkpoint requires through_path_id from the ordered path_ids');
  const info=await api.stockcaptureinfo({model_id:args.model_id});
  if(info.completion.completion_evidence?.native_finished_observation?.finished&&
    info.completion.playback?.value!==info.completion.playback?.maximum)
    throw Error('Native stock finished but Preview has not settled at its endpoint. Wait for simulation_status; if it stays inconsistent, exit and run ordinary full simulation. No checkpoint was saved.');
  validateStockCompletion(info.completion,info.completion?.path_ids);
  if(!info.cache_inputs)throw Error('Prepare the cache before starting the simulation to bind its input witness');
  const witnessed=cacheFingerprints(info.cache_inputs,args.grid_pitch_mm);
  const simulated=info.completion.path_ids,first=args.path_ids.indexOf(simulated[0]);
  if(first<0||canonical(simulated)!==canonical(args.path_ids.slice(first,count)))throw Error('Completed simulation is not the requested contiguous prefix/suffix');
  if(witnessed.base_hash!==fingerprints.base_hash||canonical(witnessed.operations.map(op=>op.input_hash))!==
    canonical(fingerprints.operations.slice(first,count).map(op=>op.input_hash)))throw Error('Simulation inputs changed; refusing checkpoint');
  if(Math.abs(info.meta.pitch_mm-args.grid_pitch_mm)>1e-6)throw Error('Completed simulation pitch differs from cache pitch');
  if(first){
    const parent=await readCacheRecord(args.cache_directory,fingerprints,first);
    if(!parent||info.seed?.source_snapshot_path!==parent.snapshot_path||info.seed?.source_sha256!==parent.stock.sha256)
      throw Error('Simulation did not load the matching cached prefix');
  }else if(info.seed)throw Error('First cached prefix must start from the native blank');
  const existing=await readCacheRecord(args.cache_directory,fingerprints,count);
  if(existing)return {action:'checkpoint',stored:false,count,snapshot_path:existing.snapshot_path};
  const name=randomUUID()+'.stock.json',path=join(args.cache_directory,name);
  const exported=await exportSimulationStock(api,{path,source_step_path:args.source_step_path,model_id:args.model_id});
  const record={version:VERSION,base_hash:fingerprints.base_hash,operations:fingerprints.operations.slice(0,count),parent_count:first,
    snapshot_file:name,manifest_sha256:hash(await readFile(path))};
  const target=join(args.cache_directory,record.operations.at(-1).prefix_hash+'.cache.json'),temporary=target+'.'+randomUUID()+'.tmp';
  try{await writeFile(temporary,JSON.stringify(record,null,2)+'\n',{flag:'wx'});await rename(temporary,target);}
  finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
  return {action:'checkpoint',stored:true,count,snapshot_path:path,compressed_bytes:exported.bytes,
    simulated_path_ids:simulated,cached_path_ids:args.path_ids.slice(0,first)};
}

export function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).filter(key=>value[key]!==undefined).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
  return JSON.stringify(value);
}
function hash(bytes){return createHash('sha256').update(bytes).digest('hex');}
