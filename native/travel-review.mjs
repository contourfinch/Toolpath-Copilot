import {z} from 'zod';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {saveProjectBackup,backupAndResetProject} from './project-backup.mjs';
import {requireNewFile} from './prepare-setup.mjs';
import {getToolDetails} from './tool-library.mjs';

export const material=z.string().trim().min(1).max(100);
const id=z.string().min(1).max(128),file=z.string().min(1).max(1024);
export const trialSchema=z.object({id,material,backup_path:file,rejected_path:file,
  stepDown:z.number().positive().finite().optional(),stepOverMM:z.number().positive().finite().optional(),
  minimum_saving_pct:z.number().min(0).max(100).default(1)}).strict();
export const rollbackSchema=z.object({backup_path:file,rejected_path:file}).strict();
const round=x=>Math.round(x*1000)/1000;

export async function reviewTravel(api,stockMaterial){
  const motion=await api.pathgeometry({include_motion_metrics:true});
  const state=await api.setups();
  const objects=state.setups.some(s=>s.paths.some(p=>p.type===6&&p.bounding===2))?(await api.objects({})).objects:[];
  return {motion,review:screenTravel(state,motion,objects,stockMaterial)};
}

export function screenTravel(state,motion,objects,stockMaterial,lookup=getToolDetails){
  const cache=new Map(),reports=[],byId=new Map(motion.operations.map(o=>[o.id,o.motion_metrics]));
  for(const s of state.setups){
    const previous=[];
    for(const p of s.paths){
      const metric=byId.get(p.id),t=p.tools.length===1?p.tools[0]:null;
      if(!metric||!t)continue;
      const relief=p.type===6,layered=relief&&p.finishing?.[0]===false;
      const profile=stockMaterial?profileFor(t,stockMaterial,cache,lookup):null;
      const shape=footprint(p,s.active?objects:[]);
      const overlaps=relief?previous.map(b=>overlap(shape,b)).filter(Boolean):[];
      if(layered)previous.push(shape);
      const issues=[];
      const length=metric.displayed_path_length_mm;
      const layers=layered&&t.stepDown>0?Math.ceil((p.depth.endDepth-(p.depth.startDepth??0))/t.stepDown):null;
      const flags=profile?profileDeltas(t,profile):null;
      if(metric.percent_of_total>=30)issues.push('dominant_share');
      if(layered&&overlaps.some(x=>x.shared_outline||x.xy_box_coverage_pct>=80))issues.push('repeated_window');
      if(layered&&flags?.stepDown?.ratio<=.75)issues.push('fine_depth_layers');
      if(flags&&Object.values(flags).some(x=>x?.ratio>1.001))issues.push('above_profile');
      const trial=!!(layered&&t.toolType===1&&length>0&&motion.totals.complete&&profile&&layers>1&&
        issues.includes('dominant_share')&&(issues.includes('fine_depth_layers')||issues.includes('repeated_window')));
      reports.push({id:p.id,setup:s.side,travel_mm:length,share_pct:metric.percent_of_total,flags:issues,trial_recommended:trial,
        ...(layered?{requested_layers:layers,depth_step_mm:t.stepDown,spacing_mm:t.stepOverMM}:{}),
        ...(stockMaterial?{profile_id:profile?.id??null,profile_comparison:flags}:{}),
        ...(overlaps.length?{overlap_with_prior_roughing:overlaps.slice(0,5)}:{})});
    }
  }
  reports.sort((a,b)=>(b.travel_mm??-1)-(a.travel_mm??-1));
  return {material:stockMaterial??null,complete:motion.totals.complete,operations:reports,
    compare_first:reports.find(x=>x.trial_recommended)?.id??null,
    limitations:'30% share, 80% bounding-box coverage and 75% profile depth are triage heuristics. Shared outlines and boxes do not prove redundant cutting. Null profile means no unique exact material match. Check access, remaining material and finish loads before trials.'};
}

function profileFor(t,name,cache,lookup){
  const key=JSON.stringify([t.id,t.diameter]);
  if(!cache.has(key)){
    let profile=null;
    try{
      const data=lookup(t.id,{material:name,limit:50});
      const rows=data.material_profiles.filter(p=>p.material?.trim().toLowerCase()===name.trim().toLowerCase());
      if(data.next_offset==null&&rows.length===1&&Number.isFinite(t.diameter)&&Math.abs(data.diameter_mm-t.diameter)<1e-5)profile=rows[0];
    }catch{ /* embedded and planned tools may have no catalog row */ }
    cache.set(key,profile);
  }
  return cache.get(key);
}

function profileDeltas(t,p){
  return Object.fromEntries(['stepDown','stepOverMM','feedrate','plungeFeedrate','spindleSpeed'].map(k=>
    [k,t[k]>0&&p[k]>0?{actual:t[k],profile:p[k],ratio:round(t[k]/p[k])}:null]));
}

function footprint(p,objects){
  const ids=p.bounding===2?objects.filter(o=>p.selectedmeshes?.includes(o.id)):[];
  const b=ids.map(o=>o.bounds_mm).filter(Boolean);
  return {id:p.id,ids:ids.map(x=>x.id).sort(),box:b.length&&b.length===ids.length?[0,1].map(a=>[
    Math.min(...b.map(x=>x.min[a])),Math.max(...b.map(x=>x.max[a]))]):null};
}

function overlap(a,b){
  const shared_outline=!!a.ids.length&&JSON.stringify(a.ids)===JSON.stringify(b.ids);
  let pct=null;
  if(a.box&&b.box){
    const coverage=a.box.map(([l,h],i)=>h>l?Math.max(0,Math.min(h,b.box[i][1])-Math.max(l,b.box[i][0]))/(h-l):0);
    pct=round(100*coverage[0]*coverage[1]);
  }
  return shared_outline||pct>0?{id:b.id,shared_outline,xy_box_coverage_pct:pct}:null;
}

export async function trialToolpath(active,q,baseline){
  const api=active.script.exports;
  if(!q.stepDown&&!q.stepOverMM)throw Error('Provide stepDown or stepOverMM.');
  if((await api.simulationstatus()).active)throw Error('Exit Preview before a trial.');
  await requireNewFile(q.rejected_path,'.mks');
  if(q.rejected_path.toLowerCase()===q.backup_path.toLowerCase())throw Error('Choose distinct new paths.');
  const state=await api.status();
  const p=state.paths.find(x=>x.id===q.id);
  if(!p||state.project.machining_mode==='rotary'||p.type!==6||p.finishing?.[0]!==false||p.emPathState!==1||
    p.tools.length!==1||p.tools[0].toolType!==1)throw Error('Select one calculated active layered flat-end Relief operation.');
  const t=p.tools[0],profile=profileFor(t,q.material,new Map(),getToolDetails);
  if(!profile)throw Error('No unique matching material profile. Review the cutter and material.');
  for(const key of ['stepDown','stepOverMM'])if(q[key]&&(!(profile[key]>0)||q[key]>profile[key]+1e-7))
    throw Error(key+' exceeds or lacks a matching profile limit.');
  const before=baseline??await api.pathgeometry({include_motion_metrics:true});
  if(!before.totals.complete)throw Error('Calculate the complete baseline before comparing.');
  const saved=await saveProjectBackup(active,q.backup_path);
  if(saved.coordinate!==state.coordinate||JSON.stringify(saved.paths.map(x=>x.id))!==JSON.stringify(state.paths.map(x=>x.id)))
    throw Error('Active setup changed. No trial started.');
  const parameters={startDepth:p.depth.startDepth??0,endDepth:p.depth.endDepth,
    ...(q.stepDown?{stepDown:q.stepDown}:{}),...(q.stepOverMM?{stepOverMM:q.stepOverMM}:{})};
  const base={baseline_mm:before.totals.displayed_path_length_mm,backup_path:q.backup_path,id:q.id};
  let edit,gen;
  try{
    edit=await api.updatepath({id:p.id,name:p.pathName,clear_generated:true,parameters,settings:{}});
    if(edit.ok!==false&&!edit.invalidated_path_ids?.length)gen=await api.generatepath({id:q.id});
  }catch(e){
    if(!/STUDIO_CALCULATION_DIALOG/.test(e.message))throw Error('Trial interrupted. Inspect Studio before restoring '+q.backup_path+'. '+e.message);
  }
  const after=await api.pathgeometry({include_motion_metrics:true});
  const candidate_mm=after.totals.displayed_path_length_mm,saved_mm=after.totals.complete?round(base.baseline_mm-candidate_mm):null;
  const saving_pct=saved_mm!==null&&base.baseline_mm>0?100*saved_mm/base.baseline_mm:null;
  const current=(await api.status()).paths.find(x=>x.id===p.id);
  const reason=checkTrial(p,current,q,gen,before,after,saving_pct);
  const result={...base,candidate_mm,saved_mm,saving_pct:saving_pct===null?null:round(saving_pct),motion_review:gen?.motion_review};
  if(reason)return {...result,reason,...await rollbackTrial(active,q,before)};
  return {...result,ok:true,decision:'pending_stock_review',candidate:current.tools.map(x=>({stepDown:x.stepDown,stepOverMM:x.stepOverMM}))[0],
    next:'Shorter live candidate. Save separately and verify cumulative stock and handoff. On failure use revert_toolpath_trial with the same backup_path and a new rejected_path.'};
}

function checkTrial(p,b,q,gen,before,after,pct){
  if(!gen?.ok||!gen.generated_geometry?.generated_geometry_present||gen.motion_review?.requires_review!==false)
    return gen?.error??'Generation or reach check failed';
  if(!b||!after.totals.complete||JSON.stringify(before.operations.map(x=>x.id))!==JSON.stringify(after.operations.map(x=>x.id)))
    return 'Order or generated output changed';
  if(before.operations.some((o,i)=>o.id!==p.id&&o.motion_metrics.displayed_path_length_mm!==after.operations[i].motion_metrics.displayed_path_length_mm))return 'Unrelated motion changed';
  if(['depth','selectedmeshes','machining_allowance','parallel_angle','finishing','bounding','bound_offset','toolcontainment','pocket_strategy']
    .some(k=>JSON.stringify(p[k])!==JSON.stringify(b[k])))return 'Unexpected geometry or strategy change';
  const t=b.tools[0];
  if(!t||['id','diameter','feedrate','plungeFeedrate','spindleSpeed','stepOverMM','stepDown'].some(k=>{
    const v=['stepDown','stepOverMM'].includes(k)?q[k]??p.tools[0][k]:p.tools[0][k];return typeof v==='number'?!(Math.abs(t[k]-v)<1e-5):v!==t[k];
  }))return 'Unexpected tool settings';
  if(pct===null||pct<=0||pct<q.minimum_saving_pct)return 'Insufficient travel reduction';
}

export async function rollbackTrial(active,{backup_path,rejected_path},expected){
  const api=active.script.exports;
  if((await api.simulationstatus()).active)throw Error('Exit Preview before restoring a project.');
  if(!expected)throw Error('Use open_project with a new backup for a trial from a previous connection.');
  await backupAndResetProject(active,rejected_path);
  await api.openproject({path:backup_path});
  const motion=await api.pathgeometry({include_motion_metrics:true});
  const stamp=m=>m.operations.map(o=>[o.id,o.motion_metrics.displayed_path_length_mm]);
  if(!motion.totals.complete||JSON.stringify(stamp(motion))!==JSON.stringify(stamp(expected)))
    throw Error('Restored project differs from baseline. Inspect both preserved files.');
  return {ok:true,decision:'restored_baseline',rejected_path,restored_mm:motion.totals.displayed_path_length_mm};
}

export function stockRegressions(pair){
  const flags=[];
  if(pair.new_loss_deep_mm3>0)flags.push('new_deep_loss');
  if(pair.new_blocked_intervals.length)flags.push('new_passage_obstruction');
  const a=pair.baseline.release,b=pair.candidate.release;
  if(a.status==='released_on_grid'&&b.status!=='released_on_grid')flags.push('lost_release');
  if(a.tab_checks?.some((t,i)=>t.root_to_tip&&!b.tab_checks?.[i]?.root_to_tip))flags.push('lost_tab');
  if(pair.candidate.scoped_iou<pair.baseline.scoped_iou)flags.push('lower_scoped_overlap');
  if(Number.isFinite(pair.baseline.finished_part_iou)&&Number.isFinite(pair.candidate.finished_part_iou)&&
     pair.candidate.finished_part_iou<pair.baseline.finished_part_iou)flags.push('lower_part_overlap');
  return flags;
}

export function trialSession(){
  const pending=new Map();
  const digest=async p=>createHash('sha256').update(await readFile(p)).digest('hex');
  return {
    async start(active,q){
      const before=await active.script.exports.pathgeometry({include_motion_metrics:true});
      const result=await trialToolpath(active,q,before);
      if(result.decision==='pending_stock_review')pending.set(q.backup_path,{before,id:q.id,hash:await digest(q.backup_path),candidate:result.candidate_mm});
      return result;
    },
    async revert(active,q,provenance){
      const item=pending.get(q.backup_path);
      if(!item||item.hash!==await digest(q.backup_path))throw Error('No matching unchanged trial backup in this connection.');
      if(provenance&&(!provenance.baseline_operations.includes(item.id)||!provenance.candidate_operations.includes(item.id)))
        throw Error('Snapshots do not include the trial operation. No project restored.');
      const current=await active.script.exports.pathgeometry({include_motion_metrics:true});
      if(current.totals.displayed_path_length_mm!==item.candidate||JSON.stringify(current.operations.map(x=>x.id))!==JSON.stringify(item.before.operations.map(x=>x.id)))
        throw Error('Project or motion changed after trial. Use open_project with an explicit new backup.');
      const result=await rollbackTrial(active,q,item.before);
      pending.delete(q.backup_path);return result;
    }
  };
}
