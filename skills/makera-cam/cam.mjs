// Frozen evaluation library. Run the job's own .mjs from the workspace.
// This module has no bridge, Studio launcher, or network fallback.
import {connect} from 'node:net';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {mkdir,writeFile,appendFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const workspace=fileURLToPath(new URL('../',import.meta.url));
export const input=name=>resolve(workspace,'input',name);
export const output=name=>resolve(workspace,'output',name);
const save=(file,data)=>writeFile(file,JSON.stringify(data,null,2),{flag:'wx'});

export async function run(label,program){
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(label))throw Error('Use a short new program label');
  const dir=output('program-'+label);
  const channel=await openSession(process.env.MAKERA_CAM_SESSION);
  try{
    await mkdir(dir);
    const cam=createProgram(channel.request,dir);
    const result=await program(cam);
    await save(join(dir,'done.json'),{result:result??null,calls:cam.count()});
    console.log(JSON.stringify({program:label,calls:cam.count(),folder:dir,status:'finished'}));
    return result;
  }catch(e){
    console.error('Program stopped. Inspect the last request and live state before continuing. Folder '+dir);
    throw e;
  }finally{await channel.close();}
}

async function openSession(key){
  if(!/^[a-f0-9]{64}$/.test(key??''))throw Error('No CAM session configured. Use the individual MCP tools.');
  const id='makera-'+key.slice(0,32);
  const path=process.platform==='win32'?'\\\\.\\pipe\\'+id:join(tmpdir(),id+'.sock');
  const socket=connect(path);
  const lines=createInterface({input:socket,crlfDelay:Infinity});
  const replies=lines[Symbol.asyncIterator]();
  socket.setTimeout(16*60_000,()=>socket.destroy());
  try{
    await once(socket,'connect');
    const greeting=await send({key:key.slice(32)});
    if(!greeting.ready)throw Error(greeting.error||'CAM session unavailable');
    return {request:send,close:async()=>{
      if(socket.closed||socket.destroyed)return;
      const closed=once(socket,'close');
      socket.end();
      await closed;
    }};
  }catch(e){socket.destroy();throw e;}

  async function send(data){
    socket.write(JSON.stringify(data)+'\n');
    const reply=await replies.next();
    if(reply.done)throw Error('Session closed. Last mutation uncertain. Inspect Studio before continuing.');
    return JSON.parse(reply.value);
  }
}

// Full results stay on disk. A request without a response is never replayed.
export function createProgram(request,dir){
  let count=0,busy=false,stopped=false;
  const file=name=>join(dir,name);
  const check=(tool,args={})=>invoke(tool,args,true);
  const call=(tool,args={})=>invoke(tool,args,false);
  const log=row=>appendFile(file('actions.jsonl'),JSON.stringify(row)+'\n');
  return {call,check,file,count:()=>count,dossier:options=>dossier(call,file,options),
    cuts,simulate:(args,rounds)=>simulate(call,args,rounds)};

  async function invoke(tool,args,check){
    if(stopped||busy||count>=400)throw Error('Program stopped, busy or at 400 calls. Use serial await only.');
    busy=true;
    const index=String(++count).padStart(3,'0'),start=performance.now();
    const record={index,tool,args,check};
    try{
      await log({...record,phase:'started',at:new Date().toISOString()});
      const {error,value}=await request({tool,args,check});
      const name=index+'.json';
      await save(file(name),{...record,error,value});
      const issue=error||guard(tool,value);
      await log({index,tool,phase:issue?'stopped':'returned',elapsed_ms:Math.round(performance.now()-start),file:name});
      if(issue)throw Error(tool+' · '+index+' · '+issue.slice(0,700));
      return value;
    }catch(error){stopped=true;throw error;}
    finally{busy=false;}
  }

  async function cuts(specs){
    if(!Array.isArray(specs)||!specs.length)throw Error('Provide at least one operation');
    const requests=specs.map(s=>({...s,calculate:true}));
    for(const spec of requests)await check('create_toolpath',spec);
    const results=[];
    for(const spec of requests)results.push(await call('create_toolpath',spec));
    return results;
  }
}

function guard(tool,v){
  if(!v||v.ok===false)return v?.error||'No successful response';
  if(v.motion_review?.requires_review)return 'Motion needs review. Generated geometry may exist. Inspect the response.';
  if(tool==='validate_cam_plan'&&v.configuration_valid===false)return 'Invalid configuration. Inspect validation errors.';
  if(v.invalidated_path_ids?.length)return 'Dependent operations invalidated. Review their state.';
  return null;
}

async function simulate(call,args,rounds=4){
  if(!Number.isInteger(rounds)||rounds<0||rounds>8)throw Error('Expected 0 to 8 continuation waits');
  const preview=await call('simulate_setup',args);
  if(preview.completed)return preview;
  const {tool,...continuation}=preview.continue_with??{};
  if(tool!=='simulation_finish'||!preview.live_preview)throw Error('Unexpected Preview state. Inspect the response.');
  for(let n=0;n<rounds;n++){
    const finish=await call(tool,continuation);
    if(!finish.completed){continuation.wait_only=finish.wait_only;continue;}
    const result={...preview,...finish,continued:true};
    delete result.continue_with;
    delete result.waiting_for;
    delete result.wait_only;
    if(preview.checkpoint_after_finish){
      result.checkpoint=await call('simulation_cache',preview.checkpoint_after_finish);
      result.snapshot_files=[...(preview.cache?.snapshot_files??[]),result.checkpoint.snapshot_path];
    }else result.snapshot_files=[finish.snapshot.path];
    await call('simulation_set_display',{material:true,model:false,tool:false,toolpaths:false,texture:false});
    if(args.image_path)result.image=await call('capture_viewport',{path:args.image_path,camera:args.camera});
    else if(args.camera)result.camera=await call('restore_camera_state',{camera:args.camera});
    if(args.passage_check){
      result.passages=await call('inspect_stock_passages',{...args.passage_check,
        snapshot_path:result.snapshot_files.at(-1),source_step_path:args.source_step_path});
      result.requires_review=result.passages.measurements.some(m=>m.requires_review);
    }
    return result;
  }
  throw Error('Preview pending. Use simulation_finish with the last wait_only and same export and IDs. Never restart.');
}

async function dossier(call,file,{mode='step',material,model_id,views=['isometric','top'],profiles=[]}={}){
  if(!['step','rotary','drawing'].includes(mode))throw Error('Expected step, rotary or drawing mode');
  const state=await call('get_studio_state');
  const data={mode,state,views:[],catalog:[],profiles:[]};
  if(mode==='drawing'){
    data.layers=(await call('list_layers')).layers;
    data.objects=(await call('list_objects')).objects;
  }else if(mode==='rotary'){
    data.models=await call('list_models');
    data.face_pages=await pages(offset=>call('list_model_faces',{model_id,limit:50,offset}));
  }else Object.assign(data,await inventory(call,model_id));
  const tools=await pages(offset=>call('list_tools',{material,limit:50,offset}));
  data.catalog=tools.flatMap(p=>p.tools);
  for(const tool_id of profiles)data.profiles.push(await call('get_tool_details',{tool_id,material,limit:50}));
  for(const [i,preset] of views.entries()){
    const path=file('view-'+i+'.png');
    await call('capture_viewport',{path,view:{preset}});
    data.views.push({preset,path,camera:(await call('get_camera_state')).camera});
  }
  await save(file('dossier.json'),data);
  const brief=overview(data);
  await save(file('brief.json'),brief);
  console.log(JSON.stringify(brief));
  return data;
}

async function pages(load){
  let offset=0;
  const result=[];
  do{
    const page=await load(offset);
    result.push(page);
    if(page.next_offset!==null&&(!Number.isInteger(page.next_offset)||page.next_offset<=offset))throw Error('Invalid page cursor');
    offset=page.next_offset;
  }while(offset!==null);
  return result;
}

async function inventory(call,model_id){
  let snapshot_id;
  const records=await pages(async offset=>{
    const page=await call('list_features',{model_id,detail:'table',limit:100,offset,snapshot_id});
    if(!page.snapshot_id||snapshot_id&&page.snapshot_id!==snapshot_id)throw Error('Geometry changed during inventory');
    snapshot_id=page.snapshot_id;
    return page;
  });
  const first=records[0];
  const features=records.flatMap(page=>{
    const rows=[];
    for(const {columns,rows:values} of page.feature_tables){
      for(const [index,...v] of values){
        const feature=Object.fromEntries(columns.slice(1).map((k,j)=>[k,v[j]]));
        if(feature.reason_index!==undefined){
          feature.reason=page.status_reasons[feature.reason_index];
          delete feature.reason_index;
        }
        rows[index]=feature;
      }
    }
    return rows;
  });
  if(features.length!==first.total_matches)throw Error('Incomplete feature inventory');
  const unique=k=>[...new Map(records.flatMap(p=>p[k]??[]).map(x=>[x.id,x])).values()];
  return {features,models:unique('models'),meshes:unique('meshes'),setup:first.setup,
    approaches:first.approach_summary,coverage:first.coverage,warnings:first.operation_warnings,
    dependencies:first.setup_dependencies,precision_mm:first.summary_precision_mm};
}

function overview(data){
  const features=data.features??[],counts={};
  for(const f of features)counts[f.kind]=(counts[f.kind]??0)+1;
  const drill=features.filter(f=>f.kind==='hole');
  const groups=new Map();
  for(const f of drill){
    const key=JSON.stringify([f.dimensions?.diameter_world_mm,f.axis_world,f.accessible_from_setup_top,f.through_model]);
    if(!groups.has(key))groups.set(key,{diameter_mm:f.dimensions?.diameter_world_mm,axis:f.axis_world,
      top_candidate:f.accessible_from_setup_top,through:f.through_model,records:0,example:f.id});
    groups.get(key).records++;
  }
  return {mode:data.mode,project:data.state.project,counts,axes:data.approaches?.axis_groups,
    hole_groups:groups.size,examples:[...groups.values()].slice(0,12),artwork_objects:data.objects?.length,
    layers:data.layers?.map(l=>[l.id,l.name]),rotary_faces:data.face_pages?.[0]?.total_matches,
    catalog_count:data.catalog.length,cutter_examples:data.catalog.slice(0,16).map(t=>[t.cutter_type,t.diameter_mm,t.flute_length_mm,t.id]),
    views:data.views.map(v=>v.path),limits:'Inferred and rounded records. Verify full details, stock, holder access and retention before cutting.'};
}
