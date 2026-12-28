import {execFile} from 'node:child_process';
import {readFile,writeFile,mkdtemp,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {dirname,isAbsolute,join,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {z} from 'zod';
import {stockAccuracySchema,compareStockToModel} from './stock-accuracy.mjs';

import {clusterTelemetry} from './cluster-telemetry.mjs';

const run=promisify(execFile);
const label=z.string().min(1).max(160);
const vec=z.tuple([z.number(),z.number(),z.number()]);
const box=z.object({min:vec,max:vec}).strict();
const direction=vec.refine(v=>v.some(n=>n!==0),'Direction cannot be zero');
const view=z.enum(['actionable','all']).default('actionable');
const axis=z.enum(['x','y','z']);
const pair=z.tuple([z.number(),z.number()]);
export const stockClusterSchema=stockAccuracySchema.extend({
  passages:z.array(z.object({axis,label,center_mm:pair,diameter_mm:z.number().positive(),interval_mm:pair.optional()}).strict()).max(100).optional(),
  auto_passages:z.boolean().default(true),split_neck_mm:z.number().positive().optional(),
  view,
  regions:z.array(z.object({label,bounds_mm:box,functional:z.boolean().optional(),
    cutter_axis:direction.optional(),feed_direction:direction.optional(),previous_pass_direction:direction.optional(),accepted_excess_reason:label.optional(),
    operation_ids:z.array(label).max(128).optional()}).strict()).max(256).optional(),
  screen_mm:z.number().nonnegative().default(.2),min_core_mm3:z.number().nonnegative().default(.01),
  limit:z.number().int().min(1).max(64).default(24)
});
export const trialComparisonSchema=stockClusterSchema.pick({source_step_path:true,auto_passages:true,screen_mm:true,passages:true,tabs:true}).extend({
  baseline_path:stockAccuracySchema.shape.plan_path,candidate_path:stockAccuracySchema.shape.plan_path,
  baseline_clusters_path:stockAccuracySchema.shape.plan_path.optional(),scope_path:stockAccuracySchema.shape.scope_path.optional(),
  model_scale:z.number().finite().positive().default(1)
}).strict();

export async function compareTrials(request){
  const q=trialComparisonSchema.parse(request);
  for(const [k,v] of Object.entries(q))if(k.endsWith('_path')&&!isAbsolute(v))throw Error(k+' must be absolute.');
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw Error('MAKERA_PYTHON must be absolute');
  const folder=await mkdtemp(join(tmpdir(),'stock-pair-')),file=join(folder,'request.json');
  try{
    await writeFile(file,JSON.stringify(q),{flag:'wx'});
    const script=fileURLToPath(new URL('../scripts/compare-stock-trials.py',import.meta.url));
    const {stdout}=await run(python,[script,file],{timeout:600000,windowsHide:true,maxBuffer:4*1024*1024});
    return {ok:true,studio_attached:false,...JSON.parse(stdout)};
  }catch(e){throw Error((e.stderr||e.message).trim().slice(-1600));}
  finally{await unlink(file).catch(()=>{});await rmdir(folder).catch(()=>{});}
}

export const clusterSelection=z.object({report_path:z.string().min(1).max(1024),cluster_id:z.string().regex(/^C0[0-6][0-9]$/)}).strict();

export async function analyzeStockClusters(request){
  const args=stockClusterSchema.parse(request);
  const input={},options={};
  for(const [k,v] of Object.entries(args))if(k!=='view')(k!=='tabs' && k in stockAccuracySchema.shape?input:options)[k]=v;
  for(const region of [...(args.tabs??[]),...(args.regions??[])])
    if(region.bounds_mm.min.some((v,i)=>v>=region.bounds_mm.max[i]))throw Error('Provide ordered min/max XYZ bounds');
  // Evaluate the full supported ranking once. limit only pages the MCP response.
  const result=await compareStockToModel(input,{...options,limit:64});
  const telemetry=await clusterTelemetry(result.report_path,result,{event:'analysis'});
  return {...result,...page(result,{...args,offset:0}),telemetry};
}

export const clusterPageSchema=z.object({report_path:clusterSelection.shape.report_path,view,
  offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(64).default(24),
  include_telemetry_ids:z.boolean().default(false),priority:z.string().optional(),kind:z.string().optional()}).strict();

export async function savedClusterPage(request){
  const args=clusterPageSchema.parse(request);
  const review=await readReview(args.report_path);
  const telemetry=await clusterTelemetry(args.report_path,review,{includeIds:args.include_telemetry_ids});
  return {ok:true,studio_attached:false,report_path:args.report_path,provenance:review.provenance,telemetry,
    additional_findings:review.additional_findings,...page(review,args)};
}

function page(review,{view,offset,limit,priority,kind}){
  const {triage,findings}=review;
  if(!triage)view='all'; // Legacy reviews have no shape evidence.
  const rows=findings.filter(f=>(view==='all'||f.review?.representative)&&
    (!priority||f.priority===priority)&&(!kind||f.kind===kind));
  return {view,triage,ranked_count:findings.length,total_matches:rows.length,offset,
    next_offset:offset+limit<rows.length?offset+limit:null,
    findings:rows.slice(offset,offset+limit).map(compact)};
}

function compact({id,kind,priority,disposition,volume_mm3,focus_mm,related_regions,details,spread,review,candidate_faces}){
  const depth=details?.target_distance_sample_mm;
  return {id,kind,priority,disposition,volume_mm3,focus_mm,related_regions,blocked_mm:details?.blocked_mm,
    shape:spread?.shape,span_mm:spread?.principal_span_mm,face:candidate_faces?.[0]?.index,
    p95_mm:depth?.p95,peak_mm:depth?.maximum,review};
}

async function readReview(path){
  if(!isAbsolute(path)||basename(path)!=='clusters.json')throw Error('Use an absolute clusters.json report_path');
  const raw=await readFile(path);
  const review=JSON.parse(raw);
  review.report_sha256=createHash('sha256').update(raw).digest('hex');
  if(review.version!==1||!Array.isArray(review.findings))throw Error('Invalid cluster report');
  return review;
}

async function selected(request){
  const {report_path,cluster_id}=clusterSelection.parse(request);
  const review=await readReview(report_path);
  const finding=review.findings.find(f=>f.id===cluster_id);
  if(review.version!==1||!finding)throw Error('Unknown stock cluster');
  return {report_path,cluster_id,finding,review};
}

export const clusterBatch=clusterSelection.omit({cluster_id:true}).extend({
  cluster_ids:z.array(clusterSelection.shape.cluster_id).min(1).max(6)
    .refine(ids=>new Set(ids).size===ids.length,'Choose distinct clusters')
});

export async function inspectStockClusters(request,images){
  const {report_path,cluster_ids}=clusterBatch.parse(request);
  const review=await readReview(report_path);
  const findings=cluster_ids.map(id=>{
    const finding=review.findings.find(f=>f.id===id);
    if(!finding)throw Error('Unknown stock cluster '+id);
    return finding;
  });
  const figures=findings.map(f=>join(dirname(report_path),f.id+'.png'));
  for(const [i,image] of figures.entries()){
    const bytes=await readFile(image);
    const sha=createHash('sha256').update(bytes).digest('hex');
    if(sha!==findings[i].figure_sha256)throw Error('Cluster section image changed for '+findings[i].id);
    images?.push({type:'image',mimeType:'image/png',data:bytes.toString('base64')});
  }
  const telemetry=await clusterTelemetry(report_path,review,{event:'inspection',ids:cluster_ids});
  return {ok:true,studio_attached:false,telemetry,figures,findings,frame:review.frame,pitch_mm:review.pitch_mm,
    limitations:review.limitations};
}

export async function inspectStockCluster(request,images){
  const {report_path,cluster_id}=clusterSelection.parse(request);
  const {findings,...rest}=await inspectStockClusters({report_path,cluster_ids:[cluster_id]},images);
  return {...rest,finding:findings[0]};
}

export async function traceStockCluster(request){
  const {report_path,cluster_id,review}=await selected(request);
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw Error('MAKERA_PYTHON must be absolute');
  const script=fileURLToPath(new URL('../scripts/trace-stock-cluster.py',import.meta.url));
  const result=await run(python,[script,report_path,cluster_id],{timeout:600000,windowsHide:true,maxBuffer:4*1024*1024});
  const trace=JSON.parse(result.stdout);
  const telemetry=await clusterTelemetry(report_path,review,{event:'trace',ids:[cluster_id]});
  return {ok:true,studio_attached:false,...trace,telemetry};
}
