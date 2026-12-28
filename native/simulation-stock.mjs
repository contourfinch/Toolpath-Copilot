import {readFile,writeFile,access,mkdir,mkdtemp,unlink,rmdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {dirname,basename,extname,isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {z} from 'zod';

const run=promisify(execFile);
export const STUDIO_STOCK_SHA='976d91960ca0a517d8d2b5bad54fdacd0d9e28798c7149632527dc08af8430ae';
export const DEXEL_STOCK_SHA='45c0a5f13e6fe26befd4c33e7780de6df0caf84845facd65389f7f3551693bfb';
export const MAX_NATIVE_STOCK_BYTES=4*1024*1024*1024;
export const simulationStockSchema=z.object({path:z.string().min(1).max(1024),
  source_step_path:z.string().min(1).max(1024),model_id:z.number().int().positive().optional()}).strict();
export const simulationLoadStockSchema=simulationStockSchema.extend({
  max_reorientation_gap_mm:z.number().finite().nonnegative().max(10).optional()
    .describe('Maximum air gap to fill if reorientation exceeds 20 native intervals. Default: two native grid cells. Adds material only; reported in reload_adjustment. Zero forbids gap filling.')
});

export async function initializeStockSupport(api,executable){
  const module_path=join(dirname(executable),'dexeltool.dll');
  if(sha(await readFile(module_path))!==DEXEL_STOCK_SHA)throw Error('Dexel build changed; native stock offsets require revalidation');
  return api.stockinitialize({module_path});
}

export async function exportSimulationStock(api,request,expectedPathIds){
  const args=simulationStockSchema.parse(request),source_sha256=await sourceHash(args.source_step_path);
  requireSnapshotPath(args.path);
  const columnsPath=args.path.slice(0,-5)+'.columns.bin.gz';
  await requireNewFile(args.path);await requireNewFile(columnsPath);
  const info=await api.stockcaptureinfo({model_id:args.model_id});
  validateStockCompletion(info.completion,expectedPathIds??info.completion.path_ids);
  const raw=await readStockBytes(api.stockcapturebytes,info.meta.byte_length);
  if(raw.length!==info.meta.byte_length||raw.length>MAX_NATIVE_STOCK_BYTES)throw Error('Captured native stock length mismatch');
  let seed=info.seed;
  if(seed){
    if(seed.source_frame_sha256!==source_sha256)throw Error('Export source STEP differs from the loaded stock frame');
    const readback=await readStockBytes(api.stockseedreadback,info.meta.byte_length);
    seed={...seed,readback_sha256:sha(readback)};
    if(seed.readback_sha256!==seed.prepared_sha256)throw Error('Native initial stock read-back differs from prepared saved stock');
  }
  const engine_to_source_column_major=multiplyRigid(inverseRigid(info.frame.source_to_world_column_major),translation(info.renderer_offset_mm));
  const rotary=rotaryStockFrame(info);
  const record={format_version:1,...(rotary?{stock_mode:'rotary',rotary_stock:rotary}:{}),studio_sha256:STUDIO_STOCK_SHA,dexel_sha256:DEXEL_STOCK_SHA,
    source_sha256,source_model_id:info.frame.model_id,source_to_world_column_major:info.frame.source_to_world_column_major,
    engine_to_source_column_major,engine_bounds_mm:{min:[info.meta.xy_bounds[0],info.meta.xy_bounds[1],0],
      max:[info.meta.xy_bounds[2],info.meta.xy_bounds[3],info.meta.z_max_mm]},
    meta:info.meta,columns_file:basename(columnsPath),sha256:sha(raw),completion:info.completion,seed};
  const compressed=gzipSync(raw);await mkdir(dirname(args.path),{recursive:true});
  await writeFile(columnsPath,compressed,{flag:'wx'});
  try{await writeFile(args.path,JSON.stringify(record,null,2)+'\n',{flag:'wx'});}
  catch(error){await unlink(columnsPath);throw error;}
  return {ok:true,path:args.path,columns_path:columnsPath,bytes:compressed.length,native_columns:info.meta.nx*info.meta.ny,
    native_pitch_mm:info.meta.pitch_mm,sha256:record.sha256,source_sha256,engine_to_source_column_major,
    engine_bounds_mm:record.engine_bounds_mm,stock_mode:record.stock_mode??'three_axis',cumulative:!!seed,sampling:seed?.sampling??'Native initial blank',
    scope:'Completed native simulator material, not a physical machining certificate'};
}

// Rotary capture is accepted only when the native grid is the axis-aligned
// cylinder box: engine X spans the length and Y/Z span the diameter.
export function rotaryStockFrame(info){
  if(info.frame.stock_mode!=='rotary')return null;
  const {meta,frame}=info,diameter=frame.stock_diameter_mm,length=frame.stock_mm?.length,tolerance=meta.pitch_mm+1e-4;
  const spans=[meta.xy_bounds[2]-meta.xy_bounds[0],meta.xy_bounds[3]-meta.xy_bounds[1],meta.z_max_mm];
  if(!(diameter>0)||!(length>0)||[length,diameter,diameter].some((value,i)=>Math.abs(spans[i]-value)>tolerance))
    throw Error('Rotary native grid does not match the cylindrical stock length and diameter');
  return {axis:'engine_x',length_mm:length,diameter_mm:diameter,axis_engine_yz_mm:[(meta.xy_bounds[1]+meta.xy_bounds[3])/2,meta.z_max_mm/2]};
}

// Native stock grids can exceed Frida's 128 MiB message limit; read them in bounded slices.
export const STOCK_TRANSFER_CHUNK_BYTES=32*1024*1024;
export async function readStockBytes(read,total,chunk=STOCK_TRANSFER_CHUNK_BYTES){
  if(!Number.isSafeInteger(total)||total<0||total>MAX_NATIVE_STOCK_BYTES)throw Error('Unsupported native stock length');
  if(!Number.isSafeInteger(chunk)||chunk<=0)throw Error('Invalid stock transfer chunk size');
  const parts=[];
  for(let offset=0;offset<total;offset+=chunk){
    const part=Buffer.from(await read(offset,Math.min(chunk,total-offset)));
    if(part.length!==Math.min(chunk,total-offset))throw Error('Native stock transfer slice length mismatch');
    parts.push(part);
  }
  return Buffer.concat(parts,total);
}

export async function loadSimulationStock(api,request,{cache_prefix_hash}={}){
  const args=simulationLoadStockSchema.parse(request),source_sha256=await sourceHash(args.source_step_path);
  requireSnapshotPath(args.path);
  const record=JSON.parse(await readFile(args.path,'utf8'));
  if(record.source_sha256!==source_sha256)throw Error('Saved stock and target source STEP hashes differ');
  if(record.stock_mode==='rotary')throw Error('Rotary native stock supports export only; reload requires ordinary rectangular 3-axis stock');
  validateStockCompletion(record.completion,record.completion?.path_ids);
  const context=await api.stockframe({model_id:args.model_id});
  const source_to_engine_column_major=multiplyRigid(translation(context.world_stock_min_mm.map(v=>-v)),context.source_to_world_column_major);
  const directory=await mkdtemp(join(tmpdir(),'makera-native-stock-'));
  const paths=Object.fromEntries(['target','seed','report'].map(name=>[name,join(directory,name+(name==='seed'?'.bin':'.json'))]));
  try{
    await writeFile(paths.target,JSON.stringify({source_sha256,source_to_engine_column_major,stock_mm:context.stock_mm,
      max_reorientation_gap_mm:args.max_reorientation_gap_mm}));
    const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
    await run(python,[fileURLToPath(new URL('../scripts/reframe-native-stock.py',import.meta.url)),
      '--snapshot',args.path,'--target',paths.target,'--output',paths.seed,'--report',paths.report],
      {timeout:180000,maxBuffer:1024*1024,windowsHide:true});
    const prepared=JSON.parse(await readFile(paths.report,'utf8'));
    const grid_pitch_mm=[0.1,0.05,0.025].find(value=>Math.abs(value-prepared.meta.pitch_mm)<1e-6);
    if(grid_pitch_mm===undefined)throw Error('Saved native pitch is unsupported by simulation_start');
    if(sha(await readFile(paths.seed))!==prepared.prepared_sha256)throw Error('Prepared stock hash mismatch');
    const descriptor={source_sha256:record.sha256,prepared_sha256:prepared.prepared_sha256,
      source_frame_sha256:source_sha256,source_snapshot_path:args.path,sampling:prepared.sampling,
      reload_adjustment:prepared.meta.reload_adjustment??null,...(cache_prefix_hash?{simulation_cache_prefix_hash:cache_prefix_hash}:{})};
    const result=await api.stockseedload({path:paths.seed,model_id:context.model_id,context,meta:prepared.meta,descriptor});
    return {...result,grid_pitch_mm,source_snapshot_path:args.path,source_sha256:record.sha256,prepared_sha256:prepared.prepared_sha256,
      sampling:prepared.sampling,reload_adjustment:descriptor.reload_adjustment,model_id:context.model_id,
      note:'Staged for the next simulation in this unchanged project/pose. Use the returned pitch. Simulation stock is not persisted in the CAM project.'};
  }catch(error){throw Error(`Native stock reload failed: ${(error.stderr||error.message).trim().slice(-2000)}`);}
  finally{
    for(const path of Object.values(paths))await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
    await rmdir(directory);
  }
}

async function sourceHash(path){
  if(!isAbsolute(path)||!['.step','.stp'].includes(extname(path).toLowerCase()))throw Error('source_step_path must name the common absolute source STEP file');
  return sha(await readFile(path));
}

function requireSnapshotPath(path){if(!isAbsolute(path)||extname(path).toLowerCase()!=='.json')throw Error('path must be an absolute native stock JSON snapshot');}
async function requireNewFile(path){try{await access(path);throw Error('Refusing to overwrite stock snapshot: '+path);}catch(error){if(error.code!=='ENOENT')throw error;}}
function sha(bytes){return createHash('sha256').update(bytes).digest('hex');}

export function validateStockCompletion(state,expected){
  const observation=state?.completion_evidence?.native_finished_observation,engine=state?.engine,playback=state?.playback;
  if(!Array.isArray(expected)||!expected.length||JSON.stringify(state.path_ids)!==JSON.stringify(expected)||
    observation?.finished!==true||JSON.stringify(observation.path_ids)!==JSON.stringify(expected)||
    engine?.pending_load!==false||engine?.pending_seek!==false||!(playback?.maximum>0)||playback.value!==playback.maximum)
    throw Error('Native stock requires a settled, witnessed completed simulation and matching operations');
}

export function multiplyRigid(a,b){
  return Array.from({length:16},(_,i)=>{const r=i%4,c=Math.floor(i/4);return [0,1,2,3].reduce((n,k)=>n+a[k*4+r]*b[c*4+k],0);});
}

export function inverseRigid(matrix){
  if(!Array.isArray(matrix)||matrix.length!==16||!matrix.every(Number.isFinite)||
    [3,7,11].some(i=>Math.abs(matrix[i])>1e-5)||Math.abs(matrix[15]-1)>1e-5)throw Error('Source model frame must be a rigid 4x4 matrix');
  const result=[matrix[0],matrix[4],matrix[8],0,matrix[1],matrix[5],matrix[9],0,matrix[2],matrix[6],matrix[10],0,0,0,0,1];
  const identity=multiplyRigid(result,matrix);
  for(let i=0;i<12;i++)if(Math.abs(identity[i]-(i%5===0?1:0))>1e-5)throw Error('Source model frame includes scaling or shear');
  const determinant=matrix[0]*(matrix[5]*matrix[10]-matrix[9]*matrix[6])-matrix[4]*(matrix[1]*matrix[10]-matrix[9]*matrix[2])+matrix[8]*(matrix[1]*matrix[6]-matrix[5]*matrix[2]);
  if(determinant<0)throw Error('Source model frame includes reflection');
  for(let r=0;r<3;r++)result[12+r]=-[0,1,2].reduce((n,k)=>n+result[k*4+r]*matrix[12+k],0);
  return result;
}

export function translation(values){return [1,0,0,0,0,1,0,0,0,0,1,0,...values,1];}
