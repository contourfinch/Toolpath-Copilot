import {z} from 'zod';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {initialize,readProfile,workshopPath,readState,writeState,atomic,encode,checkpoint,history,publish,
  revision,restore,installViewer,validSetup,exists,viewData,asset} from './interactive-store.mjs';
import {inspectLive,attachStock,attachAnalysis,recordPlayback} from './interactive-capture.mjs';
import {inspectPlayback} from './interactive-engagement.mjs';
import {saveProjectBackup} from './project-backup.mjs';

const label=z.string().trim().min(1).max(240);
const text=z.string().trim().min(1).max(2000);
const file=z.string().min(1).max(1024);
const setup=z.string().refine(validSetup,'Use a short alphanumeric setup ID');
const stringList=z.array(label).max(120);
const vec=z.tuple([z.number(),z.number(),z.number()]);
const preferences=z.object({
  mode:z.enum(['step','collaborative','supervisory','autonomous']),
  simulation:z.enum(['operation','tool','phase','setup','suspicious','request']),
  analysis:z.enum(['ask','full','metrics','skip']),guide:z.enum(['ask','yes','no']),
  optimization:z.enum(['ask','yes','no']),priorities:stringList,trial_limit:z.number().int().nonnegative(),
  time_limit_minutes:z.number().positive(),pause_at:stringList
}).partial().strict();
const profile=z.object({machine:label,cutters:stringList,materials:stringList,fixtures:stringList,
  preferences:stringList,defaults:preferences}).partial().strict();
const feature=z.object({id:label,name:label,critical:z.boolean().default(false),requirement:text.optional(),
  face_ids:z.array(z.number().int().positive()).default([]),operation_ids:stringList.default([]),
  status:z.enum(['planned','generated','simulated','accepted','deferred','blocked'])}).strict();
const patch=z.object({
  phase:label,setup,plan:stringList,features:z.array(feature).max(500),risks:stringList,
  decision:text,next:text,preferences,profile,configuration:z.object({
    material:label,stock_mm:vec,workholding:text,backing:text,keepouts:stringList,scope:text,
    origin:label,flutes_by_tool:z.record(label,z.number().int().min(1).max(100)),allow_hypothetical_tools:z.boolean()}).partial().strict(),
  snapshot_path:file,metrics_file:file,refresh_template:z.boolean(),
  trial:z.object({label,baseline:label,verdict:z.enum(['proposed','rejected','accepted']),note:text}).strict()
}).partial().strict();
const edits=new Set(['prepare_setup','configure_stock','move_model','rotate_model','scale_model','create_toolpath',
  'update_toolpath','generate_toolpath','delete_toolpaths','reorder_toolpaths','assign_tool_numbers','rename_toolpath',
  'create_indexed_hole','trial_toolpath','revert_toolpath_trial','enable_bottom_setup','enable_rotary_indexed_setups']);
const watched=new Set([...edits,'save_project','simulate_setup','simulation_finish','simulation_export_stock',
  'simulation_cache','compare_stock_to_model','analyze_stock_clusters']);

export function interactiveProject(root,connect){
  if(!root)return null;
  let queue=Promise.resolve();
  function serial(fn){
    const job=queue.then(fn);
    queue=job.catch(()=>{});
    return job;
  }
  async function run(name,q){
    if(name==='initialize_cam_project')return initialize(root,q);
    const s=await readState(root);
    if(name==='cam_project_status')return status(root,s,q);
    if(name==='inspect_cam_playback')return inspectPlayback(root,s,q);
    if(name==='compare_cam_revisions'){
      const pair=await Promise.all([q.left,q.right].map(id=>revision(root,s,id)));
      return {alternatives:pair.map(({label,state})=>({label,...summary(state)}))};
    }
    if(name==='restore_cam_revision'){
      if(q.confirmed!==true)throw Error('Confirm the restore first');
      if(Object.values(s.setups).some(row=>row.dirty))throw Error('Preserve unsaved Studio changes first');
      return restore(root,s,q.revision);
    }
    if(name==='checkpoint_cam_project'){
      if(q.save_live){
        const active=await connect(),path=join(root,'artifacts/saves',randomUUID()+'.mks');
        await saveProjectBackup(active,path);
        await inspectLive(root,s,active.script.exports,{save:path,model_id:q.model_id,adopt:true});
        await writeState(root,s);
      }
      if(Object.values(s.setups).some(row=>row.dirty))throw Error('Save changed setups first, or request save_live for the active setup');
      return checkpoint(root,s,q);
    }
    let result={};
    if(name==='sync_cam_studio'){
      result=await inspectLive(root,s,(await connect()).script.exports,q);
      if(!q.adopt)return result;
    }else if(name==='record_cam_playback'){
      result=await recordPlayback(root,s,(await connect()).script.exports,q);
    }else if(name==='remember_cam_workshop'){
      if(q.confirmed!==true)throw Error('Confirm workshop defaults first');
      const defaults=await readProfile();
      await atomic(workshopPath(),encode({...defaults,...q.profile,defaults:{...defaults.defaults,...q.profile.defaults}}));
      result={saved_for_future_projects:true};
    }else if(name==='update_cam_dashboard'){
      for(const k of ['setup','phase','plan','features','risks','next'])if(q[k]!==undefined)s[k]=q[k];
      for(const k of ['preferences','profile','configuration'])if(q[k])s[k]={...s[k],...q[k]};
      if(q.decision)s.decisions.push({at:new Date().toISOString(),setup:s.setup,text:q.decision});
      if(q.trial)s.trials.push({...q.trial,at:new Date().toISOString()});
      if(q.snapshot_path)await attachStock(root,s,q.snapshot_path);
      if(q.metrics_file)await attachAnalysis(root,s,q.metrics_file);
      if(q.refresh_template){
        await installViewer(root);
        s.model=await asset(root,await viewData('model',join(root,'input/model.step'),s.source));
      }
    }else throw Error('Unknown interactive action');
    await writeState(root,s);
    return {...result,...await publish(root,s),...summary(s)};
  }

  async function observe(name,q,r,failed){
    if(!watched.has(name)||!await exists(join(root,'data/project.json')))return;
    if(failed&&!edits.has(name)&&!r.snapshot_files?.length)return;
    return serial(async()=>{
      const s=await readState(root);
      if(edits.has(name)||name==='save_project'){
        if(name==='save_project'&&failed)return;
        try{
          const source=name==='prepare_setup'?r.source?.id:undefined;
          const live=await inspectLive(root,s,(await connect()).script.exports,{adopt:true,expected:true,
            model_id:source,save:name==='save_project'?q.path:undefined});
          if(live.warnings.length)r.dashboard_warnings=live.warnings;
        }catch(error){
          if(s.setups[s.setup])s.setups[s.setup].dirty=true;
          for(const row of [...s.simulations,...s.recordings])row.stale=true;
          if(s.analysis)s.analysis.stale=true;
          await writeState(root,s);
          await publish(root,s);
          throw error;
        }
      }else if(r.metrics_file){
        await attachAnalysis(root,s,r.metrics_file);
      }else{
        const path=r.snapshot_files?.at(-1)??r.snapshot?.path??r.snapshot_path??(name==='simulation_export_stock'?r.path:null);
        if(!path)return;
        await attachStock(root,s,path);
      }
      await writeState(root,s);
      if(name==='save_project'||(!edits.has(name)&&Object.values(s.setups).every(v=>!v.dirty))){
        try{await checkpoint(root,s,{message:name+' · '+s.setup});}
        catch(error){await publish(root,s);throw error;}
      }else await publish(root,s);
    });
  }
  return {observe,run:(name,q)=>serial(()=>run(name,q))};
}

function summary(s){
  return {setup:s.setup,phase:s.phase,operations:s.setups[s.setup]?.operations.length??0,
    motion:s.setups[s.setup]?.totals,simulation_count:s.simulations.filter(row=>!row.stale).length,
    metrics:s.analysis?.stale?null:s.analysis?.metrics,risks:s.risks,next:s.next};
}

async function status(root,s,q){
  const setups=Object.fromEntries(Object.entries(s.setups).map(([id,v])=>[id,{file:v.file,dirty:v.dirty,model_id:v.model_id,
    operations:v.operations.map(({id,name,mm,generated})=>({id,name,mm,generated})),totals:v.totals}]));
  const brief=join(root,'input/brief.md');
  return {...summary(s),name:s.name,root,step:join(root,'input/model.step'),dashboard:join(root,'dashboard/index.html'),
    brief:await exists(brief)?await readFile(brief,'utf8'):undefined,source_sha256:s.source,faces:s.faces,bounds:s.bounds,
    playback:s.simulations.length?await inspectPlayback(root,s,{compact:true}):undefined,
    cluster_source:s.analysis&&{analysis_asset:s.analysis.model,columns_sha256:s.analysis.columns,
        historical:!!s.analysis.stale,metrics_file:s.analysis.file},
      configuration:s.configuration,profile:s.profile,workshop_defaults:await readProfile(),preferences:s.preferences,decisions:s.decisions.slice(-12),
    trials:s.trials,plan:s.plan,features:s.features,setups,stock:s.simulations.map(({file,setup,stale})=>({file,setup,stale})),
    ...(q.history?await history(root):{})};
}

export function registerInteractive(server,project,call){
  if(!project)return;
  function tool(name,description,schema,readOnlyHint=false){
    server.registerTool(name,{description,inputSchema:schema,annotations:{readOnlyHint,destructiveHint:false}},
      q=>call(()=>project.run(name,q),{tool:name}));
  }
  tool('initialize_cam_project','Initialize this empty session folder with a STEP, offline 3D dashboard and local Git history.',
    z.object({name:label,source_step_path:file,brief_path:file.optional()}).strict());
  tool('cam_project_status','Resume this interactive CAM job. Return saved profile, brief, plan, decisions, risks and local dashboard. No Studio attachment.',
    z.object({history:z.boolean().default(false)}).strict(),true);
  tool('inspect_cam_playback','Read estimated travel bins vs Makera recipes. Effective width is informational only. Omit operation_id for counts by operation. Supply an ID and filter findings for repeated patterns and possible changes, events for contiguous red runs (optional finding_id), or an interval for a zero-based 1 mm sample. No Studio attachment.',
    z.object({setup:setup.optional(),operation_id:label.optional(),interval:z.number().int().nonnegative().optional(),
      filter:z.enum(['red','green','gray','purple','entry','all','events','findings']).default('red'),
      finding_id:label.optional(),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(50).default(8)}).strict(),true);
  tool('update_cam_dashboard','Patch project state. Arrays replace whole lists. Record decisions and critical STEP face IDs. Attach a completed local stock snapshot or metrics.json. Changes do not command Studio.',patch);
  tool('remember_cam_workshop','Only on explicit request, update the local workshop defaults for future jobs. Arrays replace the named list. No project override.',
    z.object({profile,confirmed:z.literal(true)}).strict());
  tool('sync_cam_studio','Compare live Studio with the selected setup. Read first. With adopt=true accept that document and refresh motion, invalidating affected evidence. Supply original STEP model_id for multiple models.',
    z.object({model_id:z.number().int().positive().optional(),adopt:z.boolean().default(false)}).strict());
  tool('checkpoint_cam_project','Commit local job data and preserved Studio files. Optional save_live writes a new native copy first. Optional branch starts an experiment.',
    z.object({message:label,save_live:z.boolean().default(false),model_id:z.number().int().positive().optional(),
      branch:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/).optional()}).strict());
  tool('restore_cam_revision','Switch clean disk project onto a new local branch at a confirmed hash. Separately open returned project with open_project and a new backup. Studio is unchanged until reopened.',
    z.object({revision:label,confirmed:z.literal(true)}).strict());
  tool('compare_cam_revisions','Return two revision summaries for comparison in chat. Supply commit hashes from history, HEAD or current.',
    z.object({left:label,right:label.default('current')}).strict());
  tool('record_cam_playback','Record real viewport frames from the current prepared native Preview for offline playback. Starts play if needed. Follow with simulation_finish for stock verification.',
    z.object({path_ids:stringList.min(1),speed:z.union([z.literal(1),z.literal(5),z.literal(10),z.literal(20)]).default(5),
      max_frames:z.number().int().min(2).max(600).default(120),interval_ms:z.number().int().min(100).max(2000).default(250)}).strict());
}
