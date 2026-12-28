import assert from 'node:assert/strict';
import {finishSimulation} from './simulation-finish.mjs';

const path_ids=['rough','finish'],export_stock={path:'new.json',source_step_path:'part.step'};
const request={path_ids,export_stock,wait_seconds:0};
const ready={active:true,path_ids,playback:{minimum:0,value:0,maximum:1000},
  engine:{session_present:true,pending_load:false,pending_seek:false,running:false,requested_fraction:1}};
const loading={...ready,engine:{pending_load:true,session_present:false}};
const running={...ready,engine:{...ready.engine,running:true}};
const endpoint={...ready,playback:{...ready.playback,value:1000}};
const seeking={...endpoint,engine:{...running.engine,pending_seek:true}};
const done={...endpoint,engine:{...ready.engine,session_present:false},
  completion_evidence:{native_finished_observation:{finished:true,path_ids}}};

async function run(states,events,options={},save=async()=>({ok:true})){
  const calls=[];
  const api={
    simulationstatus:async()=>states.length>1?states.shift():states[0],
    simulationplay:async args=>{assert.deepEqual(args,{playing:true,speed:20});calls.push('play');return {ok:true};},
    simulationseek:async args=>{assert.deepEqual(args,{fraction:1});calls.push('seek');return {ok:true};}
  };
  try{
    return await finishSimulation(api,{...request,...options},async args=>{
      assert.deepEqual(args,export_stock);calls.push('export');return save();
    });
  }finally{assert.deepEqual(calls,events);}
}

const result=await run([loading,ready,running,done],['play','seek','export']);
assert.ok(result.completed&&result.snapshot.ok);
assert.ok((await run([running,running,running,done],['seek','export'])).completed);
assert.ok((await run([done],[],{export_stock:undefined})).completed);
assert.ok((await run([done],['export'])).completed);
assert.equal((await run([loading],[])).waiting_for,'ready');
assert.equal((await run([ready],['play'])).waiting_for,'running');
const pending=await run([ready,ready,running,seeking],['play','seek']);
assert.equal(pending.completed,false);
assert.ok(pending.wait_only&&!pending.snapshot);
assert.ok((await run([running,done],['export'],{wait_only:pending.wait_only})).completed);
assert.equal((await run([endpoint],[])).completed,false);
assert.equal((await run([{...done,completion_evidence:{native_finished_observation:{
  finished:true,path_ids:['wrong']}}}],[])).completed,false);
await assert.rejects(run([{active:false}],[]),/Start Preview/);
await assert.rejects(run([ready,ready,running,{...done,path_ids:[...path_ids].reverse()}],['play','seek']),/order changed/);
await assert.rejects(run([done],['export'],{},async()=>{throw Error('file exists');}),/completed but stock export failed.*file exists/);
console.log('Preview finish, timeout, operation order and export guards passed.');
