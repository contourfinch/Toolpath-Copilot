import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {captureSimulationCheckpoint,restartSimulationCheckpoint,verifyRestoredPreviewPaths} from './simulation-recovery.mjs';

const dir=await mkdtemp(join(tmpdir(),'makera-recovery-'));
try{
  const path=join(dir,'saved.mks'),executable=join(dir,'studio.exe');
  await writeFile(path,'saved proposal');await writeFile(executable,'pinned test target');
  const expectedHash=createHash('sha256').update('pinned test target').digest('hex');
  assert.equal((await captureSimulationCheckpoint({clean:false,path})).available,false);
  const checkpoint=await captureSimulationCheckpoint({clean:true,path,path_ids:['a','b']});
  assert.equal(verifyRestoredPreviewPaths(checkpoint,[{paths:[{id:'a'}]},{paths:[{id:'b'}]}]),2);
  assert.throws(()=>verifyRestoredPreviewPaths(checkpoint,[{paths:[{id:'a'}]}]),/missing preview/);
  let detached=false,kills=0,launches=0,pending=true;
  const request={checkpoint,pid:42,executable,expectedHash,owner:{isDetached:()=>detached},stillPending:()=>pending,
    kill:async pid=>{assert.equal(pid,42);kills++;detached=true;},launch:async()=>{assert.equal(detached,true);launches++;return 43;}};
  await assert.rejects(restartSimulationCheckpoint({...request,checkpoint:{available:false}}),/clean saved/);
  await assert.rejects(restartSimulationCheckpoint({...request,expectedHash:'changed'}),/pinned/);
  await writeFile(path,'changed');await assert.rejects(restartSimulationCheckpoint(request),/checkpoint changed/);
  await writeFile(path,'saved proposal');pending=false;await assert.rejects(restartSimulationCheckpoint(request),/already settled/);
  assert.equal(kills,0);assert.equal(launches,0);
  pending=true;const result=await restartSimulationCheckpoint(request);
  assert.equal(kills,1);assert.equal(launches,1);assert.equal(result.simulation_retried,false);
  await assert.rejects(restartSimulationCheckpoint(request),/owner is unavailable/);
}finally{await rm(dir,{recursive:true,force:true});}
console.log('Preview recovery: clean immutable checkpoint, executable pin, owner identity, completion race and detach-before-launch passed');
