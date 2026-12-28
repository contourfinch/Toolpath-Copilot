import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,resolve,relative,isAbsolute} from 'node:path';
import {z} from 'zod';
import {requireNewFile} from './prepare-setup.mjs';

const file=z.string().min(1).max(1024);
export const recordsSchema=z.object({
  path:file,projects:z.array(z.object({id:z.string().min(1).max(80),project_file:file}).strict()).min(1).max(20)
}).strict();

const key=path=>process.platform==='win32'?resolve(path).toLowerCase():resolve(path);
const changes=new Set(['configure_stock','import_file','create_and_import_boundary','move_model','rotate_model','scale_model',
  'trial_toolpath','revert_toolpath_trial','create_toolpath','update_toolpath','generate_toolpath','reorder_toolpaths','delete_toolpaths','assign_tool_numbers',
  'rename_toolpath','select_setup','enable_bottom_setup','enable_rotary_indexed_setups','select_rotary_indexed_setup','create_indexed_hole']);

// Session-local only. Retain the last evidence for each explicit save, never infer a visual pass.
export function createCamRecords(){
  const saves=new Map();
  let active={},saved=null;
  function observe(tool,q,r,failed=false){
    if(['new_project','prepare_setup','open_project'].includes(tool)){
      saved=null;
      active={};
      if(!failed&&tool==='prepare_setup')active.placement=r.placement;
      if(!failed&&tool==='open_project'){
        saved=saves.get(key(q.path))??null;
        active=saved?{...saved}:{}; // a reopen alone does not establish a fresh validation
      }
      return;
    }
    if(changes.has(tool)||(tool==='check_toolpath_trial'&&(failed||r.decision==='restored_baseline'))){
      saved=null;
      const placement=['move_model','rotate_model','scale_model','configure_stock','import_file'].includes(tool)?undefined:active.placement;
      active={placement};
    }
    if(failed)return;
    const set=(name,value)=>{active[name]=value;if(saved)saved[name]=value;};
    if(tool==='get_model_transform'&&q.model_id==null)set('placement',r);
    if(tool==='assign_tool_numbers'){set('paths',r.paths);if(r.motion)set('motion',r.motion);}
    if(tool==='review_toolpath_travel')set('motion',r.motion);
    if(tool==='get_toolpath_geometry'&&!q.id&&q.include_motion_metrics)set('motion',r);
    if(tool==='validate_cam_plan')set('validation',r);
    if(tool==='save_project'){
      saved={...active,project:r.path,path_count:r.path_count};
      delete saved.preview;
      saves.set(key(r.path),saved);
    }
    if(tool==='capture_viewport'&&saved)set('captures',[...(saved.captures??[]),r.path]);
    if(tool==='simulate_setup'&&saved)saved.seed=q.incoming_stock_path;
    if(['simulate_setup','simulation_finish'].includes(tool)&&r.completed&&r.state){
      const ids=r.planned_path_ids??r.state.path_ids,files=r.snapshot_files??(r.snapshot?[r.snapshot.path]:[]);
      const previous=saved?.preview;
      const append=!!(saved?.seed&&previous?.files?.length&&files.length&&ids?.length&&
        key(previous.files.at(-1))===key(saved.seed)&&previous.ids?.every(id=>!ids.includes(id)));
      set('preview',{state:r.state,ids:append?[...previous.ids,...ids]:ids,
        files:append?[...previous.files,...files]:files,camera:r.camera,image:r.image_path,passages:r.passages});
      if(saved)delete saved.seed;
    }
    if(tool==='simulation_export_stock'&&saved?.preview&&r.path)saved.preview.files=[r.path];
  }
  async function write(request){
    const {path,projects}=recordsSchema.parse(request),base=dirname(path);
    await requireNewFile(path,'.json');
    if(new Set(projects.map(p=>p.id)).size!==projects.length)throw Error('Use distinct setup IDs');
    const entries=projects.map(p=>{
      const item=saves.get(key(resolve(base,p.project_file)));
      if(!item)throw Error('No save_project record in this connection for '+p.project_file);
      return {...item,id:p.id};
    });
    const data=assembleRecords(entries,base);
    await mkdir(base,{recursive:true});
    await writeFile(path,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
    return {ok:true,path,projects:data.setup_sequence,issues:data.issues,
      next:'Use these draft fields with your own inventory, coverage, images, observations and verdicts. Resolve any issues before submitting.'};
  }
  return {observe,write};
}

export function assembleRecords(entries,base){
  const local=file=>file&&relative(base,file).replaceAll('\\','/');
  const setups=[],results=[],sequence=[],issues=[],validation_reports=[],motions=[];
  const same=(a,b)=>Array.isArray(a)&&JSON.stringify(a)===JSON.stringify(b);
  for(const entry of entries){
    const {id,validation,preview,paths,placement,motion}=entry;
    const path_ids=validation?.actual_sequence??paths?.map(p=>p.id)??preview?.ids??[];
    const complete=!!preview&&same(path_ids,preview.ids);
    if(!validation)issues.push(id+': no recorded validation');
    if(!validation?.task_complete||!validation.configuration_valid||validation.errors?.length)issues.push(id+': validation incomplete');
    if(!complete||!preview.files.length)issues.push(id+': missing or mismatched completed snapshot');
    if(!path_ids.length||entry.path_count!==path_ids.length)issues.push(id+': save count differs from recorded sequence');
    if(motion&&!same(path_ids,motion.operations?.map(op=>op.id)))issues.push(id+': motion order differs');
    const files=complete?preview.files.map(local):[];
    if(files.length)results.push({after_step:id,...(files.length===1?{snapshot_file:files[0]}:{snapshot_files:files})});
    const project=local(entry.project);
    sequence.push({side:id,project_file:project,operation_ids:path_ids});
    setups.push({id,side:id,project,path_ids,completed:complete,simulation_state:preview?.state,
      stock_snapshot:files.at(-1),...(files.length>1?{stock_snapshots:files}:{}),
      camera:preview?.camera,model_images:[],stock_images:preview?.image?[local(preview.image)]:[],
      unclassified_captures:entry.captures?.map(local),observations:'',verdict:'unverified',
      placement,part_to_cam_column_major:placement?.models?.[0]?.meshes?.[0]?.matrix,passages:preview?.passages});
    validation_reports.push({id,project,validation});
    motions.push({id,project,paths,...motion});
  }
  const ids=sequence.flatMap(row=>row.operation_ids);
  if(new Set(ids).size!==ids.length)throw Error('Repeated operation ID across projects. Select only the final save for each setup.');
  return {version:1,draft:true,issues,setup_sequence:sequence,validation_reports,
    plan:{recommended_sequence:ids,setup_sequence:entries.map(x=>x.id),motion_metrics:{setups:motions}},
    inspection:{verdict:'unverified',setups,corrections:[],limitations:[]},native_stock:{results}};
}
