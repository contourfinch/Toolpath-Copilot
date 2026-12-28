import {simulationReached,waitForSimulation} from './simulation-wait.mjs';

// Operate on the current Preview only. A timeout never starts a second simulation.
export async function finishSimulation(api,request,exportStock,wait=waitForSimulation){
  const read=async()=>{
    const state=await api.simulationstatus();
    if(!state.active||!state.path_ids?.length)throw Error('Start Preview on this connection before simulation_finish.');
    if(JSON.stringify(state.path_ids)!==JSON.stringify(request.path_ids))
      throw Error('Preview operation IDs or order changed. Inspect simulation_status before continuing.');
    return state;
  };
  const deadline=Date.now()+(request.wait_seconds??45)*1000;
  const poll=(wait_until,limit=45)=>wait(read,{wait_until,
    wait_seconds:Math.min(limit,Math.max(0,deadline-Date.now())/1000)});
  let state=await read();
  if(!finished(state)&&!atEndpoint(state)&&!request.wait_only){
    state=await poll('ready',20);
    if(!finished(state)&&!atEndpoint(state)){
      if(!state.engine?.session_present||state.engine.pending_load)return pending(state,'ready');
      if(!state.engine.running){
        const play=await api.simulationplay({playing:true,speed:20});
        if(!play.ok)throw Error('Preview playback failed. Inspect simulation_status.');
      }
      state=await poll('running',20);
      if(!finished(state)&&!atEndpoint(state)){
        if(!state.engine?.running)return pending(state,'running');
        const seek=await api.simulationseek({fraction:1});
        if(!seek.ok)throw Error('Preview seek failed. Inspect simulation_status.');
      }
    }
  }
  if(!finished(state))state=await poll('finished');
  if(!finished(state))return pending(state,'finished');
  const result={ok:true,completed:true,state};
  if(request.export_stock){
    try{result.snapshot=await exportStock(request.export_stock);}
    catch(error){throw Error('Preview completed but stock export failed. Check simulation_status and retry only simulation_export_stock with a new filename. '+error.message);}
  }
  return result;
}

function finished(state){
  return simulationReached(state,'finished',state.completion_evidence?.finished_state);
}

function atEndpoint(state){
  const p=state.playback;
  return p?.maximum>p?.minimum&&p.value===p.maximum&&!state.engine?.pending_load;
}

function pending(state,waiting_for){
  return {ok:true,completed:false,waiting_for,state,
    wait_only:waiting_for==='finished',
    next:'No export performed. Continue simulation_finish with the returned wait_only value, same IDs and export request. Do not restart Preview.'};
}
