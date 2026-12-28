import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve,relative,join} from 'node:path';

export async function captureSavedProjectMetrics(directory,project,measure){
  if(!directory)return;
  const root=resolve(directory,'..'),path=resolve(project);
  const project_path=relative(root,path).replaceAll('\\','/');
  if(project_path.startsWith('../'))throw Error('Saved project is outside the configured output root');
  const sha256=createHash('sha256').update(await readFile(path)).digest('hex');
  let motion;
  try{motion=await measure();}catch(error){motion={status:'unavailable',error:error.message};}
  await mkdir(directory,{recursive:true});
  const name=createHash('sha256').update(project_path).digest('hex');
  const target=join(directory,name+'.json'),temporary=target+'.tmp';
  await writeFile(temporary,JSON.stringify({project_path,sha256,captured_at:new Date().toISOString(),motion},null,2));
  await rename(temporary,target);
}
