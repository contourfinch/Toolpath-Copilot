// A response deadline never cancels the underlying native call or releases its owner.
export function createSimulationJob({record=()=>{},now=Date.now}={}) {
  let current=null,sequence=0;
  function snapshot(){
    if(!current)return null;
    const {done,result,...job}=current;
    const elapsed_ms=(job.settled_ms??now())-job.started_ms,stage_elapsed_ms=(job.settled_ms??now())-job.progress_ms;
    return {...job,elapsed_ms,stage_elapsed_ms,recovery_eligible:job.state==='pending'&&(stage_elapsed_ms>=120000||elapsed_ms>=600000)};
  }
  function update(stage){
    if(!current||current.state!=='pending'||current.stage===stage)return;
    current.stage=stage;current.progress_ms=now();record({kind:'simulation-startup',phase:'progress',...snapshot()});
  }
  async function start(run,{wait_seconds=5}={}){
    if(current?.state==='pending')return {pending:true,startup:snapshot()};
    const job={job_id:`preview-${++sequence}`,state:'pending',started_ms:now(),progress_ms:now(),stage:'preflight'};
    current=job;
    // Keep and handle the promise after the request returns. No unhandled rejection.
    job.done=Promise.resolve().then(run).then(result=>{
      job.state=result?.isError?'failed':'completed';job.result=result;
    },error=>{job.state='failed';job.result={isError:true,content:[{type:'text',text:error.message}]};})
      .then(()=>{job.settled_ms=now();record({kind:'simulation-startup',phase:job.state,...snapshot()});});
    record({kind:'simulation-startup',phase:'started',...snapshot()});
    return wait(wait_seconds);
  }
  async function wait(seconds=0){
    const job=current;if(!job)return {pending:false,startup:null};
    if(job.state==='pending'&&seconds>0){
      let timer;
      try{await Promise.race([job.done,new Promise(resolve=>{timer=setTimeout(resolve,seconds*1000);})]);}
      finally{clearTimeout(timer);}
    }
    return {pending:job.state==='pending',startup:snapshot(),...(job.state!=='pending'?{result:job.result}:{})};
  }
  function clear(){if(current?.state==='pending')throw Error('Cannot clear a pending native preview');current=null;}
  return {start,wait,update,snapshot,clear,isPending:()=>current?.state==='pending'};
}
