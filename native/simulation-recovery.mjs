import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {isAbsolute,extname} from 'node:path';

export async function captureSimulationCheckpoint(preflight){
  if(!preflight?.clean||!isAbsolute(preflight.path??'')||extname(preflight.path).toLowerCase()!=='.mks')
    return {available:false,reason:'Save the current document before simulation to enable restart recovery.'};
  return {...preflight,available:true,sha256:await hashFile(preflight.path)};
}

export function verifyRestoredPreviewPaths(checkpoint,setups){
  const paths=setups.flatMap(setup=>setup.paths);
  if(checkpoint.path_ids.some(id=>!paths.some(path=>path.id===id)))throw Error('Restored checkpoint is missing preview operations');
  return paths.length;
}

// Kill the validated target, never its owner/injected script. Detachment is safe
// only after target death. Launching again does not retry the simulation.
export async function restartSimulationCheckpoint({checkpoint,owner,pid,executable,expectedHash,kill,launch,stillPending=()=>true,record=()=>{}}){
  if(!checkpoint?.available||!checkpoint.clean)throw Error('Recovery requires a clean saved checkpoint captured before startup');
  if(!Number.isInteger(pid)||pid<=0||!owner||owner.isDetached())throw Error('Original Studio owner is unavailable; refusing restart');
  if(await hashFile(executable)!==expectedHash)throw Error('Studio executable differs from the pinned build');
  if(await hashFile(checkpoint.path)!==checkpoint.sha256)throw Error('Saved checkpoint changed; refusing restart');
  if(!stillPending())throw Error('Preview startup already settled; restart is unnecessary');
  record({kind:'simulation-recovery',phase:'restart_requested',pid,checkpoint_path:checkpoint.path});
  await kill(pid);
  const deadline=Date.now()+10000;
  while(!owner.isDetached()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
  if(!owner.isDetached())throw Error('Target exit was not confirmed; retaining ownership and refusing another attachment');
  const newPid=await launch(executable);
  record({kind:'simulation-recovery',phase:'restarted',previous_pid:pid,pid:newPid,checkpoint_path:checkpoint.path});
  return {ok:true,restarted:true,pid:newPid,checkpoint_path:checkpoint.path,simulation_retried:false};
}

async function hashFile(path){return createHash('sha256').update(await readFile(path)).digest('hex');}
