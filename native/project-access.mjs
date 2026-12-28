import {realpath,stat} from 'node:fs/promises';
import {extname,isAbsolute,relative,sep} from 'node:path';

export async function resolveProjectInput(requested,root=process.env.MAKERA_PROJECT_ROOT){
  const path=await realpath(requested);
  if(extname(path).toLowerCase()!=='.mks'||!(await stat(path)).isFile())throw Error('Expected existing .mks');
  if(root){
    if(!isAbsolute(root))throw Error('MAKERA_PROJECT_ROOT must be absolute');
    const base=await realpath(root),part=relative(base,path);
    if(part==='..'||part.startsWith('..'+sep)||isAbsolute(part))throw Error('Project must be inside MAKERA_PROJECT_ROOT; only this session’s output projects may be reopened');
  }
  return path;
}
