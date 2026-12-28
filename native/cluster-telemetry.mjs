import {createHash} from 'node:crypto';
import {appendFile,mkdir,readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {homedir} from 'node:os';

const defaultDirectory=join(homedir(),'.toolpath-copilot','logs');
let pending=Promise.resolve();

// Keep history outside the immutable analysis, even for read-only input reports.
// Serialize only the short journal update. Telemetry failures never fail a CAM call.
export function clusterTelemetry(path,review,{event='list',ids=[],includeIds=false}={}){
  const run=pending.then(()=>snapshot(path,review,event,ids,includeIds));
  pending=run.catch(()=>{});
  return run.catch(()=>({status:'unavailable'}));
}

async function snapshot(path,review,event,ids,includeIds){
  const root=process.env.MAKERA_EVENT_LOG?dirname(process.env.MAKERA_EVENT_LOG):defaultDirectory;
  const dir=join(root,'cluster-telemetry');
  const canonical=resolve(path);
  const key=createHash('sha256').update(process.platform==='win32'?canonical.toLowerCase():canonical)
    .update('\0').update(review.report_sha256).digest('hex');
  const file=join(dir,key+'.jsonl');
  const inspected=new Set(),traced=new Set();
  let status='ok';
  try{
    const log=await readFile(file,'utf8');
    for(const line of log.split('\n').filter(Boolean)){
      try{
        const entry=JSON.parse(line);
        if(entry.report_sha256!==review.report_sha256)throw Error('Different report');
        for(const id of entry.inspected_ids)inspected.add(id);
        for(const id of entry.traced_ids)traced.add(id);
      }catch{status='partial';}
    }
  }catch(error){if(error.code!=='ENOENT')status='partial';}
  if(event==='inspection')for(const id of ids)inspected.add(id);
  if(event==='trace')for(const id of ids)traced.add(id);
  const ranked=review.findings.map(r=>r.id);
  const history={inspected_ids:ranked.filter(id=>inspected.has(id)),
    uninspected_ids:ranked.filter(id=>!inspected.has(id)),traced_ids:ranked.filter(id=>traced.has(id))};
  const counts={inspected:history.inspected_ids.length,uninspected:history.uninspected_ids.length,
    traced:history.traced_ids.length};
  const summary=describe(review,counts);
  if(event!=='list'){
    const entry={version:1,at:new Date().toISOString(),event,ids,report_path:path,
      report_sha256:review.report_sha256,status,...summary,...history};
    try{
      await mkdir(dir,{recursive:true});
      await appendFile(file,JSON.stringify(entry)+'\n');
    }catch{status='unavailable';}
  }
  if(event==='inspection'||event==='trace')return {status,counts};
  return {status,...summary,...(includeIds?history:{})};
}

function describe({findings,additional_findings=0,metrics={},triage},counts){
  const ranked=findings.length;
  const actionable=triage?findings.filter(r=>r.review?.representative).length:null;
  return {scoped_iou:metrics.scoped_iou??null,finished_part_iou:metrics.finished_part_iou??null,
    finished_part_basis:metrics.finished_part_basis??null,
    counts:{detected:ranked+additional_findings,ranked,previews:additional_findings,actionable,
      summarized:actionable===null?null:ranked-actionable,...counts},
    ranked_distribution:{
      volume_mm3:percentiles(findings.map(r=>r.volume_mm3)),
      depth_p95_mm:percentiles(findings.map(r=>r.details?.target_distance_sample_mm?.p95)),
      peak_mm:percentiles(findings.map(r=>r.details?.target_distance_sample_mm?.maximum)),
      shape:histogram(findings.map(r=>r.spread?.shape??'unknown')),
      long_axis:histogram(findings.map(r=>orientation(r.spread?.long_axis))),
      short_axis:histogram(findings.map(r=>orientation(r.spread?.short_axis)))
    }};
}

function percentiles(values){
  const xs=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!xs.length)return {n:0};
  const p=q=>xs[Math.ceil(q*xs.length)-1];
  return {n:xs.length,p50:p(.5),p90:p(.9),p95:p(.95),max:xs.at(-1)};
}

function histogram(values){
  const result=Object.create(null);
  for(const key of values)result[key]=(result[key]??0)+1;
  return result;
}

function orientation(axis){
  if(!axis)return 'unknown';
  const i=axis.findIndex(v=>Math.abs(v)>=Math.cos(Math.PI/12));
  return i<0?'oblique':'xyz'[i];
}
