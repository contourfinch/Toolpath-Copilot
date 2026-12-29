import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,writeFile} from 'node:fs/promises';
import {isAbsolute,join,relative,sep} from 'node:path';
import {freemem,totalmem} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {backupAndResetProject,saveProjectBackup} from './project-backup.mjs';
import {resolveProjectInput} from './project-access.mjs';

const hash=async path=>createHash('sha256').update(await readFile(path)).digest('hex');
const memory=()=>({free_mb:Math.round(freemem()/1048576),total_mb:Math.round(totalmem()/1048576)});
const round=n=>Math.round(n*1e5)/1e5;
const script=fileURLToPath(new URL('./recovery/recover-generation.ps1',import.meta.url));

// The caller holds the MCP serialization queue throughout. Never replay a mutation.
export function generationProtection({connect,record,executable,expectedHash,processes,
  restart=restartStudio,root=process.env.MAKERA_PROJECT_ROOT,directory=process.env.MAKERA_CAM_RECOVERY_DIR,
  mode=process.env.MAKERA_CAM_RECOVERY_MODE}){
  const evaluation=mode==='evaluation'&&!!directory;
  const failed=new Set();
  let pending,blocked=false,alternative=false,used=false;
  return {enable,run,resume};
  async function enable(path){
    if(!isAbsolute(path))throw Error('Use an absolute recovery directory');
    const actual=await checkpointDirectory(root,path);
    if(evaluation&&actual!==await realpath(directory))throw Error('Evaluation checkpoint directory is fixed');
    directory=actual;
    return {ok:true,checkpoint_directory:actual,policy:evaluation?'evaluation':'interactive',
      automatic_restarts_remaining:evaluation&&!used&&!blocked?1:0};
  }
  async function run(request,action){
    if(blocked||pending)return {ok:false,error_code:'GENERATION_PAUSED',
      error:pending?'Ask the operator about the pending checkpoint.':'Stop generation and report the interruption.'};
    const active=await connect();
    if(!directory)return action(active);
    await enable(directory);
    const api=active.script.exports;
    const before=await api.status();
    const path=request.id?before.paths.find(p=>p.id===request.id):null;
    if(request.id&&!path)throw Error('Operation not found in the active setup');
    const decision=operationDetails(request,path);
    const key=JSON.stringify({...decision,setup:(await api.setups()).active_side});
    if(failed.has(key))return {ok:false,error_code:'UNCHANGED_CRASHING_OPERATION',
      error:'Change the failed calculation or leave it unresolved. The same operation already terminated Studio.'};
    const dir=await mkdtemp(join(directory,'cut-'));
    const file=join(dir,'before.mks');
    const saved=await saveProjectBackup(active,file);
    if(saved.coordinate!==before.coordinate)throw Error('Setup changed during checkpoint');
    const checkpoint={path:file,sha256:await hash(file),state:await documentState(api)};
    const evidence={kind:'generation-checkpoint',pid:active.pid,operation:decision,operation_id:request.id,
      name:request.name??path?.pathName,checkpoint_path:file,sha256:checkpoint.sha256};
    await writeFile(join(dir,'checkpoint.json'),JSON.stringify({...evidence,state:checkpoint.state},null,2),{flag:'wx'});
    record({...evidence,phase:'saved',...memory()});
    const started=Date.now();
    let result;
    const followup=alternative;
    alternative=false;
    try{result=await action(active);}
    catch(error){
      if(!active.session.isDetached()&&!active.script.isDestroyed){
        if(followup)blocked=true;
        throw error;
      }
      result={ok:false,error:error.message};
    }
    const detail={path:file,sha256:checkpoint.sha256};
    if(!active.session.isDetached()&&!active.script.isDestroyed){
      record({kind:'generation-result',phase:result.ok?'generated':'rejected',pid:active.pid,
        elapsed_ms:Date.now()-started,checkpoint_path:file,...memory()});
      if(followup&&(!result.ok||result.calculated===false)){
        blocked=true;
        return {...result,ok:false,checkpoint:detail,next_action:'Changed calculation failed. Stop and report the unresolved operation.'};
      }
      return {...result,checkpoint:detail};
    }
    const failure={ok:false,calculated:false,checkpoint:detail,generation_retried:false,
      error_code:'STUDIO_GENERATION_INTERRUPTED',error:'Studio disconnected during calculation. The interrupted change is unverified.'};
    blocked=true;
    try{
      // The script can disappear slightly before Windows reports process exit.
      for(let i=0;i<20&&(!active.session.isDetached()||(await processes()).includes(active.pid));i++)await delay(250);
      if(!active.session.isDetached()||(await processes()).length)throw Error('Original exit or exclusive desktop not confirmed');
      failed.add(key);
      const event={...evidence,phase:'process_exit',elapsed_ms:Date.now()-started,...memory(),detail:result.error};
      record(event);
      await writeFile(join(dir,'interruption.json'),JSON.stringify(event,null,2),{flag:'wx'});
      const context={checkpoint,dir,evidence,active,failure};
      if(!evaluation){
        pending=context;
        return {...failure,recovered:false,diagnostics:dir,approval_required:true,
          next_action:'Stop. Ask the operator before launching Studio and restoring this checkpoint. Agree on any alternative separately.'};
      }
      if(used)throw Error('Evaluation recovery already used. Stop after repeated process loss.');
      // Exclusive across MCP restarts in this evaluation run.
      await writeFile(join(directory,'generation-restart.json'),JSON.stringify(event),{flag:'wx'});
      used=true;
      return restore(context);
    }catch(error){
      return stop(evidence,failure,dir,error);
    }
  }
  async function resume({confirm_restore,checkpoint_path}){
    if(!pending||confirm_restore!==true||checkpoint_path!==pending.checkpoint.path)
      throw Error('Explicit approval for the pending checkpoint is required');
    const context=pending;
    pending=undefined;
    return restore(context);
  }
  async function restore({checkpoint,dir,evidence,active,failure}){
    try{
      if((await processes()).length)throw Error('Exclusive desktop no longer available');
      await checkFile(checkpoint,root);
      if(await hash(executable)!==expectedHash)throw Error('Studio build changed');
      active.reportStage?.('generation_restart');
      const launch=await restart({executable,dir});
      if(!Number.isInteger(launch.pid)||!isDeepStrictEqual(await processes(),[launch.pid]))throw Error('Replacement Studio identity changed');
      const next=await connect(launch.pid);
      if(next.pid!==launch.pid)throw Error('Unexpected Studio owner');
      active.reportStage?.('generation_restore');
      const restoration=await restoreCheckpoint(next,checkpoint,dir,root);
      record({...evidence,phase:'restored',replacement_pid:next.pid,...restoration});
      blocked=false;
      alternative=evaluation;
      const next_action=evaluation?
        'Check the restored setup. One materially different calculation is allowed. Stop on failure.':
        'Check the restored setup. Ask the operator before choosing a different calculation.';
      const restored={recovered:true,restoration,diagnostics:dir,next_action};
      return evaluation?{...failure,...restored}:
        {ok:true,checkpoint:failure.checkpoint,generation_retried:false,...restored};
    }catch(error){
      return stop(evidence,failure,dir,error);
    }
  }
  function stop(evidence,failure,dir,error){
    blocked=true;
    const reason=error.code==='EEXIST'?'Automatic recovery already attempted in this run':error.message;
    record({...evidence,phase:'recovery_blocked',reason});
    return {...failure,recovered:false,recovery_error:reason,diagnostics:dir,
      next_action:'Stop dependent edits. Preserve the checkpoint and diagnostics. Do not retry generation.'};
  }
}

function isChild(part){
  return part!==''&&!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep);
}

async function checkpointDirectory(root,path){
  if(!root){
    await mkdir(path,{recursive:true});
    return realpath(path);
  }
  // The first request may use a Windows short name or junction. Later runs
  // reuse the canonical directory returned by enable().
  const base=await realpath(root);
  let child=relative(base,path);
  if(!isChild(child))child=relative(root,path);
  if(!isChild(child))throw Error('Checkpoint directory must be under the project root');
  let current=base;
  for(const name of child.split(sep)){
    // Resolve each existing link before creating anything below it.
    const next=join(current,name);
    await mkdir(next,{recursive:true});
    current=await realpath(next);
    if(!isChild(relative(base,current)))throw Error('Checkpoint directory must be under the project root');
  }
  return current;
}

function operationDetails(request,path){
  const settings=request.settings??path??{};
  return {kind:request.kind??path?.type,targets:request.object_ids??path?.selectedmeshes,
    boundaries:request.boundary_object_ids??path?.boundary_object_ids,faces:request.selected_faces??path?.stepmesh_face_selection_map,
    tool:request.tool_id??path?.tools?.[0]?.id,parameters:request.parameters??path?.depth,
    strategy:settings.pocket_strategy,finishing:settings.finishing,containment:settings.toolcontainment,
    angle:settings.parallel_angle,offset:settings.bound_offset,stepDown:request.stepDown,stepOverMM:request.stepOverMM};
}

async function documentState(api){
  const {project}=await api.status();
  const {setups,active_side}=await api.setups({include_geometry:true});
  const {objects}=await api.modelobjects({bounds_only:true});
  const placements=objects.filter(o=>o.world_matrix_column_major).map(o=>o.world_matrix_column_major.map(round));
  return {active_side,stock:project.stock_mm,mode:project.machining_mode,shape:project.stock_shape,diameter:project.stock_diameter_mm,
    placements,setups:setups.map(s=>({side:s.side,angle:s.angle_deg,paths:s.paths.map(p=>({
      id:p.id,type:p.type,state:p.emPathState,vertices:p.generated_geometry.meshes.reduce((sum,m)=>sum+m.vertex_count,0),
      generated:p.generated_geometry.generated_geometry_present
    }))}))};
}

async function checkFile(checkpoint,root){
  const path=await resolveProjectInput(checkpoint.path,root);
  if(await hash(path)!==checkpoint.sha256)throw Error('Checkpoint integrity check failed');
}

export async function restoreCheckpoint(active,checkpoint,directory,root){
  const api=active.script.exports;
  await checkFile(checkpoint,root);
  const prior=await api.status();
  let preserved;
  if(prior.coordinate!=='0x0'||prior.paths.length||(await api.models()).models.length){
    preserved=join(directory,'restored-autosave.mks');
    await backupAndResetProject(active,preserved);
  }
  await checkFile(checkpoint,root);
  if(!(await api.openproject({path:checkpoint.path})).ok)throw Error('Checkpoint did not open');
  const expected=checkpoint.state,side=expected.active_side;
  if((await api.setups()).active_side!==side){
    if(['top','bottom'].includes(side))await api.selectsetup({side});
    else if(/^rotary_(0|90|180|270)$/.test(side))await api.selectrotaryindexed({angle_deg:Number(side.slice(7))});
  }
  const actual=await documentState(api);
  if(!isDeepStrictEqual(actual,expected))throw Error('Reopened stock, model placement, setup, operation order or generated output differs from checkpoint');
  return {active_side:side,operation_ids:actual.setups.flatMap(s=>s.paths.map(p=>p.id)),preserved};
}

async function restartStudio({executable,dir}){
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',script,'-Executable',executable,'-AuditDirectory',dir],{windowsHide:true,timeout:150000});
  return JSON.parse(stdout.trim());
}
