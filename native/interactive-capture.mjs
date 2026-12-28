import {readFile,mkdir} from 'node:fs/promises';
import {join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {asset,digest,atomic,localFile,viewData,json,exists} from './interactive-store.mjs';
import {simulationReached,waitForSimulation} from './simulation-wait.mjs';

const sign=data=>digest(JSON.stringify(data));
const fromRoot=(root,path)=>relative(root,path).replaceAll('\\','/');

export async function inspectLive(root,state,api,{adopt=false,model_id,save,expected=false}={}){
  const before=state.setups[state.setup];
  const status=await api.status();
  if(status.coordinate==='0x0')throw Error('Studio has no active document');
  const layouts=await api.setups({include_geometry:true});
  const motion=await api.pathgeometry({include_motion_metrics:true});
  const models=(await api.models()).models.filter(m=>m.type===3);
  const transforms=[];
  for(const model of models){
    const t=await api.modeltransforms({model_id:model.id});
    transforms.push(t.models[0]);
  }
  const id=model_id??before?.model_id??(models.length===1?models[0].id:null);
  const selected=transforms.find(m=>m.model_id===id);
  if(!selected)throw Error('Choose the common input STEP model_id from list_models');
  const matrix=selected.meshes[0].matrix;
  if(selected.meshes.some(m=>sign(m.matrix)!==sign(matrix)))throw Error('Source STEP has multiple transforms');
  const stock=status.project;
  const frame={matrix,transforms,stock:stock.stock_mm,shape:stock.stock_shape,mode:stock.machining_mode,
    origin:stock.origin_mode,bounds:stock.stock_bounds_native_world_mm};
  const details=layouts.setups.flatMap(s=>s.paths.map(p=>({side:s.side,path:p})));
  const operations=motion.operations.map((o,i)=>{
    const row=details[i];
    if(!row||row.path.id!==o.id)throw Error('Operation order changed while reading');
    const {showstate,selected,visible,...parameters}=row.path;
    const fingerprint=sign([row.side,parameters,o.motion_metrics?.displayed_path_length_mm]);
    const old=before?.operations.find(v=>v.id===o.id&&v.fingerprint===fingerprint);
    return {id:o.id,name:o.name,side:o.setup,generated:o.generated_geometry_present&&o.calculation_state===1,
      tools:row.path.tools?.map(t=>({name:t.name,diameter:t.diameter})),fingerprint,
      mm:o.motion_metrics?.displayed_path_length_mm,minutes:o.motion_metrics?.nominal_feed_time_minutes,
      lines:old?.lines,sampled:old?.sampled,engagementCapture:old?.engagementCapture};
  });
  const base=sign(frame),fingerprint=sign([base,operations.map(o=>o.fingerprint)]);
  const changed=before?.fingerprint!==fingerprint;
  const first=before?.base===base?firstChange(before.operations,operations):0;
  const result={changed,previous:before?.fingerprint,current:fingerprint,model_id:id,
    setup:state.setup,first_changed_operation:changed?first+1:null,frame_changed:before?.base!==base,
    operations:operations.map(({id,name,mm,generated})=>({id,name,mm,generated})),totals:motion.totals};
  if(!adopt)return result;
  if(changed){
    for(const entry of [...state.simulations,...state.recordings]){
      const downstream=Object.keys(state.setups).indexOf(entry.setup)>Object.keys(state.setups).indexOf(state.setup);
      if(downstream||(entry.setup===state.setup&&(entry.through==null||entry.through>first)))entry.stale=true;
    }
    const affected=new Set(before?.operations.slice(first).map(op=>op.id));
    for(const f of state.features??[]){
      if(f.operation_ids?.some(id=>affected.has(id))&&['accepted','simulated','generated'].includes(f.status))f.status='planned';
    }
    if(state.analysis)state.analysis.stale=true;
    if(before&&!expected)state.decisions.push({at:new Date().toISOString(),text:'Reconciled manual Studio changes',setup:state.setup,first:first+1});
  }
  const warnings=[];
  for(const op of operations){
    if(!op.generated||op.lines&&(!op.sampled||op.engagementCapture)&&await exists(join(root,'artifacts/views',op.lines+'.js')))continue;
    try{
      const data=await api.pathgeometry({id:op.id,display_segments:true,engagement:true});
      if(!data.segments?.length)throw Error('Interactive display extension unavailable');
      op.lines=await asset(root,data);
      op.sampled=data.sampled;
      if(data.sampled)op.engagementCapture=true;
    }catch(error){warnings.push(op.name+' · '+error.message);}
  }
  const setup={...before,model_id:id,matrix,stock:frame.stock,origin_mode:frame.origin,stock_shape:frame.shape,base,fingerprint,details,operations,totals:motion.totals,
    dirty:changed||!!before?.dirty};
  if(save){
    const file=await localFile(root,save);
    if(!/\.mks$/i.test(file))throw Error('Expected native save');
    const bytes=await readFile(file);
    if(bytes.length<22||bytes.readUInt32LE()!==0x04034b50)throw Error('Invalid Studio archive');
    setup.file='projects/'+state.setup+'.mks';
    await atomic(join(root,setup.file),bytes);
    setup.sha256=digest(bytes);
    setup.dirty=false;
  }
  state.setups[state.setup]=setup;
  return {...result,warnings};
}

function firstChange(a,b){
  const i=a.findIndex((op,i)=>op.fingerprint!==b[i]?.fingerprint);
  return i<0?a.length:i;
}

export async function attachStock(root,state,path){
  const file=await localFile(root,path),hash=digest(await readFile(file));
  if(state.simulations.some(s=>s.hash===hash&&!s.stale))return;
  const data=await viewData('stock',file,state.source);
  const setup=state.setups[state.setup];
  const indices=data.ids.map(id=>setup?.operations.findIndex(op=>op.id===id)??-1);
  if(setup&&indices.some(i=>i<0))throw Error('Simulation includes IDs outside the selected setup');
  const record=await json(file);
  if(setup&&record.source_to_world_column_major.some((v,i)=>Math.abs(v-setup.matrix[i])>1e-5))throw Error('Stock pose mismatch');
  const through=setup?Math.max(...indices)+1:null;
  state.simulations.push({setup:state.setup,file:fromRoot(root,file),hash,through,ids:data.ids,columns:data.columns,
    fingerprints:setup?indices.map(i=>setup.operations[i].fingerprint):undefined,
    model:await asset(root,data),volume:data.volume,pitch:data.pitch,display_pitch:data.display_pitch});
  if(state.analysis&&state.analysis.columns!==data.columns)state.analysis.stale=true;
}

export async function attachAnalysis(root,state,path){
  const file=await localFile(root,path);
  const data=await viewData('analysis',file,state.source);
  const latest=state.simulations.findLast(s=>!s.stale);
  if(!latest||latest.columns!==data.columns)throw Error('Attach the matching final stock before its analysis');
  const {metrics,release}=await json(file);
  state.analysis={file:fromRoot(root,file),model:await asset(root,data),columns:data.columns,
    metrics:{scoped:metrics.scoped_iou??metrics.iou,finished:metrics.finished_part_iou,
      excess:metrics.excess_mm3,overcut:metrics.overcut_mm3,release:metrics.release_status??release?.status},
    count:data.findings.length};
}

export async function recordPlayback(root,state,api,{path_ids,speed,max_frames,interval_ms}){
  const read=async()=>{
    const s=await api.simulationstatus();
    if(!s.active||sign(s.path_ids)!==sign(path_ids))throw Error('Start Preview with these exact ordered paths first');
    return s;
  };
  let s=await waitForSimulation(read,{wait_until:'ready',wait_seconds:20});
  if(simulationReached(s,'finished')||!s.engine.session_present||s.engine.pending_load)throw Error('Preview must be ready for playback');
  const dir=join(root,'artifacts','playback',randomUUID()),frames=[];
  await mkdir(dir,{recursive:true});
  if(!s.engine.running){
    const play=await api.simulationplay({playing:true,speed});
    if(!play.ok)throw Error('Native playback did not start');
  }
  for(let i=0;i<max_frames;i++){
    s=await read();
    const path=join(dir,i+'.png'),image=await api.captureviewport({path});
    if(image.ok===false||!await exists(path))throw Error('Studio could not capture a Preview frame');
    frames.push({path:fromRoot(root,path),fraction:s.playback.value/s.playback.maximum});
    if(simulationReached(s,'finished'))break;
    await delay(interval_ms);
  }
  const entry={setup:state.setup,ids:path_ids,frames,complete:simulationReached(s,'finished')};
  state.recordings.push(entry);
  return {frames:frames.length,reached_end:entry.complete,next:'Use simulation_finish for verified completion and export. Recording does not certify stock.'};
}
