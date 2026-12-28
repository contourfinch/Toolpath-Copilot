import {mkdir,readFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {z} from 'zod';
import {simulationCache,simulationCacheSchema} from './simulation-cache.mjs';
import {exportSimulationStock,loadSimulationStock} from './simulation-stock.mjs';
import {inspectPassages,passageFields} from './stock-inspections.mjs';
import {finishSimulation} from './simulation-finish.mjs';
import {requireNewFile} from './prepare-setup.mjs';

export function setupPreviewSchema(camera){
  const file=z.string().min(1).max(1024);
  return simulationCacheSchema.pick({source_step_path:true,model_id:true,path_ids:true,grid_pitch_mm:true}).extend({
    incoming_stock_path:file.optional(),snapshot_path:file.optional(),cache_directory:file.optional(),
    image_path:file.optional(),camera:camera.optional(),passage_check:z.object(passageFields).strict().optional()
  }).strict().refine(r=>!!r.cache_directory!==!!r.snapshot_path,'Provide snapshot_path OR cache_directory')
    .refine(r=>!r.cache_directory||!r.incoming_stock_path,'Use snapshot_path with incoming stock. Cache is only for repeated blank-rooted work.')
    .refine(r=>new Set(r.path_ids).size===r.path_ids.length,'Path IDs must be distinct and ordered');
}

export async function setupPreview(api,request,start,recordTime){
  const {incoming_stock_path,snapshot_path,cache_directory,image_path,camera,passage_check,...plan}=request;
  if((await api.simulationstatus()).active)throw Error('Exit Preview before simulating a new setup');
  if(snapshot_path)await requireNewFile(snapshot_path,'.json');
  if(image_path){await requireNewFile(image_path,'.png');await mkdir(dirname(image_path),{recursive:true});}
  const source={source_step_path:plan.source_step_path,model_id:plan.model_id};
  const result={ok:true,completed:false,live_preview:false,planned_path_ids:plan.path_ids};
  const cache=cache_directory?{...plan,cache_directory}:null;
  try{
    if(incoming_stock_path){
      result.incoming=await loadSimulationStock(api,{...source,path:incoming_stock_path});
      if(!result.incoming.staged_for_next_simulation||Math.abs(result.incoming.grid_pitch_mm-plan.grid_pitch_mm)>1e-6)
        throw Error('Incoming stock pitch differs. Inspect the staged stock before starting.');
    }else if(cache){
      result.cache=await simulationCache(api,{...cache,action:'prepare'});
    }else await api.stockseedclear();
    if(result.cache?.all_cached&&!image_path&&!camera){
      result.snapshot_files=result.cache.snapshot_files;
      result.completed=true;
    }else{
      // Disk hits cannot provide a live view. A requested capture needs real playback.
      const ids=result.cache&&!result.cache.all_cached?result.cache.remaining_path_ids:plan.path_ids;
      result.simulated_path_ids=ids;
      await start({path_ids:ids,grid_pitch_mm:plan.grid_pitch_mm});
      result.live_preview=true;
      const finish={path_ids:ids,wait_seconds:45,export_stock:snapshot_path?{...source,path:snapshot_path}:undefined};
      Object.assign(result,await finishSimulation(api,finish,args=>exportSimulationStock(api,args,ids)));
      recordTime(result.state);
      if(!result.completed){
        result.continue_with={tool:'simulation_finish',...finish,wait_only:result.wait_only};
        if(cache)result.checkpoint_after_finish={...cache,action:'checkpoint',through_path_id:plan.path_ids.at(-1)};
        return result;
      }
      if(cache&&!result.cache.all_cached){
        result.checkpoint=await simulationCache(api,{...cache,action:'checkpoint',through_path_id:plan.path_ids.at(-1)});
        result.snapshot_files=[...(result.cache.snapshot_files??[]),result.checkpoint.snapshot_path];
      }else result.snapshot_files=result.cache?.snapshot_files??[result.snapshot.path];
      await capture(api,image_path,camera,result);
    }
    if(passage_check){
      result.passages=await inspectPassages({...passage_check,snapshot_path:result.snapshot_files.at(-1),source_step_path:plan.source_step_path});
      result.requires_review=result.passages.measurements.some(m=>m.requires_review);
    }
    return result;
  }catch(error){
    return {...result,ok:false,error:error.message,
      next:'Inspect the returned state and simulation_status. Keep any completed snapshot. Retry only the failed stage, never duplicate startup.'};
  }
}

async function capture(api,image_path,camera,result){
  const display=await api.simulationdisplay({material:true,model:false,texture:false,tool:false,toolpaths:false});
  if(!display.ok)throw Error('Simulation display failed');
  if(camera){
    const restored=await api.camerarestore({camera});
    if(!restored.ok)throw Error('Camera restore failed');
    result.camera=restored.camera;
  }
  if(image_path){
    await requireNewFile(image_path,'.png');
    const capture=await api.captureviewport({path:image_path});
    if(capture.ok===false)throw Error(capture.error||'Capture failed');
    result.image_path=image_path;
  }
}

export async function previewImage(response){
  const file=response.structuredContent?.image_path;
  if(file&&!response.isError){
    try{response.content.push({type:'image',mimeType:'image/png',data:(await readFile(file)).toString('base64')});}
    catch(error){response.content.push({type:'text',text:'Read the saved image separately: '+error.message});}
  }
  return response;
}
