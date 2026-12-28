import {open,readFile,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

export async function acquireBridgeLock(studioPid) {
  const path=join(tmpdir(),`makera-native-${studioPid}.lock`);
  let file;
  try{file=await open(path,'wx');}
  catch(error){
    if(error.code!=='EEXIST')throw error;
    let owner;
    try{owner=JSON.parse(await readFile(path,'utf8'));}catch{throw new Error('Studio bridge is busy initializing another connection');}
    try{process.kill(owner.pid,0);}catch(probe){
      if(probe.code==='ESRCH')throw new Error('Previous bridge process exited unexpectedly; restart Studio before reconnecting to avoid an uncertain in-flight native operation');
    }
    throw new Error(`Studio bridge is busy in process ${owner.pid}; serialize native connections`);
  }
  try{await file.writeFile(JSON.stringify({pid:process.pid}));}
  catch(error){await file.close();await unlink(path);throw error;}
  await file.close();
  let released=false;
  return async()=>{if(released)return;released=true;await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error;});};
}
