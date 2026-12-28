import {attachChecks} from './interactive-engagement.mjs';
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {atomic,digest,exists,json} from './interactive-store.mjs';

const repo=fileURLToPath(new URL('../',import.meta.url));
const run=promisify(execFile);

// A cumulative run may have superseded earlier snapshots. Match ordered IDs,
// never operation names or counts. Keep historical runs visibly historical.
export async function replay(root,state){
  const groups=[],output={},sim=state.simulations;
  for(const [setup,layout] of Object.entries(state.setups)){
    const ops=layout.operations;
    const prefix=new Map();
    for(const [i,s] of sim.entries()){
      if(s.setup!==setup||!s.ids?.length||!s.ids.every((id,j)=>ops[j]?.id===id))continue;
      if(s.fingerprints?.some((key,j)=>ops[j]?.fingerprint!==key))continue;
      prefix.set(s.ids.length,i);
    }
    let prior=null;
    for(const [end,index] of [...prefix].sort(([a],[b])=>a-b)){
      const row=sim[index],base=sim[prior]?.hash;
      const key=digest(JSON.stringify([3,state.source,setup,layout.matrix,row.hash,base,
        ops.slice(0,end).map(o=>[o.fingerprint,o.lines,o.sampled])]));
      const request={key,index,hash:row.hash,prior,base};
      const historical=row.stale||sim[prior]?.stale;
      prior=index;
      const cache=join(root,'artifacts','views',key+'.replay.json');
      groups.push({cache,request,historical,setup});
    }
  }
  const missing=[];
  for(const group of groups){
    try{
      const cached=await json(group.cache);
      const ids=Object.values(cached).flatMap(o=>[o.trace,o.model].filter(Boolean));
      if((await Promise.all(ids.map(id=>exists(join(root,'artifacts','views',id+'.js'))))).every(Boolean)){
        group.data=cached;
        continue;
      }
    }catch{}
    missing.push(group.request);
  }
  if(missing.length){
    const python=process.env.MAKERA_PYTHON||join(repo,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
    const pending=run(python,['-m','scripts.interactive_replay',root,process.execPath],
      {cwd:repo,windowsHide:true,timeout:420000,maxBuffer:16000000,env:{...process.env,PYTHONUTF8:'1'}});
    pending.child.stdin.on('error',()=>{});
    pending.child.stdin.end(JSON.stringify(missing));
    const {stdout}=await pending;
    for(const result of JSON.parse(stdout)){
      const g=groups.find(g=>g.request.key===result.key);
      if(result.error){console.error('Replay unavailable:',g.setup,result.error);continue}
      g.data=result.output;
      await atomic(g.cache,JSON.stringify(g.data));
    }
  }
  for(const group of groups){
    for(const [id,r] of Object.entries(group.data||{})){
      (output[group.setup]??={})[id]={...r,historical:!!group.historical};
    }
  }
  return attachChecks(root,state,output);
}
