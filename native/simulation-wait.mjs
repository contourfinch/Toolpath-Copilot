export async function waitForSimulation(read,{wait_seconds=0,wait_until='finished'}={},sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now){
  const started=now(),deadline=started+wait_seconds*1000;
  let state=await read();
  let finishedState=null;
  const reached=s=>{
    if(s.active&&s.engine?.finished&&!s.engine.pending_load&&!s.engine.pending_seek&&s.engine.requested_fraction===1)finishedState=s;
    return simulationReached(s,wait_until,finishedState);
  };
  while(state.active&&!reached(state)&&now()<deadline){
    await sleep(Math.min(wait_until==='finished'?100:500,deadline-now()));state=await read();
  }
  return {...state,...(finishedState?{completion_evidence:{...state.completion_evidence,finished_state:finishedState,playback_at_end:state.playback?.value===state.playback?.maximum}}:{}),...(wait_seconds?{waited_ms:now()-started,wait_until,wait_timed_out:!!state.active&&!reached(state)}:{})};
}

export function simulationReached(state,target,finishedState){
  const playback=state.playback;
  const observation=state.completion_evidence?.native_finished_observation;
  const nativeFinished=observation?.finished&&JSON.stringify(observation.path_ids)===JSON.stringify(state.path_ids);
  const completed=!!(state.engine?.finished||finishedState||nativeFinished)&&!state.engine?.pending_load&&!state.engine?.pending_seek&&playback?.maximum>playback?.minimum&&playback.value===playback.maximum;
  if(target==='ready')return !!(state.engine?.session_present&&!state.engine.pending_load)||completed;
  if(target==='running')return !!state.engine?.running||completed;
  return completed;
}
