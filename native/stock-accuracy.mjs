import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,readFile,rm,rmdir,stat,writeFile} from 'node:fs/promises';
import {dirname,extname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {z} from 'zod';

const run=promisify(execFile);
const filePath=z.string().min(1).max(1024);
const vec=z.tuple([z.number(),z.number(),z.number()]);
const tab=z.object({axis:z.enum(['x','y','z']),side:z.union([z.literal(-1),z.literal(1)]),
  bounds_mm:z.object({min:vec,max:vec}).strict()}).strict();
export const stockAccuracySchema=z.object({
  plan_path:filePath,source_step_path:filePath,scope_path:filePath,output_directory:filePath,
  tolerance_mm:z.number().finite().nonnegative().default(.2),deflection_mm:z.number().finite().positive().default(.015),
  tabs:z.array(tab).max(64).optional()
}).strict();

export async function compareStockToModel(request,review=null){
  const args=stockAccuracySchema.parse(request);
  for(const {bounds_mm:b} of args.tabs??[])
    if(b.min.some((v,i)=>v>=b.max[i]))throw Error('Provide ordered min/max XYZ bounds');
  for(const [key,exts] of [['plan_path',['.json']],['source_step_path',['.step','.stp']],['scope_path',['.json']]]){
    if(!isAbsolute(args[key])||!exts.includes(extname(args[key]).toLowerCase())||!(await stat(args[key])).isFile())
      throw Error(key+' must be an absolute '+exts.join(' or ')+' file path');
  }
  if(!isAbsolute(args.output_directory))throw Error('output_directory must be an absolute path for a new directory');
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw Error('MAKERA_PYTHON must be absolute');
  const dir=resolve(args.output_directory);
  await mkdir(dirname(dir),{recursive:true});
  try{await mkdir(dir);}catch(error){if(error.code==='EEXIST')throw Error('Refusing to overwrite an existing output_directory');throw error;}
  const files={metrics_file:join(dir,'metrics.json'),overlay_input_file:join(dir,'overlay-input.json'),overlay_file:join(dir,'overlay.html')};
  const intermediate=join(dir,'measured.tmp.json');
  const extra=review?['review.tmp.json','clusters.json','cluster-samples.npz','clusters.html',
    ...Array.from({length:64},(_,i)=>'C'+String(i+1).padStart(3,'0')+'.png')].map(name=>join(dir,name)):[];
  try{
    if(review)await writeFile(extra[0],JSON.stringify(review),{flag:'wx'});
    await measureAndRender(python,args,files,intermediate,extra[0]);
    const report=JSON.parse(await readFile(intermediate,'utf8'));
    report.binding={overlay_path:files.overlay_file,overlay_sha256:await fileHash(files.overlay_file),
      overlay_input_path:files.overlay_input_file,overlay_input_sha256:await fileHash(files.overlay_input_file)};
    await rm(intermediate);
    await writeFile(files.metrics_file,JSON.stringify(report,null,2),{flag:'wx'});
    const result=comparisonResult(files,report);
    if(!review)return result;
    await rm(extra[0]);
    const raw=await readFile(extra[1]);
    const {release,summary,findings,triage,additional_findings,passage_checks,limitations}=JSON.parse(raw);
    const report_sha256=createHash('sha256').update(raw).digest('hex');
    return {...result,report_path:extra[1],report_sha256,viewer:extra[3],release,summary,passage_checks,additional_findings,limitations,triage,findings};
  }catch(error){
    // Only the fixed artifacts from this newly reserved directory belong to this call.
    for(const path of [intermediate,...Object.values(files),...extra])await rm(path,{force:true});
    await rmdir(dir).catch(e=>{if(e.code!=='ENOTEMPTY')throw e;});
    throw error;
  }
}

async function measureAndRender(python,args,files,intermediate,review){
  const script=name=>fileURLToPath(new URL('../scripts/'+name,import.meta.url));
  const options={timeout:600000,windowsHide:true,maxBuffer:1024*1024};
  try{
    await run(python,[script('compare-stock-to-model.py'),'--plan',args.plan_path,'--step',args.source_step_path,'--scope',args.scope_path,
      '--output',intermediate,'--overlay-input',files.overlay_input_file,'--tolerance-mm',String(args.tolerance_mm),
      '--deflection-mm',String(args.deflection_mm),...(review?['--clusters',review]:args.tabs?['--tabs-json',JSON.stringify(args.tabs)]:[])],options);
    await run(process.execPath,[script('build-stock-accuracy-overlay.mjs'),files.overlay_input_file,files.overlay_file],options);
  }catch(e){throw Error('Stock comparison failed: '+String(e.stderr||e.message).trim().slice(-2000));}
}

async function fileHash(path){
  const digest=createHash('sha256');for await(const data of createReadStream(path))digest.update(data);
  return digest.digest('hex');
}

function comparisonResult(files,report){
  const {provenance:p,metrics:m}=report;
  const metrics={iou:m.iou,scoped_iou:m.scoped_iou,finished_part_iou:m.finished_part_iou,
    finished_part_basis:m.finished_part_basis,finished_part_excess_mm3:m.finished_part_excess_mm3,
    scoped_waste_mm3:m.scoped_waste_mm3,part_outside_scope_mm3:m.part_outside_scope_mm3,release_status:m.release_status,
    excess_mm3:m.excess_mm3,overcut_mm3:m.overcut_mm3,surface_p95_mm:m.surface_p95_mm,
    within_tolerance:m.within_tolerance,tolerance_mm:m.tolerance_mm,pitch_mm:m.pitch_mm};
  return {ok:true,studio_attached:false,...files,
    ...(p.inferred_plan_fields?{inferred_plan_fields:p.inferred_plan_fields}:{}),stock_accuracy:{metrics_file:files.metrics_file,overlay_file:files.overlay_file},
    metrics,release:report.release,scope:{label:report.scope.label,excluded:report.scope.excluded??[]},
    native_stock:{kind:'completed_native_simulation',setup_count:new Set(p.chain.map(row=>row.setup)).size,
      snapshot_count:p.chain.length,final_snapshot_path:p.final_snapshot_path,final_snapshot_sha256:p.final_snapshot_sha256,
      final_columns_sha256:p.final_columns_sha256,source_step_path:p.step_path,source_sha256:p.step_sha256}};
}
